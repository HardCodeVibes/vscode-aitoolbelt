// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the commands of the menus.

import type { TableEdit } from '../../tables/csv/edit';
import type { ReadyTableView, TableString } from '../../tables/protocol';
import { firstDataRow } from './localEdit';
import { blockOf, selectCell, type Selection } from './selection';
import { NO_ROWS_IN_SEARCH, ONE_ROW_IN_SEARCH, type TableState } from './tableState';

export type Command =
  | 'copy'
  | 'paste'
  | 'insertRowAbove'
  | 'insertRowBelow'
  | 'insertColumnLeft'
  | 'insertColumnRight'
  | 'moveRowUp'
  | 'moveRowDown'
  | 'deleteRows'
  | 'deleteColumns'
  | 'rename';

export type ColumnCommand = 'insertColumnLeft' | 'insertColumnRight' | 'deleteColumns';
export type RowCommand =
  'insertRowAbove' | 'insertRowBelow' | 'moveRowUp' | 'moveRowDown' | 'deleteRows';

/** An edit that moves rows or columns, and the selection after it. */
export interface Move {
  edit: TableEdit;
  selection: Selection;
}

/** Why a command is disabled. '' has no text: the user can see the reason. */
export function findProblem(state: TableState, command: Command): TableString | '' | undefined {
  const { view, selection } = state;
  if (view.kind !== 'ready') {
    return '';
  }
  const { from, to, columns } = blockOf(selection);
  const isSearch = view.search !== '';
  const isOneRow = to - from === 1;
  switch (command) {
    case 'copy':
      return view.shownRows === 0 || view.columns === 0 ? '' : undefined;
    case 'paste':
      if (isSearch && !isOneRow) {
        return ONE_ROW_IN_SEARCH;
      }
      return view.columns === 0 ? '' : undefined;
    case 'insertRowAbove':
    case 'insertRowBelow':
      return isSearch ? NO_ROWS_IN_SEARCH : undefined;
    case 'moveRowUp':
      return isSearch ? NO_ROWS_IN_SEARCH : isOneRow && from > 0 ? undefined : '';
    case 'moveRowDown':
      return isSearch ? NO_ROWS_IN_SEARCH : isOneRow && to < view.shownRows ? undefined : '';
    case 'deleteRows': {
      // One row must stay in the file.
      const isAll = view.header === undefined && to - from >= view.totalRows;
      if (isSearch && !isOneRow) {
        return ONE_ROW_IN_SEARCH;
      }
      return view.shownRows === 0 || isAll ? '' : undefined;
    }
    case 'deleteColumns':
      return columns >= view.columns ? '' : undefined;
    case 'insertColumnLeft':
    case 'insertColumnRight':
    case 'rename':
      return undefined;
  }
}

export function columnMove(
  view: ReadyTableView,
  selection: Selection,
  command: ColumnCommand,
): Move {
  const { from: place, column, columns } = blockOf(selection);
  if (command === 'deleteColumns') {
    return {
      edit: { kind: 'deleteColumns', from: column, count: columns },
      selection: selectCell(place, column),
    };
  }
  const at = command === 'insertColumnLeft' ? column : column + columns;
  // Without a header, row 0 is data.
  const name = view.header === undefined ? '' : 'column';
  return { edit: { kind: 'insertColumn', at, name }, selection: selectCell(place, at) };
}

/** `row` is the number of the first selected row in the file. */
export function rowMove(
  view: ReadyTableView,
  selection: Selection,
  row: number,
  command: RowCommand,
): Move {
  const { from, to } = blockOf(selection);
  const { column } = selection.active;
  if (command === 'moveRowUp' || command === 'moveRowDown') {
    const by = command === 'moveRowUp' ? -1 : 1;
    return {
      edit: { kind: 'moveRow', from: row, to: row + by },
      selection: selectCell(from + by, column),
    };
  }
  if (command === 'deleteRows') {
    return {
      edit: { kind: 'deleteRows', from: row, count: to - from },
      selection: selectCell(from, column),
    };
  }
  // A table without rows has no row to be below of.
  const place = Math.min(command === 'insertRowAbove' ? from : to, view.shownRows);
  return {
    edit: { kind: 'insertRow', at: place + firstDataRow(view) },
    selection: selectCell(place, column),
  };
}
