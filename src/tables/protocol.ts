// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: messages between the extension and the table view, and the texts of the view.
// Row and column numbers start at 0 and count the header row. A "place" is a number in the shown list,
// which has only the rows of the search and never the header row.

import type { TableEdit } from './csv/edit';
import { MAX_COLUMNS, MAX_SHOWN_ROWS, MAX_TEXT_BYTES } from './limits';
import type { Cell } from './types';

/** Longer texts are cut for the list. */
export const MAX_SHOWN_TEXT = 1000;
/** Rows in one answer. */
export const MAX_ROWS_PER_ANSWER = 500;
export const MAX_SEARCH_LENGTH = 1000;
/** Characters of one cell in an edit. */
export const MAX_CELL_LENGTH = 1_000_000;
export const MAX_EDIT_CELLS = 1_000_000;

export interface ShownCell extends Cell {
  isCut?: true; // longer than MAX_SHOWN_TEXT: ask for the whole text before editing
  isChanged?: true;
}

export interface ShownRow {
  row: number;
  /** Can be shorter than `columns`; the rest is empty. */
  cells: ShownCell[];
}

export interface ReadyTableView {
  kind: 'ready';
  /** New for each change of the content, sheet, search or header. Never goes back. */
  version: number;
  typeLabel: string; // 'CSV'
  details: string[]; // 'Comma', 'UTF-8'
  canPickDelimiter: boolean;
  sheets: string[];
  sheet: number;
  hiddenSheets: number;
  /** Undefined: A, B, C. Can be shorter than `columns`. */
  header: ShownCell[] | undefined;
  canToggleHeader: boolean;
  columns: number;
  shownRows: number; // of the search, without the header
  totalRows: number; // that the table has, without the header
  search: string;
  widthHints: number[]; // longest text of the first 100 rows, in characters, at most 40
  write: boolean;
  /**
   * The answer to the edit or paste with this `id`. `done` is false when nothing was changed. Without it, this is
   * only a new view, and the edit still waits. When more than this edit changed since the last view,
   * send that new version first without an answer, then the answer.
   */
  editAnswer?: { id: number; done: boolean };
  /**
   * The `id` of the newest `search`, `header`, `sheet` or `setWrite` that is done, also when it failed
   * or changed nothing. It answers the older ones too. Edits wait for it.
   */
  requestAnswer?: number;
  /**
   * Since the last view only the search or the header switch changed, not the file: all row numbers
   * still mean the same rows. Without it, a new `version` closes an open cell editor.
   */
  sameContent?: true;
  readOnlyText?: string; // why Write is disabled
  changes: { count: number } | { count: undefined } | undefined; // undefined: nothing unsaved
  note?: string;
}

export type TableViewState =
  { kind: 'loading' } | { kind: 'error'; message: string; canRetry: boolean } | ReadyTableView;

export type TableToWebview =
  | { type: 'view'; view: TableViewState }
  /**
   * `from` is the place of the first row. There can be fewer rows than asked for, but at least one
   * when there is one: the view asks again for the rest.
   */
  | { type: 'rows'; version: number; from: number; rows: ShownRow[] }
  | { type: 'cell'; version: number; row: number; column: number; text: string };

export type TableFromWebview =
  | { type: 'ready' | 'retry' | 'cancel' | 'pickDelimiter' }
  | { type: 'rows'; version: number; from: number; to: number } // places, without `to`
  | { type: 'cell'; version: number; row: number; column: number }
  /** The next four get a `requestAnswer`. Their `id` is from the same counter as in `edit`. */
  | { type: 'sheet'; id: number; sheet: number }
  | { type: 'search'; id: number; text: string } // '' ends the search
  | { type: 'header'; id: number; on: boolean }
  | { type: 'setWrite'; id: number; write: boolean }
  | { type: 'edit'; id: number; version: number; edit: TableEdit }
  /** `from` and `to` are places, without `to`. */
  | { type: 'copy'; version: number; from: number; to: number; column: number; columns: number }
  /** `id` is from the same counter as in `edit`, and gets an `editAnswer` too. */
  | { type: 'paste'; id: number; version: number; row: number; column: number };

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

function isWhole(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** For versions and ids. */
function isCounter(value: unknown): boolean {
  return isWhole(value, 0, Number.MAX_SAFE_INTEGER);
}

function isRow(value: unknown): boolean {
  return isWhole(value, 0, MAX_SHOWN_ROWS);
}

function isColumn(value: unknown): boolean {
  return isWhole(value, 0, MAX_COLUMNS - 1);
}

/** At least one place. */
function isRange(from: unknown, to: unknown): boolean {
  return isWhole(from, 0, MAX_SHOWN_ROWS) && isWhole(to, from + 1, MAX_SHOWN_ROWS);
}

/** At least one row, and at least one cell in each row. All texts together have a limit too. */
function isBlockOfTexts(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) {
    return false;
  }
  let count = 0;
  let length = 0;
  // Not "every": it skips holes.
  for (const cells of value as unknown[]) {
    if (!Array.isArray(cells) || cells.length === 0) {
      return false;
    }
    count += cells.length;
    if (count > MAX_EDIT_CELLS) {
      return false;
    }
    for (const cell of cells as unknown[]) {
      if (!isText(cell, MAX_CELL_LENGTH)) {
        return false;
      }
      length += cell.length;
      if (length > MAX_TEXT_BYTES) {
        return false;
      }
    }
  }
  return true;
}

function isTableEdit(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  switch (value['kind']) {
    case 'setCells':
      return isRow(value['row']) && isColumn(value['column']) && isBlockOfTexts(value['values']);
    case 'insertRow':
      return isRow(value['at']);
    case 'deleteRows':
      return isRow(value['from']) && isWhole(value['count'], 1, MAX_SHOWN_ROWS);
    case 'moveRow':
      return isRow(value['from']) && isRow(value['to']);
    case 'insertColumn':
      return isColumn(value['at']) && isText(value['name'], MAX_CELL_LENGTH);
    case 'deleteColumns':
      return isColumn(value['from']) && isWhole(value['count'], 1, MAX_COLUMNS);
    default:
      return false;
  }
}

/** Checks a message of the WebView. The WebView is not trusted. */
export function isTableMessage(value: unknown): value is TableFromWebview {
  if (!isObject(value)) {
    return false;
  }
  switch (value['type']) {
    case 'ready':
    case 'retry':
    case 'cancel':
    case 'pickDelimiter':
      return true;
    case 'rows':
      return isCounter(value['version']) && isRange(value['from'], value['to']);
    case 'cell':
      return isCounter(value['version']) && isRow(value['row']) && isColumn(value['column']);
    case 'paste':
      return (
        isCounter(value['id']) &&
        isCounter(value['version']) &&
        isRow(value['row']) &&
        isColumn(value['column'])
      );
    case 'sheet':
      return isCounter(value['id']) && isWhole(value['sheet'], 0, MAX_SHOWN_ROWS);
    case 'search':
      return isCounter(value['id']) && isText(value['text'], MAX_SEARCH_LENGTH);
    case 'header':
      return isCounter(value['id']) && typeof value['on'] === 'boolean';
    case 'setWrite':
      return isCounter(value['id']) && typeof value['write'] === 'boolean';
    case 'edit':
      return isCounter(value['id']) && isCounter(value['version']) && isTableEdit(value['edit']);
    case 'copy':
      return (
        isCounter(value['version']) &&
        isRange(value['from'], value['to']) &&
        isColumn(value['column']) &&
        isWhole(value['columns'], 1, MAX_COLUMNS)
      );
    default:
      return false;
  }
}

/** All texts of the table view (translated by the extension, see WEBVIEW_STRINGS). */
export const TABLE_STRINGS = [
  'Loading table...',
  'Cancel',
  'Try Again',
  'Search',
  'Add',
  'Delete',
  'Copy',
  'Paste',
  'Insert Row Above',
  'Insert Row Below',
  'Insert Column Left',
  'Insert Column Right',
  'Move Row Up',
  'Move Row Down',
  'Delete Row',
  'Delete Rows',
  'Delete Column',
  'Delete Columns',
  'Rename',
  'Mode',
  'Read-only',
  'Write',
  'Change cells, rows and columns',
  'End the search to change more than one row.',
  'End the search to insert or move rows.',
  'The file changed. Your last input was not applied.',
  'Your last input was not applied.',
  'You selected too many cells, or a text is too long.',
  'Table',
  'Row {0}',
  'Column {0}',
  'Cell Actions',
  'Row Actions',
  'Column Actions',
  'Cell value',
  '{0}, row {1}: {2}',
  'Column name',
  'Changed',
  'Formula: {0}',
  'This table is empty.',
  'No rows match your search.',
  'Sheets',
  '1 hidden sheet',
  '{0} hidden sheets',
  'Pick Delimiter',
  'First Row Is Header',
  '1 row',
  '{0} rows',
  '{0} of 1 row',
  '{0} of {1} rows',
  '1 column',
  '{0} columns',
  '1 unsaved change',
  '{0} unsaved changes',
  'Unsaved changes',
] as const;

export type TableString = (typeof TABLE_STRINGS)[number];
