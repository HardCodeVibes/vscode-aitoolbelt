// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { type CsvTable, type Delimiter, parseCsv } from './parse';

export type TableEdit =
  /** A block. Rows below the last row are added; other cells of a new row are empty. */
  | { kind: 'setCells'; row: number; column: number; values: string[][] }
  | { kind: 'insertRow'; at: number }
  | { kind: 'deleteRows'; from: number; count: number }
  | { kind: 'moveRow'; from: number; to: number } // "to" is the new number of the row
  | { kind: 'insertColumn'; at: number; name: string } // the name goes into row 0
  | { kind: 'deleteColumns'; from: number; count: number };

export interface TextChange {
  start: number;
  end: number;
  text: string;
}

export type EditProblem = 'tooManyColumns' | 'lastRow' | 'lastColumn' | 'notInTable' | 'unexpected';

export type EditPlan =
  | { ok: true; changes: TextChange[]; newText: string } // sorted, without overlap; [] = no change
  | { ok: false; problem: EditProblem };

/** An empty row of a table with one column. Without quotes it can look like a missing row. */
const EMPTY_ROW = '""';

/** The value as a cell of the text, with quotes when it needs them. */
export function csvCell(value: string, delimiter: Delimiter, withQuotes = false): string {
  return withQuotes || value.includes(delimiter) || /["\r\n]/.test(value)
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

/** The value with the line ends of the file, as VS Code stores it. */
function withLineEnds(value: string, table: CsvTable): string {
  return value.replace(/\r\n|\r|\n/g, table.lineEnd);
}

/** The value that a cell gets. Only another kind of line end is no new value. */
function newValue(table: CsvTable, old: string, value: string): string {
  const written = withLineEnds(value, table);
  return withLineEnds(old, table) === written ? old : written;
}

function emptyCells(count: number): string[] {
  return Array.from({ length: count }, () => '');
}

function rowValues(table: CsvTable, row: number): string[] {
  return Array.from({ length: table.cellsInRow(row) }, (_, column) => table.value(row, column));
}

function rowText(table: CsvTable, cells: readonly string[]): string {
  return cells.length === 1 && cells[0] === ''
    ? EMPTY_ROW
    : cells.map((cell) => csvCell(cell, table.delimiter)).join(table.delimiter);
}

/** A whole number from 0 to the limit, with the limit. */
function isWithin(value: number, limit: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= limit;
}

/** From and count of a block of rows or columns. */
function isBlock(from: number, count: number, total: number): boolean {
  return isWithin(from, total - 1) && isWithin(count, total - from);
}

function findProblem(table: CsvTable, edit: TableEdit): EditProblem | undefined {
  const { rowCount, columnCount } = table;
  if (rowCount === 0 || table.unevenRow !== undefined || table.badQuoteRow !== undefined) {
    return 'notInTable';
  }
  switch (edit.kind) {
    case 'setCells': {
      if (!isWithin(edit.row, rowCount) || !isWithin(edit.column, columnCount - 1)) {
        return 'notInTable';
      }
      const room = columnCount - edit.column;
      return edit.values.some((cells) => cells.length > room) ? 'tooManyColumns' : undefined;
    }
    case 'insertRow':
      return isWithin(edit.at, rowCount) ? undefined : 'notInTable';
    case 'deleteRows':
      if (!isBlock(edit.from, edit.count, rowCount)) {
        return 'notInTable';
      }
      return edit.count === rowCount ? 'lastRow' : undefined;
    case 'moveRow':
      return isWithin(edit.from, rowCount - 1) && isWithin(edit.to, rowCount - 1)
        ? undefined
        : 'notInTable';
    case 'insertColumn':
      return isWithin(edit.at, columnCount) ? undefined : 'notInTable';
    case 'deleteColumns':
      if (!isBlock(edit.from, edit.count, columnCount)) {
        return 'notInTable';
      }
      return edit.count === columnCount ? 'lastColumn' : undefined;
  }
}

/** Collects changes from the start of the text to its end. */
class Changes {
  readonly items: TextChange[] = [];

  add(start: number, end: number, text: string): void {
    const last = this.items.at(-1);
    if (last?.end === start) {
      // One change: with two at the same place, their order would not be clear.
      last.end = end;
      last.text += text;
    } else {
      this.items.push({ start, end, text });
    }
  }
}

function lastRowEnd(table: CsvTable): number {
  return table.rowRange(table.rowCount - 1).end;
}

function hasFinalLineEnd(table: CsvTable): boolean {
  return lastRowEnd(table) < table.text.length;
}

/** An empty row that becomes the last one needs a line end or quotes to stay a row. */
function needsQuotesAsLastRow(table: CsvTable, row: number): boolean {
  const { start, end } = table.rowRange(row);
  return start === end && !hasFinalLineEnd(table);
}

function appendRows(table: CsvTable, rows: readonly string[], changes: Changes): void {
  const text = hasFinalLineEnd(table)
    ? rows.map((row) => row + table.lineEnd)
    : rows.map((row) => table.lineEnd + row);
  if (text.length > 0) {
    changes.add(table.text.length, table.text.length, text.join(''));
  }
}

function setCells(
  table: CsvTable,
  { row: firstRow, column: firstColumn, values }: Extract<TableEdit, { kind: 'setCells' }>,
  changes: Changes,
): void {
  const added: string[] = [];
  for (const [i, cells] of values.entries()) {
    const row = firstRow + i;
    if (row >= table.rowCount) {
      const all = emptyCells(table.columnCount);
      for (const [j, cell] of cells.entries()) {
        all[firstColumn + j] = withLineEnds(cell, table);
      }
      added.push(rowText(table, all));
      continue;
    }
    for (const [j, cell] of cells.entries()) {
      const column = firstColumn + j;
      const old = table.value(row, column);
      const value = newValue(table, old, cell);
      if (value !== old) {
        const { start, end } = table.range(row, column);
        const withQuotes = table.isQuoted(row, column) || (value === '' && table.columnCount === 1);
        changes.add(start, end, csvCell(value, table.delimiter, withQuotes));
      }
    }
  }
  appendRows(table, added, changes);
}

function insertRow(table: CsvTable, at: number, changes: Changes): void {
  const text = rowText(table, emptyCells(table.columnCount));
  if (at === table.rowCount) {
    appendRows(table, [text], changes);
    return;
  }
  const { start } = table.rowRange(at);
  changes.add(start, start, text + table.lineEnd);
}

function deleteRows(table: CsvTable, from: number, count: number, changes: Changes): void {
  if (count === 0) {
    return;
  }
  const next = from + count;
  if (next < table.rowCount) {
    changes.add(table.rowRange(from).start, table.rowRange(next).start, '');
    return;
  }
  // The line end of the last row stays, or stays missing. The row above becomes the last one.
  const { end } = table.rowRange(from - 1);
  changes.add(end, lastRowEnd(table), needsQuotesAsLastRow(table, from - 1) ? EMPTY_ROW : '');
}

/** Takes the row out with one line end and puts both in at the new place. */
function moveRow(table: CsvTable, from: number, to: number, changes: Changes): void {
  if (from === to) {
    return;
  }
  const moved = table.rowRange(from);
  const last = table.rowCount - 1;
  const text =
    to === last && needsQuotesAsLastRow(table, from)
      ? EMPTY_ROW
      : table.text.slice(moved.start, moved.end);
  if (from < to) {
    const next = table.rowRange(from + 1).start;
    const target = table.rowRange(to).end;
    changes.add(moved.start, next, '');
    changes.add(target, target, table.text.slice(moved.end, next) + text);
    return;
  }
  const above = table.rowRange(from - 1);
  const target = table.rowRange(to).start;
  changes.add(target, target, text + table.text.slice(above.end, moved.start));
  const needsQuotes = from === last && needsQuotesAsLastRow(table, from - 1);
  changes.add(above.end, moved.end, needsQuotes ? EMPTY_ROW : '');
}

function insertColumn(table: CsvTable, at: number, name: string, changes: Changes): void {
  for (let row = 0; row < table.rowCount; row++) {
    const text = row === 0 ? csvCell(withLineEnds(name, table), table.delimiter) : '';
    if (at === table.columnCount) {
      const { end } = table.rowRange(row);
      changes.add(end, end, table.delimiter + text);
    } else {
      const { start } = table.range(row, at);
      changes.add(start, start, text + table.delimiter);
    }
  }
}

function deleteColumns(table: CsvTable, from: number, count: number, changes: Changes): void {
  if (count === 0) {
    return;
  }
  const next = from + count;
  const isAtEnd = next === table.columnCount;
  const isOneLeft = table.columnCount - count === 1;
  for (let row = 0; row < table.rowCount; row++) {
    // One delimiter goes too: the one behind the block, or the one before it at the row end.
    const start = isAtEnd ? table.range(row, from - 1).end : table.range(row, from).start;
    const end = isAtEnd ? table.rowRange(row).end : table.range(row, next).start;
    const left = table.range(row, isAtEnd ? 0 : next);
    changes.add(start, end, isOneLeft && left.start === left.end ? EMPTY_ROW : '');
  }
}

function findChanges(table: CsvTable, edit: TableEdit): TextChange[] {
  const changes = new Changes();
  switch (edit.kind) {
    case 'setCells':
      setCells(table, edit, changes);
      break;
    case 'insertRow':
      insertRow(table, edit.at, changes);
      break;
    case 'deleteRows':
      deleteRows(table, edit.from, edit.count, changes);
      break;
    case 'moveRow':
      moveRow(table, edit.from, edit.to, changes);
      break;
    case 'insertColumn':
      insertColumn(table, edit.at, edit.name, changes);
      break;
    case 'deleteColumns':
      deleteColumns(table, edit.from, edit.count, changes);
  }
  return changes.items;
}

function applyChanges(text: string, changes: readonly TextChange[]): string {
  const parts: string[] = [];
  let at = 0;
  for (const change of changes) {
    parts.push(text.slice(at, change.start), change.text);
    at = change.end;
  }
  parts.push(text.slice(at));
  return parts.join('');
}

/** One change from the start of the first change to the end of the last one. */
export function joinChanges(
  text: string,
  newText: string,
  changes: readonly TextChange[],
): TextChange[] {
  const first = changes.at(0);
  const last = changes.at(-1);
  if (first === undefined || last === undefined) {
    return [];
  }
  const rest = text.length - last.end;
  return [
    { start: first.start, end: last.end, text: newText.slice(first.start, newText.length - rest) },
  ];
}

/** The number of an old row that must stay as it is, or the values of a row. */
type ExpectedRow = number | (() => string[]);

/**
 * The edit as a plain edit of a list of rows. It knows nothing about places in the text.
 * `newValue` and `withLineEnds` are shared with the changes, so the check cannot find a mistake in them.
 */
function expectedRows(table: CsvTable, edit: TableEdit): ExpectedRow[] {
  const rows: ExpectedRow[] = Array.from({ length: table.rowCount }, (_, row) => row);
  const empty = () => emptyCells(table.columnCount);
  switch (edit.kind) {
    case 'setCells':
      for (const [i, values] of edit.values.entries()) {
        const row = edit.row + i;
        const cells = row < table.rowCount ? rowValues(table, row) : empty();
        for (const [j, value] of values.entries()) {
          const column = edit.column + j;
          cells[column] = newValue(table, cells[column] ?? '', value);
        }
        rows[row] = () => cells;
      }
      return rows;
    case 'insertRow':
      rows.splice(edit.at, 0, empty);
      return rows;
    case 'deleteRows':
      rows.splice(edit.from, edit.count);
      return rows;
    case 'moveRow':
      rows.splice(edit.to, 0, ...rows.splice(edit.from, 1));
      return rows;
    case 'insertColumn': {
      const name = withLineEnds(edit.name, table);
      return rows.map(
        (_, row) => () => rowValues(table, row).toSpliced(edit.at, 0, row === 0 ? name : ''),
      );
    }
    case 'deleteColumns':
      return rows.map((_, row) => () => rowValues(table, row).toSpliced(edit.from, edit.count));
  }
}

function hasRows(table: CsvTable, old: CsvTable, expected: readonly ExpectedRow[]): boolean {
  if (
    table.rowCount !== expected.length ||
    table.unevenRow !== undefined ||
    table.badQuoteRow !== undefined
  ) {
    return false;
  }
  const textOf = (from: CsvTable, row: number) => {
    const { start, end } = from.rowRange(row);
    return from.text.slice(start, end);
  };
  return expected.every((wanted, row) => {
    // The same text has the same cells. Most rows end here, and this is much faster.
    if (typeof wanted === 'number' && textOf(old, wanted) === textOf(table, row)) {
      return true;
    }
    const cells = typeof wanted === 'number' ? rowValues(old, wanted) : wanted();
    return (
      cells.length === table.cellsInRow(row) &&
      cells.every((cell, column) => cell === table.value(row, column))
    );
  });
}

/** The smallest changes of the text for an edit. Only for tables with even rows and good quotes. */
export function planEdit(table: CsvTable, edit: TableEdit): EditPlan {
  const problem = findProblem(table, edit);
  if (problem !== undefined) {
    return { ok: false, problem };
  }
  const changes = findChanges(table, edit);
  if (changes.length === 0) {
    return { ok: true, changes, newText: table.text };
  }
  const newText = applyChanges(table.text, changes);
  return hasRows(parseCsv(newText, table.delimiter), table, expectedRows(table, edit))
    ? { ok: true, changes, newText }
    : { ok: false, problem: 'unexpected' };
}
