// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: shows an own edit before the extension has done it. So the keys of the user never wait, and
// all places and numbers in the view are the ones after the open edits.

import { textKind } from '../../tables/cellText';
import type { TableEdit } from '../../tables/csv/edit';
import {
  MAX_SHOWN_TEXT,
  type ReadyTableView,
  type ShownCell,
  type ShownRow,
} from '../../tables/protocol';

/** A row that was sent by the extension. */
export interface LoadedRow {
  row: ShownRow;
  /** False: from before a change of the file. Another row can be here now. */
  isCurrent: boolean;
  /** False: the number is right, but the texts can be old. */
  hasText: boolean;
  /** False: ask for this row again. */
  isLoaded: boolean;
}

/** By place. */
export type LoadedRows = ReadonlyMap<number, LoadedRow>;

export function firstDataRow(view: ReadyTableView): number {
  return view.header === undefined ? 0 : 1;
}

function emptyCell(): ShownCell {
  return { text: '', kind: 'empty' };
}

function withText(cell: ShownCell | undefined, text: string): ShownCell {
  const isCut = text.length > MAX_SHOWN_TEXT;
  return {
    text: isCut ? text.slice(0, MAX_SHOWN_TEXT) : text,
    kind: textKind(text),
    ...(isCut ? { isCut } : {}),
    ...(cell?.isChanged === true || text !== (cell?.text ?? '') ? { isChanged: true } : {}),
  };
}

function editedCells(
  cells: readonly ShownCell[],
  row: number,
  edit: Extract<TableEdit, { kind: 'setCells' }>,
): ShownCell[] {
  const values = edit.values[row - edit.row];
  const result = [...cells];
  if (values) {
    while (result.length < edit.column) {
      result.push(emptyCell());
    }
    for (const [index, value] of values.entries()) {
      result[edit.column + index] = withText(result[edit.column + index], value);
    }
  }
  return result;
}

/** The cells after a column came or went. A short row stays short. */
function changedColumns<T>(items: readonly T[], edit: TableEdit, added: T): T[] {
  if (edit.kind === 'insertColumn') {
    return edit.at <= items.length ? items.toSpliced(edit.at, 0, added) : [...items];
  }
  return edit.kind === 'deleteColumns' ? items.toSpliced(edit.from, edit.count) : [...items];
}

export function editView(view: ReadyTableView, edit: TableEdit): ReadyTableView {
  const { header, widthHints, columns } = view;
  const addRows = (count: number): ReadyTableView => ({
    ...view,
    shownRows: Math.max(0, view.shownRows + count),
    totalRows: Math.max(0, view.totalRows + count),
  });
  switch (edit.kind) {
    case 'setCells':
      return header && edit.row === 0 ? { ...view, header: editedCells(header, 0, edit) } : view;
    case 'insertRow':
      return addRows(1);
    case 'deleteRows':
      return addRows(-edit.count);
    case 'moveRow':
      return view;
    case 'insertColumn':
    case 'deleteColumns': {
      const name = edit.kind === 'insertColumn' ? edit.name : '';
      return {
        ...view,
        columns: columns + (edit.kind === 'insertColumn' ? 1 : -edit.count),
        header: header && changedColumns(header, edit, withText(undefined, name)),
        widthHints: changedColumns(widthHints, edit, name.length),
      };
    }
  }
}

/** The new number of a row. Undefined: the row is gone. */
function newRowNumber(row: number, edit: TableEdit): number | undefined {
  switch (edit.kind) {
    case 'insertRow':
      return row >= edit.at ? row + 1 : row;
    case 'deleteRows':
      if (row < edit.from) {
        return row;
      }
      return row < edit.from + edit.count ? undefined : row - edit.count;
    case 'moveRow': {
      const { from, to } = edit;
      if (row === from) {
        return to;
      }
      if (row > from && row <= to) {
        return row - 1;
      }
      return row < from && row >= to ? row + 1 : row;
    }
    case 'setCells':
    case 'insertColumn':
    case 'deleteColumns':
      return row;
  }
}

/** `view` is the one before the edit. */
export function editRows(rows: LoadedRows, view: ReadyTableView, edit: TableEdit): LoadedRows {
  if (edit.kind === 'setCells') {
    const last = edit.row + edit.values.length;
    return new Map(
      [...rows].map(([place, item]) => {
        const { row, cells } = item.row;
        const isEdited = row >= edit.row && row < last;
        const next = { row, cells: isEdited ? editedCells(cells, row, edit) : cells };
        return [place, isEdited ? { ...item, row: next } : item];
      }),
    );
  }
  if (edit.kind === 'insertColumn' || edit.kind === 'deleteColumns') {
    return new Map(
      [...rows].map(([place, item]) => {
        const cells = changedColumns(item.row.cells, edit, emptyCell());
        return [place, { ...item, row: { row: item.row.row, cells } }];
      }),
    );
  }
  const isSearch = view.search !== '';
  const removed = isSearch && edit.kind === 'deleteRows' ? placeOfRow(rows, edit.from) : undefined;
  const result = new Map<number, LoadedRow>();
  for (const [place, item] of rows) {
    const row = newRowNumber(item.row.row, edit);
    if (row !== undefined) {
      const searchPlace = removed !== undefined && place > removed ? place - 1 : place;
      result.set(isSearch ? searchPlace : row - firstDataRow(view), {
        ...item,
        row: { ...item.row, row },
      });
    }
  }
  if (edit.kind === 'insertRow' && !isSearch) {
    const row = { row: edit.at, cells: [] };
    const isKnown = { isCurrent: true, hasText: true, isLoaded: true };
    result.set(edit.at - firstDataRow(view), { row, ...isKnown });
  }
  return result;
}

export function placeOfRow(rows: LoadedRows, row: number): number | undefined {
  return [...rows].find(([, item]) => item.row.row === row)?.[0];
}

/** After an edit in a search, the row does not match any more: the rows below it move up. */
export function withoutPlace(rows: LoadedRows, removed: number): LoadedRows {
  return new Map(
    [...rows]
      .filter(([place]) => place !== removed)
      .map(([place, item]) => [place > removed ? place - 1 : place, item]),
  );
}
