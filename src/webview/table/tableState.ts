// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the state that React draws, and the notes for the user.

import type { ReadyTableView, TableString, TableViewState } from '../../tables/protocol';
import { firstDataRow, type LoadedRows } from './localEdit';
import { selectCell, type Selection, type Size } from './selection';
import type { Step } from './steps';

export const FILE_CHANGED = 'The file changed. Your last input was not applied.';
export const NOT_APPLIED = 'Your last input was not applied.';
export const TOO_MANY_CELLS = 'You selected too many cells, or a text is too long.';
export const ONE_ROW_IN_SEARCH = 'End the search to change more than one row.';
export const NO_ROWS_IN_SEARCH = 'End the search to insert or move rows.';

export interface EditorState {
  /** New for each opened editor. */
  id: number;
  row: number;
  /** Undefined: the name of the column. */
  place: number | undefined;
  column: number;
  text: string;
  /** The user typed into the empty field: the field has the text already. */
  isTyped: boolean;
  /** The whole text is not here yet: the field shows what is known and is read-only. */
  isWaiting: boolean;
  /** Undefined: not known, because the text in the list is cut or old. */
  original: string | undefined;
}

export interface TableState {
  /** With the open edits, as `rows`. The numbers of rows and columns are the ones after them. */
  view: TableViewState;
  rows: LoadedRows;
  selection: Selection;
  editor: EditorState | undefined;
  steps: readonly Step[];
  note: TableString | undefined;
  /**
   * An input got lost, or the active cell is another one now, and not by the user. The rest of the
   * typing must not go into this cell: changes wait for a click, an arrow key, Escape or F2.
   */
  isPaused: boolean;
  /** The text in the search field. It can be newer than the search of the view. */
  search: string;
  /** Columns that the user dragged. */
  widths: ReadonlyMap<number, number>;
  /** New when the active cell must be in view. */
  reveal: number;
}

export const START: TableState = {
  view: { kind: 'loading' },
  rows: new Map(),
  selection: selectCell(0, 0),
  editor: undefined,
  steps: [],
  note: undefined,
  isPaused: false,
  search: '',
  widths: new Map(),
  reveal: 0,
};

/** The number of the row in the file. During a search only known when the row is there. */
export function rowNumberAt(
  view: ReadyTableView,
  rows: LoadedRows,
  place: number,
): number | undefined {
  return view.search === '' ? place + firstDataRow(view) : rows.get(place)?.row.row;
}

export function sizeOf(view: ReadyTableView): Size {
  return { rows: view.shownRows, columns: view.columns };
}
