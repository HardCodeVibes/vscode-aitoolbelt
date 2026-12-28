// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The only code that writes boards. The editor and the tools for AI agents both use it.
// "SavedDocuments" changes the TextDocument and saves it.
//
// It never writes when it does not know what it replaces: unsaved typing, a file that is newer than
// the document, or a text that is no valid board. Errors never have a path of the host: agents read
// them.

import * as path from 'node:path';

import * as vscode from 'vscode';

import { sharedFiles } from '../openTabs/sharedFiles';
import { ensureEnvironmentFolder, fileKey, isOnDisk } from '../utils/folders';
import {
  asInDocument,
  type DiskText,
  documentProblem,
  hashOfText,
  hasSameContent,
  remember,
  SavedDocuments,
  type UndoProblem,
  withoutCr,
} from '../utils/savedDocuments';
import type { SaveOutcome } from '../utils/saveOutcome';
import {
  type BoardPlace,
  exists,
  isBoardFile,
  isReallyInside,
  placeOfBoard,
  writeNewFile,
} from './boardFiles';
import { emptyBoard, readBoard, writeBoard } from './format';
import { applyOperations } from './operations';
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
export function hiddenFromAgents(text: string): BoardProblem | undefined {
  try {
    if ((JSON.parse(text) as { agentAccess?: unknown } | null)?.agentAccess === false) {
      return missing();
    }
  } catch {
    // Not JSON: nobody can say that it is hidden.
  }
  return undefined;
}

/** Another text is fine if it is the same board, for example after a formatter ran in the save. */
function isSameBoard(text: string, other: string): boolean {
  return hasSameContent(text, other, (content) => {
    const read = readBoard(content);
    return read.ok ? read.board : undefined;
  });
}

function diskProblem(reason: Extract<DiskText, { ok: false }>['reason']): BoardProblem {
  switch (reason) {
    case 'missing':
      return missing();
    case 'large':
      return tooLargeFile();
    case 'unreadable':
      return problem('broken', 'The file cannot be read.');
    case 'noUtf8':
      return problem('broken', 'The file is not valid UTF-8.');
  }
}

/** Has no "await": the caller goes on with this state. */
function openProblem(
  documents: readonly vscode.TextDocument[],
  disk: string,
): BoardProblem | undefined {
  switch (documentProblem(documents, disk)) {
    case 'typing':
      return problem('typing', 'The board is open as text with unsaved changes.');
    case 'encoding':
      return problem('rules', 'The file is open with another encoding than UTF-8.', 'encoding');
    case undefined:
      return undefined;
  }
}

function undoWarning(reason: UndoProblem): string {
  switch (reason) {
    case 'untrusted':
      return vscode.l10n.t('The board was not saved, because you did not trust this folder.');
    case 'changedOnDisk':
      return vscode.l10n.t('The board was not saved, because its file has changed on disk.');
    case 'invalid':
      return vscode.l10n.t('The board was not saved, because its text is not a valid board now.');
    case 'encoding':
      return vscode.l10n.t('The board was not saved, because its encoding is not UTF-8.');
    case 'large':
      return vscode.l10n.t(
        'The board was not saved, because it would be larger than {0} MB.',
        FILE_MB,
      );
    case 'notSaved':
      return vscode.l10n.t('The board could not be saved. It has unsaved changes.');
    case 'changed':
      return vscode.l10n.t('The board was changed during the save. Check its text.');
  }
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

export class BoardService extends SavedDocuments {
  /** Who made the change from one text to another one. */
  private readonly authors = new Map<string, Actor>();

  constructor() {
    super({
      isOurs: ({ path: name }) => isBoardFile(name),
      isSame: isSameBoard,
      isValid: (text) => readBoard(text).ok,
      maxBytes: LIMITS.fileBytes,
      undoWarning,
    });
  }

  /** The board of the file. After a change of a document, call it so that "saveUndo" knows it. */
  read(uri: vscode.Uri, reader: Actor['kind'] = 'user'): Promise<BoardState> {
    return this.inOrder(uri, async (key) => {
      const noTrust = untrusted();
      if (noTrust) {
        return noTrust;
      }
      const documents = await this.openDocuments(key);
      // A link can be made while the call waits: it must not lead an agent to another board.
      if (reader === 'agent' && !(await this.mayUse(uri, reader))) {
        return missing();
      }
      const disk = await this.readDisk(uri);
      // Also for a link that is made between this check and the read. A link that exists only during
      // the read itself cannot be seen: vscode.workspace.fs cannot open a file without following links.
      if (reader === 'agent' && (await fileKey(uri)) !== key) {
        return missing();
      }
      if (!disk.ok) {
        return diskProblem(disk.reason);
      }
      const hidden = reader === 'agent' ? hiddenFromAgents(disk.text) : undefined;
      if (hidden) {
        return hidden;
      }
      this.rememberSame(documents, disk.text);
      // An agent gets no text of a file that cannot be read.
      return openProblem(documents, disk.text) ?? readBoard(disk.text, reader === 'user');
    }).catch(() => problem('broken', 'The file cannot be read.'));
  }

  /** All operations or none. */
  apply(
    uri: vscode.Uri,
    operations: readonly BoardOperation[],
    actor: Actor,
  ): Promise<ApplyResult> {
    return this.inOrder(uri, async (key): Promise<ApplyResult> => {
      const noTrust = untrusted();
      if (noTrust) {
        return refusal(noTrust);
      }
      const noFile = await this.sizeProblem(uri);
      if (noFile) {
        return refusal(diskProblem(noFile));
      }
      if (!isOnDisk(uri) || !(await this.mayUse(uri, actor.kind))) {
        return fail(WRONG_PLACE, 'wrongPlace');
      }
      const document = await vscode.workspace.openTextDocument(uri);
      const documents = await this.openDocuments(key);
      const disk = await this.readDisk(uri);
      if (!disk.ok) {
        return refusal(diskProblem(disk.reason));
      }
      // Here in the queue, so a switch that the user turned off before this call counts. Before all
      // other checks of the board: their errors would show that it is there.
      const hidden = actor.kind === 'agent' ? hiddenFromAgents(disk.text) : undefined;
      if (hidden) {
        return refusal(hidden);
      }
      // From here to the edit there is no "await", so the text cannot change in between.
      const unusable = openProblem([document, ...documents], disk.text);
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
      if (this.isTooLarge(document, after)) {
        return fail(TOO_LARGE, 'tooLarge', FILE_MB);
      }
      if (after === before) {
        return { ...result, unchanged: true };
      }
      this.rememberAuthor(before, after, actor);
      const { outcome } = await this.write(document, key, after);
      return outcome === 'saved' ? result : fail(SAVE_ERRORS[outcome], outcome);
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

  /** Who made the change that an undo took back. "before" is the text before the undo. */
  authorOfUndo(before: string, after: string): Actor | undefined {
    return this.authors.get(hashOfText(after) + hashOfText(before));
  }

  /**
   * The tools check the path too, but while the call waits, an agent can make a link, and the user can
   * close the tab.
   */
  private async mayUse(uri: vscode.Uri, kind: Actor['kind']): Promise<boolean> {
    return (
      kind === 'user' ||
      (await placeOfBoard(uri))?.containerPath !== undefined ||
      (await sharedFiles()?.isShared(uri)) === true
    );
  }

  private rememberAuthor(before: string, after: string, actor: Actor): void {
    remember(this.authors, hashOfText(before) + hashOfText(after), actor);
  }
}
