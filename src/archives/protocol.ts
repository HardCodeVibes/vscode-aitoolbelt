// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: messages between the extension and the archive view, and the texts of the view.

import type { ReadOnlyReason } from './formats';
import type { Row } from './types';

/** One path in the archive. A name in a zip file has at most 65,535 bytes. */
export const MAX_PATH_LENGTH = 65_535;
/** Paths in one message. The user can select all rows of a large folder. */
export const MAX_PATHS = 1_000_000;
export const MAX_SEARCH_LENGTH = 1000;
export const MAX_PASSWORD_LENGTH = 1000;

export interface ReadyArchiveView {
  kind: 'ready';
  fileName: string;
  typeLabel: string; // 'ZIP', 'TAR.GZ'
  folder: string; // the open folder, also when it was changed by the extension
  /** Exactly the text of the last `search` message, or '' when there is no search. */
  search: string;
  rows: Row[]; // of the folder, or of the search
  fileCount: number;
  totalSize: number;
  changeCount: number;
  write: boolean;
  readOnlyReason?: ReadOnlyReason;
  note?: string; // for example "The file changed on disk."
  /** Rows to select, for example new entries. Used once for each new `id`. Other paths are ignored. */
  select?: { id: number; paths: string[] };
}

export type ArchiveView =
  | { kind: 'loading'; percent?: number }
  | { kind: 'password'; wrong: boolean }
  | { kind: 'error'; message: string }
  | ReadyArchiveView;

export type ArchiveToWebview = { type: 'view'; view: ArchiveView };

export type ArchiveFromWebview =
  | { type: 'ready' }
  | { type: 'retry' }
  | { type: 'password'; value: string }
  | { type: 'openFolder'; path: string } // '' is the top folder; also ends the search
  | { type: 'openFile'; path: string }
  | { type: 'search'; text: string } // '' ends the search
  | { type: 'extract'; paths: string[] } // [] = all
  | { type: 'addFiles' }
  | { type: 'addFolder' }
  | { type: 'delete'; paths: string[] }
  | { type: 'restore'; paths: string[] }
  | { type: 'setWrite'; write: boolean };

function isText(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.length <= max;
}

function isPathList(value: unknown, min: number): boolean {
  if (!Array.isArray(value) || value.length < min || value.length > MAX_PATHS) {
    return false;
  }
  // Not "every": it skips holes.
  for (const path of value as unknown[]) {
    if (path === '' || !isText(path, MAX_PATH_LENGTH)) {
      return false;
    }
  }
  return true;
}

/** Checks a message of the WebView. The WebView is not trusted. */
export function isArchiveMessage(value: unknown): value is ArchiveFromWebview {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'retry':
    case 'addFiles':
    case 'addFolder':
      return true;
    case 'password':
      return isText(message['value'], MAX_PASSWORD_LENGTH);
    case 'openFolder':
      return isText(message['path'], MAX_PATH_LENGTH);
    case 'openFile':
      return message['path'] !== '' && isText(message['path'], MAX_PATH_LENGTH);
    case 'search':
      return isText(message['text'], MAX_SEARCH_LENGTH);
    case 'extract':
      return isPathList(message['paths'], 0);
    case 'delete':
    case 'restore':
      // An empty list must never mean "all" here.
      return isPathList(message['paths'], 1);
    case 'setWrite':
      return typeof message['write'] === 'boolean';
    default:
      return false;
  }
}

/** All texts of the archive view (translated by the extension, see WEBVIEW_STRINGS). */
export const ARCHIVE_STRINGS = [
  'Loading archive...',
  '{0}%',
  'Try Again',
  'This archive needs a password.',
  'Wrong password. Try again.',
  'Password',
  'Open',
  'Search files',
  'Add...',
  'Add Files...',
  'Add Folder...',
  'Delete',
  'Restore',
  'Extract',
  'Extract All...',
  'Extract 1 Item...',
  'Extract {0} Items...',
  'Deleted items cannot be extracted.',
  'Mode',
  'Read-only',
  'Write',
  'Add and delete files',
  'Folder path',
  'Files in the archive',
  'Name',
  'Change',
  'Size',
  'Modified',
  'Actions',
  'Folder',
  'Link to {0}',
  'Link',
  'Added',
  'Changed',
  'Deleted',
  'Contains changes',
  'This folder is empty.',
  'This archive is empty.',
  'No files match your search.',
  '1 file',
  '{0} files',
  '{0} selected',
  '1 unsaved change',
  '{0} unsaved changes',
  '7-Zip cannot write {0} files.',
  'You selected too many items, or a name is too long. Select fewer items.',
  '{0} files are always read-only. You can extract files, but not add or delete them.',
  'Split archives are always read-only. You can extract files, but not add or delete them.',
  'This is a copy of an archive from another place, so it is read-only.',
  '7-Zip found a problem in this archive. A change could lose data, so it is read-only.',
  'This archive has hard links. A change could break them, so it is read-only.',
  'This archive has extra data for all files (a global header). A change would lose it, so it is read-only.',
  'You cannot write to this file or its folder, so the archive is read-only.',
  'This workspace is not trusted. Trust it to change the archive.',
  '7-Zip cannot pack this kind of tar file again, so it is read-only.',
] as const;

export type ArchiveString = (typeof ARCHIVE_STRINGS)[number];

/** Why **Write** is disabled. `{0}` is the type label. */
export const READ_ONLY_TEXTS: Readonly<Record<ReadOnlyReason, ArchiveString>> = {
  format: '{0} files are always read-only. You can extract files, but not add or delete them.',
  split: 'Split archives are always read-only. You can extract files, but not add or delete them.',
  nested: 'This is a copy of an archive from another place, so it is read-only.',
  warning: '7-Zip found a problem in this archive. A change could lose data, so it is read-only.',
  hardLinks: 'This archive has hard links. A change could break them, so it is read-only.',
  globalHeader:
    'This archive has extra data for all files (a global header). A change would lose it, so it is read-only.',
  place: 'You cannot write to this file or its folder, so the archive is read-only.',
  untrusted: 'This workspace is not trusted. Trust it to change the archive.',
  packedTar: '7-Zip cannot pack this kind of tar file again, so it is read-only.',
};
