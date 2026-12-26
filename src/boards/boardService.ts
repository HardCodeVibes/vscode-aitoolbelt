// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The only code that writes boards. The editor and the tools for AI agents both use it. It changes
// the TextDocument and saves it, so each change is one undo step, also without a tab.
//
// It never writes when it does not know what it replaces: unsaved typing, a file that is newer than
// the document, or a text that is no valid board. Errors never have a path of the host: agents read
// them.

import { createHash } from 'node:crypto';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { ensureEnvironmentFolder } from '../utils/folders';
import {
  type BoardPlace,
  exists,
  fileKey,
  isBoardFile,
  isOnDisk,
  isReallyInside,
  placeOfBoard,
  writeNewFile,
} from './boardFiles';
import { emptyBoard, readBoard, smallestChange, writeBoard } from './format';
import { applyOperations } from './operations';
import { type SaveOutcome, type SaveState, saveOutcome } from './saveOutcome';
import { FILE_MB, LIMITS } from './types';
import type { Actor, Board, BoardOperation, OperationResult, Problem, ProblemCode } from './types';

type BoardProblem = Problem & {
  ok: false;
  reason: 'broken' | 'newer' | 'rules' | 'typing' | 'untrusted' | 'large' | 'missing';
  /** English, for agents. */
  detail: string;
};
export type BoardState = { ok: true; board: Board } | BoardProblem;
/** "unchanged": the operations changed nothing, so nothing was written. */
export type ApplyResult = OperationResult & { unchanged?: true };
type ApplyError = Extract<ApplyResult, { ok: false }>;

/** Errors with this text are sure that the file did not change. */
export const NOTHING_WRITTEN = 'Nothing was written.';
const CHANGED = `The file has just changed on disk. ${NOTHING_WRITTEN}`;
const NOT_SAVED = `The board could not be saved. ${NOTHING_WRITTEN}`;
const STILL_UNSAVED =
  'The board could not be saved. The open document has unsaved changes. The user must check them in VS Code and save or undo them. Read the board before you try again.';
/** VS Code still has the old time of the file, so it refuses each save until the user reverts. */
const NEEDS_REVERT = `${NOT_SAVED} The document in VS Code is marked as unsaved. The user should open the file and run "File: Revert File" in VS Code. Do not try again before that.`;
const MIXED =
  'The document was changed at the same time, so the file may have only a part of this change. Read the board before you do anything else.';
const UNCLEAR =
  'The file cannot be read now, so it is not clear if it has this change. Read the board before you do anything else.';
const TOO_LARGE = `The board would be larger than ${FILE_MB} MB. ${NOTHING_WRITTEN}`;
const WRONG_PLACE = `The board is not in a place that can be used. ${NOTHING_WRITTEN}`;
const ALREADY_EXISTS = `The file already exists. ${NOTHING_WRITTEN}`;

type SaveFailure = Exclude<SaveOutcome, 'saved'>;

const SAVE_ERRORS: Record<SaveFailure, string> = {
  notSaved: NOT_SAVED,
  needsRevert: NEEDS_REVERT,
  changedOnDisk: CHANGED,
  stillUnsaved: STILL_UNSAVED,
  mixed: MIXED,
  unclear: UNCLEAR,
};

/** Changes that "authorOfUndo" and "hasFormatStep" know. */
const MAX_HISTORY = 500;

const fail = (error: string, code: ProblemCode, limit?: number): ApplyError => ({
  ok: false,
  error,
  code,
  ...(limit === undefined ? {} : { limit }),
});

const problem = (
  reason: BoardProblem['reason'],
  detail: string,
  code: ProblemCode = reason,
): BoardProblem => ({ ok: false, reason, code, detail });

const missing = (): BoardProblem => problem('missing', 'The board does not exist.');

const tooLargeFile = (): BoardProblem => ({
  ...problem('large', `The file is larger than ${FILE_MB} MB.`),
  limit: FILE_MB,
});

const refusal = ({ detail, code, limit }: BoardProblem): ApplyError => ({
  ...fail(`${detail} ${NOTHING_WRITTEN}`, code, limit),
  detail,
});

export function untrusted(): BoardProblem | undefined {
  return vscode.workspace.isTrusted
    ? undefined
    : problem('untrusted', 'The user did not trust this folder in VS Code.');
}

/**
 * A board with "agentAccess": false is like a missing file for agents. Also a file that breaks a
 * rule: only the JSON must be readable.
 */
function hiddenFromAgents(text: string): BoardProblem | undefined {
  try {
    if ((JSON.parse(text) as { agentAccess?: unknown } | null)?.agentAccess === false) {
      return missing();
    }
  } catch {
    // Not JSON: nobody can say that it is hidden.
  }
  return undefined;
}

/** A document has one kind of line break, but a file can have more. Only the text counts. */
function withoutCr(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function hash(text: string): string {
  return createHash('sha256').update(withoutCr(text)).digest('hex');
}

/** As the newest entry. The oldest one goes when there are too many. */
function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  const [oldest] = map.keys();
  if (map.size > MAX_HISTORY && oldest !== undefined) {
    map.delete(oldest);
  }
}

/** The text with the line breaks that the document gives it. */
function asInDocument(document: vscode.TextDocument, text: string): string {
  const lines = withoutCr(text);
  return document.eol === vscode.EndOfLine.CRLF ? lines.replace(/\n/g, '\r\n') : lines;
}

async function sizeProblem(uri: vscode.Uri): Promise<BoardProblem | undefined> {
  try {
    const { type, size } = await vscode.workspace.fs.stat(uri);
    if ((type & vscode.FileType.File) !== 0) {
      return size > LIMITS.fileBytes ? tooLargeFile() : undefined;
    }
  } catch {
    // The same answer as for a folder.
  }
  return missing();
}

/** The text of the file without a BOM, with "\n" as line break. */
async function readDisk(uri: vscode.Uri): Promise<{ ok: true; text: string } | BoardProblem> {
  const tooLarge = await sizeProblem(uri);
  if (tooLarge) {
    return tooLarge;
  }
  let bytes: Uint8Array;
  try {
    bytes = await vscode.workspace.fs.readFile(uri);
  } catch {
    return problem('broken', 'The file cannot be read.');
  }
  try {
    // With "fatal": a save would replace bytes that are not UTF-8.
    return { ok: true, text: withoutCr(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch {
    return problem('broken', 'The file is not valid UTF-8.');
  }
}

/** All open documents of this file, also those with another spelling of its path. */
async function openDocuments(key: string): Promise<vscode.TextDocument[]> {
  const boards = vscode.workspace.textDocuments.filter(
    ({ isClosed, uri }) => !isClosed && isBoardFile(uri.path),
  );
  const keys = await Promise.all(boards.map(({ uri }) => fileKey(uri)));
  return boards.filter((_document, index) => keys[index] === key);
}

/** Another encoding would lose characters in the save. */
function isUtf8({ encoding }: vscode.TextDocument): boolean {
  return ['utf8', 'utf8bom'].includes(encoding);
}

/** Would the file of the document be above the limit with this text? */
function isTooLarge(document: vscode.TextDocument, text: string): boolean {
  const bom = document.encoding === 'utf8bom' ? 3 : 0;
  return Buffer.byteLength(text) + bom > LIMITS.fileBytes;
}

/** Another text is fine if it is the same board, for example after a formatter ran in the save. */
function isSameBoard(text: string, other: string): boolean {
  if (withoutCr(text) === withoutCr(other)) {
    return true;
  }
  const [first, second] = [readBoard(text), readBoard(other)];
  return first.ok && second.ok && JSON.stringify(first.board) === JSON.stringify(second.board);
}

function compare(disk: string, before: string, after: string): SaveState['disk'] {
  if (isSameBoard(disk, after)) {
    return 'after';
  }
  return disk === withoutCr(before) ? 'before' : 'other';
}

/** Why the open documents forbid a change. Has no "await": the caller goes on with this state. */
function documentProblem(
  documents: readonly vscode.TextDocument[],
  disk: string,
): BoardProblem | undefined {
  for (const document of documents) {
    if (document.isDirty && withoutCr(document.getText()) !== disk) {
      return problem('typing', 'The board is open as text with unsaved changes.');
    }
    if (!isUtf8(document)) {
      return problem('rules', 'The file is open with another encoding than UTF-8.', 'encoding');
    }
  }
  return undefined;
}

/**
 * Is the file still the same one, with this text? The check of VS Code may not see a newer file of the
 * same size, for example after "todo" became "done". A save also follows a link that is new.
 */
async function isStillOnDisk(uri: vscode.Uri, key: string, text: string): Promise<boolean> {
  const disk = await readDisk(uri);
  return disk.ok && disk.text === withoutCr(text) && (await fileKey(uri)) === key;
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

/** The folder of a new board, created if it is missing. Throws if an agent put a link into its path. */
async function createFolder(place: BoardPlace | undefined, uri: vscode.Uri): Promise<vscode.Uri> {
  const folder = vscode.Uri.joinPath(uri, '..');
  if (place?.containerPath === undefined) {
    await vscode.workspace.fs.createDirectory(folder);
    return folder;
  }
  // Agents can write there, so this looks at each part of the path again.
  const parts = path.relative(place.root.fsPath, folder.fsPath).split(path.sep);
  return ensureEnvironmentFolder(place.root, parts);
}

export class BoardService implements vscode.Disposable {
  /** The last work per file. An entry goes away when nothing waits. */
  private readonly queues = new Map<string, Promise<void>>();
  /**
   * The hash of the text in the file when it was last the same as the document. If the file has
   * another text now, someone else wrote it.
   */
  private readonly known = new WeakMap<vscode.TextDocument, string>();
  /** Who made the change from one text to another one. */
  private readonly authors = new Map<string, Actor>();
  /** Texts that a formatter changed in a save of this service, and what it made of them. */
  private readonly formatted = new Map<string, string>();
  private readonly saves = vscode.workspace.onDidSaveTextDocument((document) => {
    if (isBoardFile(document.uri.path)) {
      const text = document.getText();
      // In the queue, so an undo right after the save already knows it.
      void this.inOrder(document.uri, () => this.rememberSave(document, text));
    }
  });

  dispose(): void {
    this.saves.dispose();
  }

  /** The board of the file. After a change of a document, call it so that "saveUndo" knows it. */
  read(uri: vscode.Uri, reader: Actor['kind'] = 'user'): Promise<BoardState> {
    return this.inOrder(uri, async (key) => {
      const noTrust = untrusted();
      if (noTrust) {
        return noTrust;
      }
      const documents = await openDocuments(key);
      // A link can be made while the call waits: it must not lead an agent to another board.
      if (reader === 'agent' && !(await this.mayUse(uri, reader))) {
        return missing();
      }
      const disk = await readDisk(uri);
      // Also for a link that is made between this check and the read. A link that exists only during
      // the read itself cannot be seen: vscode.workspace.fs cannot open a file without following links.
      if (reader === 'agent' && (await fileKey(uri)) !== key) {
        return missing();
      }
      if (!disk.ok) {
        return disk;
      }
      const hidden = reader === 'agent' ? hiddenFromAgents(disk.text) : undefined;
      if (hidden) {
        return hidden;
      }
      this.rememberSame(documents, disk.text);
      // An agent gets no text of a file that cannot be read.
      return documentProblem(documents, disk.text) ?? readBoard(disk.text, reader === 'user');
    }).catch(() => problem('broken', 'The file cannot be read.'));
  }

  /** All operations or none. */
  apply(
    uri: vscode.Uri,
    operations: readonly BoardOperation[],
    actor: Actor,
  ): Promise<ApplyResult> {
    return this.inOrder(uri, async (key): Promise<ApplyResult> => {
      const noStart = untrusted() ?? (await sizeProblem(uri));
      if (noStart) {
        return refusal(noStart);
      }
      if (!isOnDisk(uri) || !(await this.mayUse(uri, actor.kind))) {
        return fail(WRONG_PLACE, 'wrongPlace');
      }
      const document = await vscode.workspace.openTextDocument(uri);
      const documents = await openDocuments(key);
      const disk = await readDisk(uri);
      if (!disk.ok) {
        return refusal(disk);
      }
      // Here in the queue, so a switch that the user turned off before this call counts. Before all
      // other checks of the board: their errors would show that it is there.
      const hidden = actor.kind === 'agent' ? hiddenFromAgents(disk.text) : undefined;
      if (hidden) {
        return refusal(hidden);
      }
      // From here to the edit there is no "await", so the text cannot change in between.
      const unusable = documentProblem([document, ...documents], disk.text);
      if (unusable) {
        return refusal(unusable);
      }
      const before = document.getText();
      if (withoutCr(before) !== disk.text) {
        return fail(CHANGED, 'changedOnDisk');
      }
      this.rememberSame([document], disk.text);
      const current = readBoard(before, actor.kind === 'user');
      if (!current.ok) {
        return refusal(current);
      }
      const result = applyOperations(current.board, operations, {
        actor,
        now: new Date().toISOString(),
      });
      if (!result.ok) {
        return result;
      }
      const after = asInDocument(document, writeBoard(result.board, before));
      if (isTooLarge(document, after)) {
        return fail(TOO_LARGE, 'tooLarge', FILE_MB);
      }
      if (after === before) {
        return { ...result, unchanged: true };
      }
      this.rememberAuthor(before, after, actor);
      const failure = await this.writeDocument(document, key, before, after);
      return failure === undefined ? result : fail(SAVE_ERRORS[failure], failure);
    }).catch(() => fail(NOT_SAVED, 'notSaved'));
  }

  /** Writes a new file. It never replaces one, not even an empty one. */
  create(
    uri: vscode.Uri,
    title: string | undefined,
    operations: readonly BoardOperation[],
    actor: Actor,
  ): Promise<ApplyResult> {
    return this.inOrder(uri, async (): Promise<ApplyResult> => {
      const noTrust = untrusted();
      if (noTrust) {
        return refusal(noTrust);
      }
      const place = isOnDisk(uri) ? await placeOfBoard(uri) : undefined;
      if (
        !isOnDisk(uri) ||
        !isBoardFile(uri.path) ||
        (actor.kind === 'agent' && place?.containerPath === undefined) ||
        (place && !(await isReallyInside(place.root, uri)))
      ) {
        return fail(WRONG_PLACE, 'wrongPlace');
      }
      if (await exists(uri)) {
        return fail(ALREADY_EXISTS, 'exists');
      }
      const result = applyOperations(emptyBoard(title), operations, {
        actor,
        now: new Date().toISOString(),
      });
      if (!result.ok) {
        return result;
      }
      const content = new TextEncoder().encode(writeBoard(result.board, ''));
      if (content.length > LIMITS.fileBytes) {
        return fail(TOO_LARGE, 'tooLarge', FILE_MB);
      }
      const folder = await createFolder(place, uri);
      const isWritten = await writeNewFile(folder, path.posix.basename(uri.path), content);
      return isWritten ? result : fail(ALREADY_EXISTS, 'exists');
    }).catch(() => fail(NOT_SAVED, 'notSaved'));
  }

  /**
   * Saves after an undo or a redo in a board tab. The document can still say that it is not unsaved.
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
    const warning = await this.inOrder(document.uri, () =>
      this.saveDocument(document, step, save, () => {
        isLater = true;
      }),
    ).catch(() => vscode.l10n.t('The board could not be saved. It has unsaved changes.'));
    if (warning !== undefined) {
      void vscode.window.showWarningMessage(warning);
    }
    return warning === undefined && !isLater;
  }

  /** Who made the change that an undo took back. "before" is the text before the undo. */
  authorOfUndo(before: string, after: string): Actor | undefined {
    return this.authors.get(hash(after) + hash(before));
  }

  /**
   * Did a formatter change this text in a save of this service? VS Code gives that an undo step of
   * its own. Both texts are the same board. It waits for a save that still runs.
   */
  hasFormatStep(uri: vscode.Uri, text: string, formatted?: string): Promise<boolean> {
    return this.inOrder(uri, () => {
      const known = this.formatted.get(hash(text));
      return Promise.resolve(
        known !== undefined && (formatted === undefined || known === hash(formatted)),
      );
    });
  }

  /** The warning for the user, if the text was not saved. */
  private async saveDocument(
    document: vscode.TextDocument,
    step: string,
    save: () => Thenable<unknown>,
    later: () => void,
  ): Promise<string | undefined> {
    if (document.isClosed) {
      return undefined;
    }
    if (untrusted()) {
      return vscode.l10n.t('The board was not saved, because you did not trust this folder.');
    }
    const disk = await readDisk(document.uri);
    const text = document.getText();
    if (text !== step) {
      later();
      return undefined;
    }
    if (disk.ok && disk.text === withoutCr(text)) {
      this.rememberSame([document], disk.text);
      return undefined;
    }
    if (!disk.ok || hash(disk.text) !== this.known.get(document)) {
      return vscode.l10n.t('The board was not saved, because its file has changed on disk.');
    }
    if (!readBoard(text).ok) {
      return vscode.l10n.t('The board was not saved, because its text is not a valid board now.');
    }
    if (!isUtf8(document)) {
      return vscode.l10n.t('The board was not saved, because its encoding is not UTF-8.');
    }
    if (isTooLarge(document, text)) {
      return vscode.l10n.t(
        'The board was not saved, because it would be larger than {0} MB.',
        FILE_MB,
      );
    }
    // No "await" since the text was read, so this saves the text that was checked.
    try {
      await save();
    } catch {
      // Like a save that says no.
    }
    // Only the file counts: with an undo during the write, VS Code answers false although the file
    // is written. The next undo can also get into the save.
    const saved = await readDisk(document.uri);
    const now = document.getText();
    if (!saved.ok || (saved.text === disk.text && saved.text !== withoutCr(now))) {
      return vscode.l10n.t('The board could not be saved. It has unsaved changes.');
    }
    if (
      !readBoard(saved.text).ok ||
      !(isSameBoard(saved.text, text) || isSameBoard(saved.text, now))
    ) {
      return vscode.l10n.t('The board was changed during the save. Check its text.');
    }
    this.known.set(document, hash(saved.text));
    this.rememberFormat(text, saved.text, now);
    return undefined;
  }

  /** Edits and saves. Returns the error, and then the document has the text of the file again. */
  private async writeDocument(
    document: vscode.TextDocument,
    key: string,
    before: string,
    after: string,
  ): Promise<SaveFailure | undefined> {
    const wasUnsaved = document.isDirty;
    let save: SaveState['save'] = 'none';
    let version: number | undefined;
    try {
      const isEdited = await replaceText(document, after);
      version = document.version;
      if (
        isEdited &&
        (await isStillOnDisk(document.uri, key, before)) &&
        // Last and without "await" before the save: the user can type or undo at any time.
        document.getText() === after
      ) {
        save = 'refused';
        save = (await document.save()) ? 'done' : 'refused';
      }
    } catch {
      // Handled like an edit or a save that says no.
    }
    const disk = await readDisk(document.uri);
    const isOurs = document.getText() === after && document.version === version;
    const outcome = saveOutcome({
      save,
      disk: !disk.ok ? 'unreadable' : compare(disk.text, before, after),
      document: isOurs ? 'ours' : document.getText() === before ? 'before' : 'changed',
      wasUnsaved,
    });
    if (outcome === 'saved') {
      if (disk.ok) {
        this.known.set(document, hash(disk.text));
        if (disk.text === withoutCr(after)) {
          // From an earlier save with a formatter. A redo would go over a real change.
          this.formatted.delete(hash(after));
        } else {
          this.rememberFormat(after, disk.text, document.getText());
        }
      }
      return undefined;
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
        return 'stillUnsaved';
      }
    }
    return outcome;
  }

  /** Only the text that is really in the file: the document can already have the next change. */
  private async rememberSave(document: vscode.TextDocument, text: string): Promise<void> {
    const disk = await readDisk(document.uri);
    if (disk.ok && disk.text === withoutCr(text)) {
      this.known.set(document, hash(text));
    }
  }

  /** The tools check the path too, but an agent can make a link while the call waits. */
  private async mayUse(uri: vscode.Uri, kind: Actor['kind']): Promise<boolean> {
    return kind === 'user' || (await placeOfBoard(uri))?.containerPath !== undefined;
  }

  private rememberSame(documents: readonly vscode.TextDocument[], disk: string): void {
    for (const document of documents) {
      if (withoutCr(document.getText()) === disk) {
        this.known.set(document, hash(disk));
      }
    }
  }

  private rememberAuthor(before: string, after: string, actor: Actor): void {
    remember(this.authors, hash(before) + hash(after), actor);
  }

  /** Only a text that is in the file, and only for the same board: typed text is never known here. */
  private rememberFormat(text: string, saved: string, now: string): void {
    if (saved === withoutCr(now) && saved !== withoutCr(text) && isSameBoard(saved, text)) {
      remember(this.formatted, hash(text), hash(saved));
    }
  }

  /**
   * Runs the work for one file one after the other. The first queue keeps the order of the calls.
   * The second one is for the real file: a link and another letter case lead to the same one.
   */
  private inOrder<T>(uri: vscode.Uri, work: (key: string) => Promise<T>): Promise<T> {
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
