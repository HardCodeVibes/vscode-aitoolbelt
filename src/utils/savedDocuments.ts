// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Changes text files through their TextDocument and saves them, so each change is one undo step, also
// without a tab. Boards and workflows use it.
//
// It never writes when it does not know what it replaces: unsaved typing, or a file that is newer than
// the document. It gives no error with a path of the host.

import { createHash } from 'node:crypto';

import * as vscode from 'vscode';

import { fileKey } from './folders';
import { type SaveOutcome, type SaveState, saveOutcome } from './saveOutcome';
import { smallestChange } from './smallestChange';

/** Why an undo or a redo was not saved. "changed": the document got another text during the save. */
export type UndoProblem =
  'untrusted' | 'changedOnDisk' | 'invalid' | 'encoding' | 'large' | 'notSaved' | 'changed';

export interface SavedDocumentsOptions {
  isOurs(uri: vscode.Uri): boolean;
  /** Both texts have the same content, for example after a formatter ran in the save. */
  isSame(text: string, other: string): boolean;
  /** An undo to a text that is not valid is not saved. */
  isValid(text: string): boolean;
  maxBytes: number;
  /** The text for the user. */
  undoWarning(problem: UndoProblem): string;
}

export type DiskText =
  { ok: true; text: string } | { ok: false; reason: 'missing' | 'large' | 'unreadable' | 'noUtf8' };

/** "text" is the text of the file after the save: a formatter can have changed the layout. */
export type WriteResult =
  { outcome: 'saved'; text: string } | { outcome: Exclude<SaveOutcome, 'saved'> };

/** Entries that "remember" keeps. */
const MAX_HISTORY = 500;

/** A document has one kind of line break, but a file can have more. Only the text counts. */
export function withoutCr(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function hashOfText(text: string): string {
  return createHash('sha256').update(withoutCr(text)).digest('hex');
}

/** As the newest entry. The oldest one goes when there are too many. */
export function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  const [oldest] = map.keys();
  if (map.size > MAX_HISTORY && oldest !== undefined) {
    map.delete(oldest);
  }
}

/** The text with the line breaks that the document gives it. */
export function asInDocument(document: vscode.TextDocument, text: string): string {
  const lines = withoutCr(text);
  return document.eol === vscode.EndOfLine.CRLF ? lines.replace(/\n/g, '\r\n') : lines;
}

/** "read" gives the content of a text, or undefined if it is not valid. */
export function hasSameContent(
  text: string,
  other: string,
  read: (text: string) => unknown,
): boolean {
  if (withoutCr(text) === withoutCr(other)) {
    return true;
  }
  const [first, second] = [read(text), read(other)];
  return (
    first !== undefined && second !== undefined && JSON.stringify(first) === JSON.stringify(second)
  );
}

/** Another encoding would lose characters in the save. */
function isUtf8({ encoding }: vscode.TextDocument): boolean {
  return ['utf8', 'utf8bom'].includes(encoding);
}

/** Why the open documents forbid a change. Has no "await": the caller goes on with this state. */
export function documentProblem(
  documents: readonly vscode.TextDocument[],
  disk: string,
): 'typing' | 'encoding' | undefined {
  for (const document of documents) {
    if (document.isDirty && withoutCr(document.getText()) !== disk) {
      return 'typing';
    }
    if (!isUtf8(document)) {
      return 'encoding';
    }
  }
  return undefined;
}

async function replaceText(document: vscode.TextDocument, text: string): Promise<boolean> {
  const change = smallestChange(document.getText(), text);
  if (!change) {
    return true;
  }
  const edit = new vscode.WorkspaceEdit();
  const range = new vscode.Range(
    document.positionAt(change.start),
    document.positionAt(change.end),
  );
  edit.replace(document.uri, range, change.text);
  // No "await" above: VS Code refuses the edit if the document has a newer version by then.
  return vscode.workspace.applyEdit(edit);
}

export class SavedDocuments implements vscode.Disposable {
  /** The last work per file. An entry goes away when nothing waits. */
  private readonly queues = new Map<string, Promise<void>>();
  /**
   * The hash of the text in the file when it was last the same as the document. If the file has
   * another text now, someone else wrote it.
   */
  private readonly known = new WeakMap<vscode.TextDocument, string>();
  /** Texts that a formatter changed in a save of this service, and what it made of them. */
  private readonly formatted = new Map<string, string>();
  private readonly saves: vscode.Disposable;

  constructor(private readonly options: SavedDocumentsOptions) {
    this.saves = vscode.workspace.onDidSaveTextDocument((document) => {
      if (options.isOurs(document.uri)) {
        const text = document.getText();
        // In the queue, so an undo right after the save already knows it.
        void this.inOrder(document.uri, () => this.rememberSave(document, text));
      }
    });
  }

  dispose(): void {
    this.saves.dispose();
  }

  /** Undefined: the file is there, and it is not above the limit. */
  protected async sizeProblem(uri: vscode.Uri): Promise<'missing' | 'large' | undefined> {
    try {
      const { type, size } = await vscode.workspace.fs.stat(uri);
      if ((type & vscode.FileType.File) !== 0) {
        return size > this.options.maxBytes ? 'large' : undefined;
      }
    } catch {
      // The same answer as for a folder.
    }
    return 'missing';
  }

  /** The text of the file without a BOM, with "\n" as line break. */
  protected async readDisk(uri: vscode.Uri): Promise<DiskText> {
    const reason = await this.sizeProblem(uri);
    if (reason) {
      return { ok: false, reason };
    }
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(uri);
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
    try {
      // With "fatal": a save would replace bytes that are not UTF-8.
      return { ok: true, text: withoutCr(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
    } catch {
      return { ok: false, reason: 'noUtf8' };
    }
  }

  /** All open documents of this file, also those with another spelling of its path. */
  protected async openDocuments(key: string): Promise<vscode.TextDocument[]> {
    const ours = vscode.workspace.textDocuments.filter(
      ({ isClosed, uri }) => !isClosed && this.options.isOurs(uri),
    );
    const keys = await Promise.all(ours.map(({ uri }) => fileKey(uri)));
    return ours.filter((_document, index) => keys[index] === key);
  }

  /** Would the file of the document be above the limit with this text? */
  protected isTooLarge(document: vscode.TextDocument, text: string): boolean {
    const bom = document.encoding === 'utf8bom' ? 3 : 0;
    return Buffer.byteLength(text) + bom > this.options.maxBytes;
  }

  /** These documents have the text of the file. "saveUndo" needs it. */
  protected rememberSame(documents: readonly vscode.TextDocument[], disk: string): void {
    for (const document of documents) {
      if (withoutCr(document.getText()) === disk) {
        this.known.set(document, hashOfText(disk));
      }
    }
  }

  /**
   * Saves after an undo or a redo in a tab. The document can still say that it is not unsaved.
   * If it cannot save, the document stays unsaved, the user gets a message, and the answer is false.
   * "step" is the text after the undo. If the document has another one when it is its turn, this
   * saves nothing and says nothing: the later step decides for itself. "save" is how it saves.
   */
  async saveUndo(
    document: vscode.TextDocument,
    step: string,
    save: () => Thenable<unknown> = () => document.save(),
  ): Promise<boolean> {
    let isLater = false;
    const warning = await this.inOrder(document.uri, (key) =>
      this.saveDocument(document, key, step, save, () => {
        isLater = true;
      }),
    ).catch(() => this.options.undoWarning('notSaved'));
    if (warning !== undefined) {
      void vscode.window.showWarningMessage(warning);
    }
    return warning === undefined && !isLater;
  }

  /**
   * Did a formatter change this text in a save of this service? VS Code gives that an undo step of
   * its own. Both texts have the same content. It waits for a save that still runs.
   */
  hasFormatStep(uri: vscode.Uri, text: string, formatted?: string): Promise<boolean> {
    return this.inOrder(uri, () => {
      const known = this.formatted.get(hashOfText(text));
      return Promise.resolve(
        known !== undefined && (formatted === undefined || known === hashOfText(formatted)),
      );
    });
  }

  /** The warning for the user, if the text was not saved. */
  private async saveDocument(
    document: vscode.TextDocument,
    key: string,
    step: string,
    save: () => Thenable<unknown>,
    later: () => void,
  ): Promise<string | undefined> {
    if (document.isClosed) {
      return undefined;
    }
    if (!vscode.workspace.isTrusted) {
      return this.options.undoWarning('untrusted');
    }
    const disk = await this.readDisk(document.uri);
    const text = document.getText();
    if (text !== step) {
      later();
      return undefined;
    }
    if (disk.ok && disk.text === withoutCr(text)) {
      this.rememberSame([document], disk.text);
      await this.afterUndo?.(key, disk.text);
      return undefined;
    }
    if (!disk.ok || hashOfText(disk.text) !== this.known.get(document)) {
      return this.options.undoWarning('changedOnDisk');
    }
    if (!this.options.isValid(text)) {
      return this.options.undoWarning('invalid');
    }
    if (!isUtf8(document)) {
      return this.options.undoWarning('encoding');
    }
    if (this.isTooLarge(document, text)) {
      return this.options.undoWarning('large');
    }
    // No "await" since the text was read, so this saves the text that was checked.
    try {
      await save();
    } catch {
      // Like a save that says no.
    }
    // Only the file counts: with an undo during the write, VS Code answers false although the file
    // is written. The next undo can also get into the save.
    const saved = await this.readDisk(document.uri);
    const now = document.getText();
    if (!saved.ok || (saved.text === disk.text && saved.text !== withoutCr(now))) {
      return this.options.undoWarning('notSaved');
    }
    if (
      !this.options.isValid(saved.text) ||
      !(this.options.isSame(saved.text, text) || this.options.isSame(saved.text, now))
    ) {
      return this.options.undoWarning('changed');
    }
    this.known.set(document, hashOfText(saved.text));
    this.rememberFormat(text, saved.text, now);
    await this.afterUndo?.(key, saved.text);
    return undefined;
  }

  /** Runs in the queue when the text of an undo or a redo is in the file. It must not throw. */
  protected afterUndo?(key: string, text: string): Promise<void>;

  /**
   * Edits and saves. Call it without "await" after the check of the document. After an error, the
   * document has the text of the file again, if that is possible.
   */
  async write(document: vscode.TextDocument, key: string, after: string): Promise<WriteResult> {
    const before = document.getText();
    const wasUnsaved = document.isDirty;
    let save: SaveState['save'] = 'none';
    let version: number | undefined;
    try {
      const isEdited = await replaceText(document, after);
      version = document.version;
      if (
        isEdited &&
        (await this.isStillOnDisk(document.uri, key, before)) &&
        // Last and without "await" before the save: the user can type or undo at any time.
        document.getText() === after
      ) {
        save = 'refused';
        save = (await document.save()) ? 'done' : 'refused';
      }
    } catch {
      // Handled like an edit or a save that says no.
    }
    const disk = await this.readDisk(document.uri);
    const isOurs = document.getText() === after && document.version === version;
    const outcome = saveOutcome({
      save,
      disk: !disk.ok ? 'unreadable' : this.compare(disk.text, before, after),
      document: isOurs ? 'ours' : document.getText() === before ? 'before' : 'changed',
      wasUnsaved,
    });
    if (outcome === 'saved') {
      const text = disk.ok ? disk.text : withoutCr(after);
      this.known.set(document, hashOfText(text));
      if (text === withoutCr(after)) {
        // From an earlier save with a formatter. A redo would go over a real change.
        this.formatted.delete(hashOfText(after));
      } else {
        this.rememberFormat(after, text, document.getText());
      }
      return { outcome, text };
    }
    // After a save that was tried, an unreadable file may already have the change. Without it in the
    // document, the next save would remove it.
    const mayBeInFile = outcome === 'mixed' || (outcome === 'unclear' && save !== 'none');
    if (isOurs && !mayBeInFile) {
      // Normally this is "before". If the file is newer now, a later save must not replace it.
      const target = disk.ok ? asInDocument(document, disk.text) : before;
      try {
        await replaceText(document, target);
      } catch {
        // The next check finds it.
      }
      if (document.getText() !== target) {
        return { outcome: 'stillUnsaved' };
      }
    }
    return { outcome };
  }

  /**
   * Is the file still the same one, with this text? The check of VS Code may not see a newer file of the
   * same size, for example after "todo" became "done". A save also follows a link that is new.
   */
  private async isStillOnDisk(uri: vscode.Uri, key: string, text: string): Promise<boolean> {
    const disk = await this.readDisk(uri);
    return disk.ok && disk.text === withoutCr(text) && (await fileKey(uri)) === key;
  }

  private compare(disk: string, before: string, after: string): SaveState['disk'] {
    if (this.options.isSame(disk, after)) {
      return 'after';
    }
    return disk === withoutCr(before) ? 'before' : 'other';
  }

  /** Only the text that is really in the file: the document can already have the next change. */
  private async rememberSave(document: vscode.TextDocument, text: string): Promise<void> {
    const disk = await this.readDisk(document.uri);
    if (disk.ok && disk.text === withoutCr(text)) {
      this.known.set(document, hashOfText(text));
    }
  }

  /** Only a text that is in the file, and only for the same content: typed text is never known here. */
  private rememberFormat(text: string, saved: string, now: string): void {
    if (saved === withoutCr(now) && saved !== withoutCr(text) && this.options.isSame(saved, text)) {
      remember(this.formatted, hashOfText(text), hashOfText(saved));
    }
  }

  /**
   * Runs the work for one file one after the other. The first queue keeps the order of the calls.
   * The second one is for the real file: a link and another letter case lead to the same one.
   */
  inOrder<T>(uri: vscode.Uri, work: (key: string) => Promise<T>): Promise<T> {
    return this.enqueue(`uri ${uri.toString()}`, async () => {
      const key = await fileKey(uri);
      // Two files whose names differ only in the case wait for each other. That does no harm.
      return this.enqueue(`file ${key.toLowerCase()}`, () => work(key));
    });
  }

  private enqueue<T>(name: string, work: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(name) ?? Promise.resolve()).then(work);
    const done = (): void => {
      if (this.queues.get(name) === last) {
        this.queues.delete(name);
      }
    };
    const last: Promise<void> = result.then(done, done);
    this.queues.set(name, last);
    return result;
  }
}
