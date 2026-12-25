// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The table editor for CSV and TSV files. It works on the TextDocument, so VS Code does undo, save and
// hot exit, and the text editor can show the same unsaved text beside it.
//
// An edit is only allowed when the table on the screen is the table of the current text. In all other
// cases nothing changes.

import * as vscode from 'vscode';

import { ask, autoSaveMode, showError, userText } from '../archives/dialogs';
import { WorkQueue } from '../archives/workQueue';
import { findSettingProblem, type WriteProblem } from './csv/checks';
import { fromClipboard } from './csv/clipboard';
import { csvSource } from './csv/csvSource';
import { planEdit, type TableEdit } from './csv/edit';
import { ChangeMarks, type Marks } from './csv/marks';
import { type CsvTable, type Delimiter, findDelimiter, parseCsv } from './csv/parse';
import { applyChanges, askDelimiter, storedSize, warn } from './csvApply';
import { CsvFileCheck } from './csvFileCheck';
import { CsvSaveWatch } from './csvSaveWatch';
import { formatOf } from './formats';
import { MAX_COLUMNS, MAX_SHOWN_ROWS, MAX_WRITE_BYTES } from './limits';
import {
  isTableMessage,
  type ReadyTableView,
  type TableFromWebview,
  type TableViewState,
} from './protocol';
import {
  copyCells,
  type HostMessage,
  type TableHost,
  TablePanel,
  type RequestMessage,
} from './tablePanel';
import { editProblemInSearch, TableTab } from './tableView';
import {
  autoSaveQuestion,
  delimiterName,
  editProblemText,
  encodingName,
  limitProblem,
  readProblemText,
  writeProblemText,
} from './texts';
import type { TableSource } from './types';

export const TABLE_TEXT_VIEW_TYPE = 'aitoolbelt.tableText';

const CHECK_DELAY_MS = 300;

export class CsvEditorProvider implements vscode.CustomTextEditorProvider {
  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    // It lives until the panel is closed (it disposes itself then).
    new CsvTab(this.extensionUri, document, panel);
  }
}

/** The table of one version of the document. */
interface Current {
  source: TableSource;
  table: CsvTable;
  documentVersion: number;
  isDelimiterClear: boolean;
}

/** `doneWithMore`: something else changed the text or the table in the same moment. */
type EditResult = 'done' | 'doneWithMore' | 'refused';
type PasteMessage = Extract<TableFromWebview, { type: 'paste' }>;

class CsvTab implements TableHost {
  tab: TableTab | undefined;
  marks: Marks | undefined;
  /** Undefined: the text could not be shown. */
  private current: Current | undefined;
  private error: { message: string; canRetry: boolean } | undefined;
  private problem: WriteProblem | undefined;
  private isWriteOn = false;
  /** False until the first checks are done. */
  private isOpen = false;
  /** The text, the file or a setting changed after the last check. */
  private isOutdated = false;
  /** The user picked another delimiter for the same text. */
  private isDelimiterNew = false;
  private isClosed = false;
  /** The view with a new version of an own edit must have its answer: hold back all other views. */
  private isAnswering = false;
  private heldView: { request?: RequestMessage | undefined } | undefined;
  private pickedDelimiter: Delimiter | undefined;
  /** Of all texts that `changes` knows: they come from the saved text and own edits. */
  private knownDelimiter: { delimiter: Delimiter; isClear: boolean } | undefined;
  /** Another program changed the text on save. Gone when the user turns Write on again. */
  private isChangedOnSave = false;
  private hasAgreedToAutoSave = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly changes: ChangeMarks;
  private readonly fileCheck: CsvFileCheck;
  private readonly saveWatch: CsvSaveWatch;
  /** Edits, pastes, reloads and changes of the mode run one after the other. */
  private readonly queue = new WorkQueue();
  private readonly panel: TablePanel;
  private readonly disposables: vscode.Disposable[];

  constructor(
    extensionUri: vscode.Uri,
    private readonly document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
  ) {
    // After a hot exit, the saved text is not known: then there are no marks until the next save.
    this.changes = new ChangeMarks(document.isDirty ? '' : document.getText());
    this.fileCheck = new CsvFileCheck(document);
    this.saveWatch = new CsvSaveWatch(document, {
      isWriteOn: () => this.isWriteOn,
      isActive: () => webviewPanel.active,
      onChangedOnSave: () => {
        this.isWriteOn = false;
        this.isChangedOnSave = true;
      },
    });
    this.disposables = [
      vscode.workspace.onDidChangeTextDocument((event) => {
        // Also without a change of the text: the dirty state or the encoding is new.
        if (event.document === document) {
          if (event.contentChanges.length > 0) {
            this.saveWatch.noteChange(event.reason);
          }
          this.scheduleCheck();
        }
      }),
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (event.document === document) {
          this.saveWatch.willSave();
        }
      }),
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if (saved === document) {
          this.saveWatch.didSave();
          this.changes.saved(document.getText());
          if (this.current?.documentVersion !== document.version) {
            // The saved text is new here, and can have another delimiter.
            this.knownDelimiter = undefined;
          }
          this.scheduleCheck();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration('files', document) ||
          event.affectsConfiguration('editor', document)
        ) {
          this.scheduleCheck();
        }
      }),
    ];
    this.panel = new TablePanel(extensionUri, webviewPanel, this);
    this.run(async () => {
      await this.refresh();
      this.isOpen = true;
      await this.post();
    });
  }

  onClosed(): void {
    this.isClosed = true;
    clearTimeout(this.timer);
    this.disposables.forEach((item) => {
      item.dispose();
    });
    this.tab?.source.dispose();
  }

  onFailed(error: unknown): void {
    this.isWriteOn = false;
    this.fail({ message: userText(error), canRetry: true });
    void this.post();
  }

  async view(): Promise<TableViewState> {
    const { tab, current } = this;
    if (!this.isOpen) {
      return { kind: 'loading' };
    }
    if (tab === undefined || current === undefined) {
      return { kind: 'error', ...(this.error ?? { message: '', canRetry: true }) };
    }
    const content = await tab.content(this.marks);
    const { problem, format } = this;
    const { delimiter } = current.table;
    return {
      ...{ kind: 'ready', ...content, typeLabel: format.toUpperCase() },
      details: [delimiterName(vscode.l10n, delimiter), encodingName(this.document.encoding)],
      ...{ canPickDelimiter: format === 'csv', write: this.isWriteOn, changes: this.unsaved },
      ...(problem === undefined
        ? {}
        : { readOnlyText: writeProblemText(vscode.l10n, problem, content.header !== undefined) }),
      ...(this.isChangedOnSave
        ? {
            note: vscode.l10n.t(
              'Something changed this file on save. Look at it in the text editor.',
            ),
          }
        : {}),
    };
  }

  async handle(message: HostMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.post();
        return;
      case 'edit':
        this.run(() =>
          this.answer(message.id, () => this.change(message.version, () => message.edit)),
        );
        return;
      case 'paste':
        this.run(() => this.answer(message.id, () => this.paste(message)));
        return;
      case 'copy':
        this.run(() => copyCells(this.tab, message));
        return;
      case 'setWrite':
        this.run(() => this.showChange(message, this.setWrite(message.write)));
        return;
      case 'search':
        this.run(() => {
          // In its order, but without waiting for the end: a newer search replaces it.
          void this.showChange(message, this.tab?.setSearch(message.text));
        });
        return;
      case 'header':
        this.run(() => this.showChange(message, this.tab?.setHeader(message.on)));
        return;
      case 'pickDelimiter':
        await this.pickDelimiter();
        return;
      case 'retry':
        this.run(async () => {
          await this.refresh();
          await this.post();
        });
        return;
      case 'sheet':
        // There is only one, but the view waits for an answer.
        this.run(() => this.showChange(message, this.tab?.setSheet(message.sheet)));
        return;
      case 'cancel':
        return;
    }
  }

  // ---------- state ----------

  private get format(): string {
    return formatOf(this.document.uri.path) ?? 'csv';
  }

  private get unsaved(): ReadyTableView['changes'] {
    const count = this.marks?.count ?? 0;
    if (count > 0) {
      return { count };
    }
    return this.document.isDirty ? { count: undefined } : undefined;
  }

  private run(work: () => void | Promise<void>): void {
    void this.queue
      .change(async () => {
        if (!this.isClosed) {
          await work();
        }
      })
      .catch(showError);
  }

  private async post(request?: RequestMessage): Promise<void> {
    if (this.isAnswering) {
      this.heldView = { request: request ?? this.heldView?.request };
      return;
    }
    await this.panel.post({ request });
  }

  /** The view waits for an answer, also when nothing changed or the work failed. */
  private async showChange(
    request: RequestMessage,
    work: Promise<void> | undefined,
  ): Promise<void> {
    try {
      await work;
    } catch (error) {
      showError(error);
    }
    await this.post(request);
  }

  // ---------- text and checks ----------

  private scheduleCheck(): void {
    this.isOutdated = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.run(async () => {
        await this.refresh();
        await this.post();
      });
    }, CHECK_DELAY_MS);
  }

  /** A document without unsaved changes has the saved text, also after a change on the disk. */
  private noteCleanText(): void {
    const { current, document } = this;
    if (
      !document.isDirty &&
      current?.documentVersion === document.version &&
      this.changes.at(current.table.text)?.count !== 0
    ) {
      this.changes.saved(current.table.text);
    }
  }

  /** Brings the table, the checks and the marks to the current text. Never rejects. */
  private async refresh(isOwnEdit = false): Promise<void> {
    clearTimeout(this.timer);
    this.isOutdated = false;
    try {
      if (this.current?.documentVersion !== this.document.version || this.isDelimiterNew) {
        this.isDelimiterNew = false;
        await this.loadText(isOwnEdit);
      }
      const { current } = this;
      this.problem =
        current && (await this.fileCheck.findProblem(current.table, current.isDelimiterClear));
    } catch (error) {
      this.fail({ message: userText(error), canRetry: true });
    }
    if (this.problem !== undefined || this.current === undefined) {
      this.isWriteOn = false;
    }
    // Directly after an own edit, VS Code can still say that nothing is unsaved.
    if (!isOwnEdit) {
      this.noteCleanText();
    }
    this.updateMarks();
  }

  private updateMarks(): void {
    const { current } = this;
    this.marks = current && this.changes.at(current.table.text, current.table.delimiter);
    if (current !== undefined && this.marks !== undefined) {
      this.knownDelimiter = {
        delimiter: current.table.delimiter,
        isClear: current.isDelimiterClear,
      };
    }
  }

  /** The current text has no table. The old one must not stay on the screen. */
  private fail(error: { message: string; canRetry: boolean }): void {
    this.current = undefined;
    this.error = error;
    this.tab?.source.dispose();
  }

  private async loadText(isOwnEdit: boolean): Promise<void> {
    const { document } = this;
    const documentVersion = document.version;
    const text = document.getText();
    // Before any wait: an undo during the search has a newer text.
    this.saveWatch.noteRead(text);
    const { delimiter, isClear } = this.delimiterOf(text, isOwnEdit);
    const table = parseCsv(text, delimiter, {
      lineEnd: document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n',
      // One more, to see that there are too many.
      maxRows: MAX_SHOWN_ROWS + 1,
    });
    if (table.rowCount > MAX_SHOWN_ROWS || table.columnCount > MAX_COLUMNS) {
      this.fail({ message: readProblemText(vscode.l10n, 'tooLarge'), canRetry: false });
      return;
    }
    const source = csvSource(table);
    if (this.tab === undefined) {
      this.tab = new TableTab(source, { hasHeader: true });
    } else {
      const old = this.tab.source;
      try {
        await this.tab.setSource(source);
      } catch (error) {
        source.dispose();
        throw error;
      }
      old.dispose();
    }
    if (this.isClosed) {
      source.dispose();
    }
    this.error = undefined;
    this.current = { source, table, documentVersion, isDelimiterClear: isClear };
  }

  private delimiterOf(
    text: string,
    isOwnEdit: boolean,
  ): { delimiter: Delimiter; isClear: boolean } {
    if (this.format === 'tsv') {
      return { delimiter: '\t', isClear: true };
    }
    if (this.pickedDelimiter !== undefined) {
      return { delimiter: this.pickedDelimiter, isClear: true };
    }
    // An own edit, its undo and its redo keep the delimiter, also when a new value has another one.
    // The same for the line end that "files.insertFinalNewline" adds on save.
    if (this.current !== undefined) {
      const { table, isDelimiterClear } = this.current;
      if (isOwnEdit || text === table.text + table.lineEnd) {
        return { delimiter: table.delimiter, isClear: isDelimiterClear };
      }
    }
    const isKnown = this.changes.at(text) !== undefined;
    return (isKnown ? this.knownDelimiter : undefined) ?? findDelimiter(text);
  }

  // ---------- commands of the view ----------

  private async setWrite(write: boolean): Promise<void> {
    // The answer to this message is also the one for a search before it, which shows its own error.
    await this.tab?.settled().catch(() => undefined);
    if (!write) {
      this.isWriteOn = false;
    } else if (!this.isWriteOn) {
      this.fileCheck.forgetFile();
      await this.refresh();
      if (this.canWrite && (await this.allowAutoSave())) {
        if (this.isOutdated) {
          // Something changed while the question was open.
          await this.refresh();
        }
        this.isWriteOn = this.canWrite;
        this.isChangedOnSave &&= !this.isWriteOn;
      }
    }
  }

  private get canWrite(): boolean {
    return this.current !== undefined && this.problem === undefined;
  }

  /** Asks once per tab. */
  private async allowAutoSave(): Promise<boolean> {
    if (!this.hasAgreedToAutoSave && autoSaveMode(this.document.uri) !== 'off') {
      this.hasAgreedToAutoSave = await ask(autoSaveQuestion(vscode.l10n));
      return this.hasAgreedToAutoSave;
    }
    return true;
  }

  private async pickDelimiter(): Promise<void> {
    if (this.format !== 'csv' || this.current === undefined) {
      return;
    }
    const picked = await askDelimiter(this.current.table.delimiter);
    if (picked === undefined) {
      return;
    }
    this.run(async () => {
      this.pickedDelimiter = picked;
      this.isDelimiterNew = true;
      await this.refresh();
      await this.post();
    });
  }

  // ---------- edits ----------

  /** Sends exactly one view with the answer, also after an error. */
  private async answer(id: number, work: () => Promise<EditResult>): Promise<void> {
    this.isAnswering = true;
    try {
      // A view that is on its way must not show the new version.
      await this.panel.sent();
      let result: EditResult = 'refused';
      try {
        result = await work();
      } catch (error) {
        showError(error);
      }
      if (result === 'doneWithMore') {
        await this.panel.post();
      }
      await this.panel.post({ editAnswer: { id, done: result !== 'refused' } });
    } finally {
      this.isAnswering = false;
      const { heldView } = this;
      this.heldView = undefined;
      if (heldView !== undefined) {
        await this.panel.post(heldView);
      }
    }
  }

  private async paste(message: PasteMessage): Promise<EditResult> {
    const { version, row, column } = message;
    const text = await vscode.env.clipboard.readText();
    if (text === '') {
      warn(vscode.l10n.t('The clipboard has no text.'));
      return 'refused';
    }
    return this.change(version, () => {
      const values = text.length > MAX_WRITE_BYTES ? [] : fromClipboard(text);
      const edit: TableEdit = { kind: 'setCells', row, column, values };
      // The same limits as for an edit of the view.
      if (!isTableMessage({ type: 'edit', id: message.id, version, edit })) {
        warn(vscode.l10n.t('The clipboard has too many cells, or a text is too long.'));
        return undefined;
      }
      return edit;
    });
  }

  /** The table of the current text, when the view with this version shows it and Write is on. */
  private editable(version: number): { tab: TableTab; current: Current } | undefined {
    const { tab, current, document } = this;
    if (tab === undefined || current === undefined || !this.isWriteOn || this.isClosed) {
      return undefined;
    }
    const isCurrent =
      tab.version === version &&
      tab.source === current.source &&
      document.version === current.documentVersion &&
      !document.isClosed;
    return isCurrent ? { tab, current } : undefined;
  }

  /** Does nothing when anything is not clear. The view shows a note for `refused`. */
  private async change(version: number, toEdit: () => TableEdit | undefined): Promise<EditResult> {
    if (this.isWriteOn && (this.isOutdated || (await this.fileCheck.isFileChanged()))) {
      await this.refresh();
    }
    const found = this.editable(version);
    const edit = found && toEdit();
    if (found === undefined || edit === undefined) {
      return 'refused';
    }
    const { tab } = found;
    const { table } = found.current;
    const { search } = tab;
    const searchProblem = editProblemInSearch(edit, search);
    if (searchProblem !== undefined) {
      warn(editProblemText(vscode.l10n, searchProblem));
      return 'refused';
    }
    const limit = limitProblem(table, edit);
    if (limit !== undefined) {
      warn(editProblemText(vscode.l10n, limit));
      return 'refused';
    }
    const plan = planEdit(table, edit);
    if (!plan.ok) {
      warn(editProblemText(vscode.l10n, plan.problem));
      return 'refused';
    }
    if (plan.changes.length === 0) {
      return 'done';
    }
    const { document } = this;
    const { encoding } = document;
    const size = await storedSize(plan.newText, encoding);
    if (size === undefined) {
      warn(
        vscode.l10n.t(
          'The encoding of this file ({0}) cannot store this text.',
          encodingName(encoding),
        ),
      );
      return 'refused';
    }
    // With such a text, Write would switch itself off.
    if (size > MAX_WRITE_BYTES) {
      warn(editProblemText(vscode.l10n, 'size'));
      return 'refused';
    }
    if (this.isOutdated) {
      // The text or a setting changed during the wait.
      await this.refresh();
    }
    const settingProblem = findSettingProblem(plan.newText, this.fileCheck.saveSettings);
    if (settingProblem !== undefined) {
      warn(writeProblemText(vscode.l10n, settingProblem, true));
      return 'refused';
    }
    // The text can have changed in the meantime. No "await" between this check and `applyChanges`.
    const isSame = this.editable(version)?.current === found.current;
    if (!isSame || this.isOutdated || document.encoding !== encoding) {
      return 'refused';
    }
    let isApplied: boolean;
    let after: string;
    let isOnlyEdit: boolean;
    this.saveWatch.startEdit();
    try {
      isApplied = await applyChanges(document, table.text, plan);
      after = document.getText();
      isOnlyEdit = isApplied && after === plan.newText;
      if (isOnlyEdit) {
        this.saveWatch.noteOwnEdit(table.text, after);
        this.changes.record(table.text, after, edit, table.columnCount, table.delimiter);
      }
    } finally {
      this.saveWatch.endEdit();
    }
    if (!isApplied) {
      warn(vscode.l10n.t('VS Code did not change the file. Try again.'));
      return 'refused';
    }
    await this.refresh(isOnlyEdit);
    const isOnlyChange =
      isOnlyEdit &&
      this.current?.table.text === after &&
      tab.version === version + 1 &&
      tab.search === search;
    return isOnlyChange ? 'done' : 'doneWithMore';
  }
}
