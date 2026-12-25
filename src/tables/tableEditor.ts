// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The read-only editor for Excel, ODS and Parquet files, and the registration of both table editors.
// A Worker reads the file and keeps the data.

import * as path from 'node:path';

import * as vscode from 'vscode';

import { showError, userText } from '../archives/dialogs';
import { WorkQueue } from '../archives/workQueue';
import { isAborted } from '../utils/abort';
import { CsvEditorProvider, TABLE_TEXT_VIEW_TYPE } from './csvEditor';
import { formatOf } from './formats';
import { MAX_COLUMNS, MAX_FILE_BYTES, MAX_SHOWN_ROWS, READ_LIMITS } from './limits';
import type { TableViewState } from './protocol';
import { openInWorker } from './read/client';
import { ReadError } from './read/guard';
import {
  copyCells,
  type HostMessage,
  type TableHost,
  TablePanel,
  type RequestMessage,
} from './tablePanel';
import { TableTab } from './tableView';
import { numberText, readProblemText } from './texts';
import type { TableSource } from './types';

const TABLE_VIEW_TYPE = 'aitoolbelt.table';
const RELOAD_DELAY_MS = 300;

function errorText({ problem }: ReadError): string {
  return readProblemText(vscode.l10n, problem);
}

export function registerTableEditors(context: vscode.ExtensionContext): void {
  const options = {
    supportsMultipleEditorsPerDocument: false,
    // The view keeps its scroll place, selection, column widths and half-typed text in a hidden tab.
    webviewOptions: { retainContextWhenHidden: true },
  };
  const { extensionUri } = context;
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      TABLE_VIEW_TYPE,
      new TableEditorProvider(extensionUri),
      options,
    ),
    vscode.window.registerCustomEditorProvider(
      TABLE_TEXT_VIEW_TYPE,
      new CsvEditorProvider(extensionUri),
      options,
    ),
  );
}

class TableEditorProvider implements vscode.CustomReadonlyEditorProvider {
  constructor(private readonly extensionUri: vscode.Uri) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => undefined };
  }

  resolveCustomEditor({ uri }: vscode.CustomDocument, panel: vscode.WebviewPanel): void {
    // It lives until the panel is closed (it disposes itself then).
    new ReadOnlyTable(this.extensionUri, uri, panel);
  }
}

/** One tab with a file that can only be read. */
class ReadOnlyTable implements TableHost {
  tab: TableTab | undefined;
  readonly marks = undefined;
  private error: { message: string; canRetry: boolean } | undefined;
  private isClosed = false;
  /** Nothing to show yet. False during a reload: the open table stays visible. */
  private isLoading = true;
  /** The newest load. An older one is aborted. */
  private loading = new AbortController();
  private readonly queue = new WorkQueue();
  private readonly panel: TablePanel;
  private readonly watcher: vscode.Disposable;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly uri: vscode.Uri,
    panel: vscode.WebviewPanel,
  ) {
    this.panel = new TablePanel(extensionUri, panel, this);
    this.watcher = this.watch();
    this.load();
  }

  onClosed(): void {
    this.isClosed = true;
    this.loading.abort();
    this.watcher.dispose();
    this.tab?.source.dispose();
  }

  onFailed(error: unknown): void {
    this.fail(error);
    void this.panel.post();
  }

  async view(): Promise<TableViewState> {
    if (this.error !== undefined) {
      return { kind: 'error', ...this.error };
    }
    if (this.isLoading || this.tab === undefined) {
      return { kind: 'loading' };
    }
    const { info } = this.tab.source;
    const content = await this.tab.content();
    const typeLabel = this.typeLabel;
    return {
      ...{ kind: 'ready', ...content, typeLabel, details: [], canPickDelimiter: false },
      ...{ write: false, changes: undefined },
      readOnlyText: vscode.l10n.t(
        '{0} files are always read-only. You can search and copy.',
        typeLabel,
      ),
      ...(info.totalRows === undefined
        ? {}
        : {
            note: vscode.l10n.t(
              'This file has {0} rows. The table shows only the first {1}.',
              numberText(info.totalRows),
              numberText(content.totalRows),
            ),
          }),
    };
  }

  async handle(message: HostMessage): Promise<void> {
    const { tab } = this;
    switch (message.type) {
      case 'ready':
        await this.panel.post();
        return;
      case 'retry':
        if (this.error !== undefined) {
          this.error = undefined;
          this.isLoading = true;
          this.load();
          await this.panel.post();
        }
        return;
      case 'cancel':
        if (this.isLoading && this.error === undefined) {
          this.loading.abort();
          this.error = { message: vscode.l10n.t('Loading was canceled.'), canRetry: true };
          await this.panel.post();
        }
        return;
      case 'sheet':
        await this.change(message, tab?.setSheet(message.sheet));
        return;
      case 'search':
        await this.change(message, tab?.setSearch(message.text));
        return;
      case 'header':
        await this.change(message, tab?.setHeader(message.on));
        return;
      case 'copy':
        await copyCells(tab, message);
        return;
      case 'edit':
      case 'paste':
        // The file can only be read. The view still waits for an answer.
        await this.panel.post({ editAnswer: { id: message.id, done: false } });
        return;
      case 'setWrite':
        // Its answer is also the one for a search before it.
        await tab?.settled().catch(() => undefined);
        await this.panel.post({ request: message });
        return;
      case 'pickDelimiter':
        return;
    }
  }

  private get typeLabel(): string {
    const format = formatOf(this.uri.path) ?? '';
    return format === 'parquet' ? 'Parquet' : format.toUpperCase();
  }

  /** After a failure the view stays as it was. When the Worker is gone, the view is an error. */
  private async change(request: RequestMessage, work: Promise<void> | undefined): Promise<void> {
    try {
      await work;
    } catch (error) {
      showError(error instanceof ReadError ? new Error(errorText(error)) : error);
    }
    await this.panel.post({ request });
  }

  private load(): void {
    this.loading.abort();
    this.loading = new AbortController();
    const { signal } = this.loading;
    void this.queue.change(() => this.loadNow(signal)).catch(showError);
  }

  private async loadNow(signal: AbortSignal): Promise<void> {
    if (isAborted(signal)) {
      return;
    }
    try {
      const source = await this.open(signal);
      if (isAborted(signal)) {
        source.dispose();
        return;
      }
      await this.show(source);
      this.isLoading = false;
      this.error = undefined;
    } catch (error) {
      if (isAborted(signal)) {
        return;
      }
      this.fail(error);
    }
    await this.panel.post();
  }

  private async open(signal: AbortSignal): Promise<TableSource> {
    const format = formatOf(this.uri.path);
    if (format === undefined) {
      throw new ReadError('damaged');
    }
    const { size } = await vscode.workspace.fs.stat(this.uri);
    if (size > MAX_FILE_BYTES) {
      throw new ReadError('tooLarge');
    }
    const bytes = await vscode.workspace.fs.readFile(this.uri);
    // Some file systems do not know the size before.
    if (bytes.length > MAX_FILE_BYTES) {
      throw new ReadError('tooLarge');
    }
    const worker = vscode.Uri.joinPath(this.extensionUri, 'dist', 'tableWorker.js');
    const source = await openInWorker({
      ...{ workerFile: worker.fsPath, bytes, format, limits: READ_LIMITS, signal },
    });
    const isTooLarge = source.info.sheets.some(
      ({ rows, columns }) => rows > MAX_SHOWN_ROWS || columns > MAX_COLUMNS,
    );
    if (isTooLarge) {
      source.dispose();
      throw new ReadError('tooLarge');
    }
    return source;
  }

  private async show(source: TableSource): Promise<void> {
    const { tab } = this;
    if (tab === undefined) {
      this.tab = new TableTab(source, { hasHeader: true });
      return;
    }
    const old = tab.source;
    try {
      await tab.setSource(source);
    } catch (error) {
      source.dispose();
      throw error;
    }
    old.dispose();
    if (this.isClosed) {
      source.dispose();
    }
  }

  /** No old data without saying so: the error replaces the table. */
  private fail(error: unknown): void {
    this.tab?.source.dispose();
    this.error =
      error instanceof ReadError
        ? {
            message: errorText(error),
            canRetry: error.problem === 'damaged',
          }
        : { message: userText(error), canRetry: true };
  }

  /** A pattern for the whole folder: the name of the file can have characters like "[". */
  private watch(): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(this.uri, '..'), '*'),
    );
    let timer: NodeJS.Timeout | undefined;
    const onEvent = (uri: vscode.Uri): void => {
      if (path.posix.basename(uri.path) === path.posix.basename(this.uri.path)) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          this.load();
        }, RELOAD_DELAY_MS);
      }
    };
    const items = [
      ...[watcher, watcher.onDidChange(onEvent), watcher.onDidCreate(onEvent)],
      watcher.onDidDelete(onEvent),
    ];
    return new vscode.Disposable(() => {
      clearTimeout(timer);
      items.forEach((item) => {
        item.dispose();
      });
    });
  }
}
