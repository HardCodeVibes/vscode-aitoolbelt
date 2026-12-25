// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the texts of the archive editor for the user. The extension passes vscode.l10n. Each text is
// a literal in an l10n.t call, so the l10n tooling finds it.

import { CanceledError } from './engine/client';
import type { ExtractResult, SkipReason } from './extract';
import { type L10n, LocalError } from './l10n';
import { ArchiveError, STOPPED, UNKNOWN_WARNING } from './reader';
import { SaveCheckError } from './saveCheck';
import { visibleText } from './visibleText';

/** 7-Zip can write one line for each entry. */
const MAX_DETAIL = 300;

export interface Question {
  message: string;
  detail: string;
  /** The button that goes on. VS Code adds Cancel. */
  button: string;
}

function systemText(l10n: L10n, code: string): string {
  switch (code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return l10n.t('The file or its folder does not exist.');
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return l10n.t('You do not have the rights for this file or folder.');
    case 'EBUSY':
    case 'ETXTBSY':
      return l10n.t('Another program uses this file.');
    case 'ENOSPC':
    case 'EDQUOT':
      return l10n.t('There is not enough free space on the disk.');
    default:
      return l10n.t('The system could not use a file ({0}).', code);
  }
}

/** A text from Node.js or the Worker can have paths of our work folders. It gets an own text. */
function ownText(l10n: L10n, error: unknown, message: string): string {
  const { code } = (error ?? {}) as { code?: unknown };
  const isSystemCode = typeof code === 'string' && /^E[A-Z0-9_]+$/.test(code);
  const systemCode = isSystemCode ? code : /^(E[A-Z0-9_]{2,}): /.exec(message)?.[1];
  if (systemCode !== undefined) {
    return systemText(l10n, systemCode);
  }
  if (message.startsWith('7-Zip could not use the files')) {
    return l10n.t('7-Zip could not read or write a file.');
  }
  if (message === STOPPED || /^7-Zip (crashed|stopped)\b/.test(message)) {
    return l10n.t('7-Zip stopped because of an internal error.');
  }
  return message.length > MAX_DETAIL ? message.slice(0, MAX_DETAIL) + '...' : message;
}

/** Can have names from the archive: use messageText before VS Code shows it. */
export function errorText(l10n: L10n, error: unknown): string {
  if (error instanceof CanceledError) {
    return l10n.t('Canceled.');
  }
  const message =
    error instanceof LocalError
      ? error.text(l10n)
      : error instanceof Error
        ? error.message
        : String(error);
  if (error instanceof SaveCheckError) {
    return l10n.t(
      'The archive was not changed, because the check after the save failed: {0}',
      message,
    );
  }
  if (!(error instanceof ArchiveError)) {
    return ownText(l10n, error, message);
  }
  switch (error.code) {
    case 'passwordNeeded':
      return l10n.t('This archive needs a password.');
    case 'wrongPassword':
      return l10n.t('The password is wrong.');
    case 'notArchive':
      return l10n.t('7-Zip cannot open this file as an archive.');
    case 'noSpace':
      return l10n.t('There is not enough free space on the disk.');
    case 'damaged':
      return message === error.code
        ? l10n.t('The archive is damaged.')
        : l10n.t('The archive is damaged. ({0})', ownText(l10n, undefined, message));
    case 'failed':
      return message === error.code
        ? l10n.t('7-Zip could not finish the work.')
        : ownText(l10n, undefined, message);
  }
}

function skipText(l10n: L10n, reason: SkipReason): string {
  switch (reason) {
    case 'outside':
      return l10n.t('The name leads out of the folder that you picked.');
    case 'invalidName':
      return l10n.t('This name cannot be used on this system.');
    case 'sameName':
      return l10n.t('Another entry has the same name on this system.');
    case 'link':
      return l10n.t('This link has no safe target in the folder that you picked.');
    case 'damaged':
      return l10n.t('The content is damaged.');
    case 'exists':
      return l10n.t('There is already a file or folder with this name.');
    case 'failed':
      return l10n.t('The system refused to write it.');
  }
}

export interface ExtractSummary {
  text: string;
  isProblem: boolean;
  /** extractReport has more to say. */
  hasDetails: boolean;
}

export function extractSummary(l10n: L10n, result: ExtractResult): ExtractSummary {
  const { files, skipped, stopped, kept = [] } = result;
  const [firstKept] = kept;
  const parts = [
    stopped === undefined ? undefined : l10n.t('The disk is full, so the extract is not complete.'),
    files === 1 ? l10n.t('Extracted 1 file.') : l10n.t('Extracted {0} files.', files),
    skipped.length === 0
      ? undefined
      : skipped.length === 1
        ? l10n.t('1 entry was skipped.')
        : l10n.t('{0} entries were skipped.', skipped.length),
    firstKept === undefined
      ? undefined
      : kept.length === 1
        ? l10n.t(
            'One of your old files could not go back to its place. It is here: {0}',
            firstKept.file,
          )
        : l10n.t(
            '{0} of your old files could not go back to their places. The first one is here: {1}',
            ...[kept.length, firstKept.file],
          ),
  ].filter((part) => part !== undefined);
  return {
    text: parts.join(' '),
    isProblem: parts.length > 1,
    hasDetails: skipped.length + kept.length > 0,
  };
}

/** A text document with all skipped entries. */
export function extractReport(l10n: L10n, { skipped, kept = [] }: ExtractResult): string {
  const lines: string[] = [];
  if (skipped.length > 0) {
    lines.push(l10n.t('These entries were not extracted:'), '');
    for (const { path, reason } of skipped) {
      lines.push(visibleText(path), '    ' + skipText(l10n, reason));
    }
  }
  if (kept.length > 0) {
    lines.push(...(lines.length > 0 ? [''] : []));
    lines.push(l10n.t('These old files could not go back to their places:'), '');
    for (const { path, file } of kept) {
      lines.push(visibleText(path), '    ' + l10n.t('The old file is here: {0}', file));
    }
  }
  return lines.join('\n') + '\n';
}

export function changedOnDiskQuestion(l10n: L10n): Question {
  return {
    message: l10n.t('Another program changed the file since you opened the archive.'),
    detail: l10n.t(
      'Your changes go into the new version of the archive. What the other program changed stays, except entries that you replaced or deleted. With Save As, a file that is now at the new place is replaced.',
    ),
    button: l10n.t('Save Anyway'),
  };
}

export function cannotKeepQuestion(l10n: L10n): Question {
  return {
    message: l10n.t('The old content of some entries cannot be kept.'),
    detail: l10n.t(
      'There is not enough free space, or an entry is damaged. You can save, but undo of these changes will not work after the save.',
    ),
    button: l10n.t('Save Anyway'),
  };
}

export function otherZipQuestion(l10n: L10n, fileName: string): Question {
  const detail = [
    l10n.t(
      'A change can make this file invalid for the program that uses it. For example, its signature does not fit anymore.',
    ),
    ...(/\.epub$/i.test(fileName)
      ? [l10n.t('Some e-book readers can refuse the changed file.')]
      : []),
  ];
  return {
    message: l10n.t('"{0}" is a zip file that another program uses.', fileName),
    detail: detail.join(' '),
    button: l10n.t('Write Anyway'),
  };
}

export function largeFileQuestion(l10n: L10n, entry: string): Question {
  return {
    message: l10n.t('"{0}" is larger than 50 MB.', nameOf(entry)),
    detail: l10n.t('VS Code loads the whole file into memory. This can take a while.'),
    button: l10n.t('Open Anyway'),
  };
}

export function autoSaveQuestion(l10n: L10n): Question {
  return {
    message: l10n.t('Auto save is on.'),
    detail: l10n.t('VS Code writes changes to the archive without a question.'),
    button: l10n.t('Write Anyway'),
  };
}

function nameOf(entry: string): string {
  return visibleText(entry.slice(entry.lastIndexOf('/') + 1));
}

/** The name of the undo step. */
export function addLabel(l10n: L10n, kind: 'files' | 'folders', picked: readonly string[]): string {
  const [first = ''] = picked;
  if (picked.length === 1) {
    return l10n.t('Add {0}', nameOf(first));
  }
  return kind === 'files'
    ? l10n.t('Add {0} files', picked.length)
    : l10n.t('Add {0} folders', picked.length);
}

/** The name of the undo step. */
export function itemLabel(
  l10n: L10n,
  action: 'delete' | 'restore',
  entries: readonly string[],
): string {
  const [first = ''] = entries;
  if (action === 'delete') {
    return entries.length === 1
      ? l10n.t('Delete {0}', nameOf(first))
      : l10n.t('Delete {0} items', entries.length);
  }
  return entries.length === 1
    ? l10n.t('Restore {0}', nameOf(first))
    : l10n.t('Restore {0} items', entries.length);
}

export interface NoteState {
  /** From 7-Zip. */
  warning?: string | undefined;
  diskChange?: 'changed' | 'missing' | undefined;
  hasChanges: boolean;
  isRestoreFailed: boolean;
}

function warningText(l10n: L10n, warning: string): string {
  const lines = warning
    .split('\n')
    .map((line) =>
      line === UNKNOWN_WARNING ? l10n.t('7-Zip opened the archive with a warning.') : line,
    );
  return lines.join('; ');
}

/** What the view shows above the list, one line for each fact. */
export function viewNote(l10n: L10n, state: NoteState): string | undefined {
  const lines = [
    state.isRestoreFailed
      ? l10n.t('The unsaved changes of your last session do not fit to this archive anymore.')
      : undefined,
    state.diskChange === 'changed'
      ? l10n.t(
          'Another program changed this file. Your unsaved changes are still here. When you save, they go into the new version of the file.',
        )
      : undefined,
    state.diskChange === 'missing'
      ? state.hasChanges
        ? l10n.t(
            'This file was deleted or moved. Your unsaved changes are still here, but you can only save them when the file is back.',
          )
        : l10n.t('This file was deleted or moved.')
      : undefined,
    state.warning === undefined
      ? undefined
      : l10n.t('7-Zip reports a problem: {0}', warningText(l10n, state.warning)),
  ].filter((line) => line !== undefined);
  return lines.length === 0 ? undefined : lines.join('\n');
}
