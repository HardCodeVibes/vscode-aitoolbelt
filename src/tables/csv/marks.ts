// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';

import { type TableEdit } from './edit';
import { type CsvTable, type Delimiter, parseCsv } from './parse';

/** Texts with marks that are kept. Older ones are forgotten. */
const MAX_TEXTS = 1000;
/** Marks of all texts together. One new column in a large file already makes many of them. */
const MAX_STORED_MARKS = 2_000_000;

export interface Marks {
  count: number;
  cells: ReadonlySet<string>; // 'row,column'
}

/** The new place of a cell, or undefined when the edit deletes it. */
type Move = (row: number, column: number) => [number, number] | undefined;

/** The new number of a row or column behind a deleted block, or undefined inside of it. */
function afterDelete(index: number, from: number, count: number): number | undefined {
  if (index < from) {
    return index;
  }
  return index < from + count ? undefined : index - count;
}

function afterMove(row: number, from: number, to: number): number {
  if (row === from) {
    return to;
  }
  if (from < row && row <= to) {
    return row - 1;
  }
  return to <= row && row < from ? row + 1 : row;
}

function moveOf(edit: TableEdit): Move {
  return (row, column) => {
    switch (edit.kind) {
      case 'setCells':
        return [row, column];
      case 'insertRow':
        return [row < edit.at ? row : row + 1, column];
      case 'deleteRows': {
        const next = afterDelete(row, edit.from, edit.count);
        return next === undefined ? undefined : [next, column];
      }
      case 'moveRow':
        return [afterMove(row, edit.from, edit.to), column];
      case 'insertColumn':
        return [row, column < edit.at ? column : column + 1];
      case 'deleteColumns': {
        const next = afterDelete(column, edit.from, edit.count);
        return next === undefined ? undefined : [row, next];
      }
    }
  };
}

/** The cells of a block that get another value, and all cells of added rows. */
function setCellsMarks(
  before: CsvTable,
  after: CsvTable,
  { row: firstRow, column: firstColumn, values }: Extract<TableEdit, { kind: 'setCells' }>,
): string[] {
  return values.flatMap((cells, i) => {
    const row = firstRow + i;
    if (row >= before.rowCount) {
      return Array.from({ length: before.columnCount }, (_, column) => `${row},${column}`);
    }
    return cells.flatMap((_, j) => {
      const column = firstColumn + j;
      return before.value(row, column) === after.value(row, column) ? [] : [`${row},${column}`];
    });
  });
}

/** The cells that the edit gives a new value, at their places after the edit. */
function newMarks(
  before: string,
  after: string,
  edit: TableEdit,
  columnCount: number,
  delimiter: Delimiter,
): string[] {
  switch (edit.kind) {
    case 'setCells':
      return setCellsMarks(parseCsv(before, delimiter), parseCsv(after, delimiter), edit);
    case 'insertRow':
      return Array.from({ length: columnCount }, (_, column) => `${edit.at},${column}`);
    case 'insertColumn': {
      const { rowCount } = parseCsv(before, delimiter);
      return Array.from({ length: rowCount }, (_, row) => `${row},${edit.at}`);
    }
    case 'deleteRows':
    case 'moveRow':
    case 'deleteColumns':
      return [];
  }
}

/** A copy of the marks at their new places. A mark that stays keeps its string, to save memory. */
function movedMarks(cells: ReadonlySet<string>, edit: TableEdit): Set<string> {
  // No cell moves. This is the common edit, so it should be fast.
  if (edit.kind === 'setCells') {
    return new Set(cells);
  }
  const move = moveOf(edit);
  const moved = new Set<string>();
  for (const cell of cells) {
    const [row = 0, column = 0] = cell.split(',').map(Number); // each mark is 'row,column'
    const place = move(row, column);
    if (place !== undefined) {
      const [newRow, newColumn] = place;
      moved.add(newRow === row && newColumn === column ? cell : `${newRow},${newColumn}`);
    }
  }
  return moved;
}

/** A short key, so that the texts do not stay in memory. */
function keyOf(text: string): string {
  return createHash('sha256').update(text).digest('base64');
}

const NO_MARKS: Marks = { count: 0, cells: new Set() };

/** The marks and the count of each text that the editor made, so undo and redo show them. */
export class ChangeMarks {
  private savedKey: string;
  private readonly texts = new Map<string, Marks & { delimiter: Delimiter }>();
  private readonly maxStoredMarks: number;
  private storedMarks = 0;

  constructor(savedText: string, { maxStoredMarks = MAX_STORED_MARKS } = {}) {
    this.savedKey = keyOf(savedText);
    this.maxStoredMarks = maxStoredMarks;
  }

  /**
   * Undefined: the text comes from somewhere else, or its marks are the cells of another delimiter
   * than `delimiter`.
   */
  at(text: string, delimiter?: Delimiter): Marks | undefined {
    const key = keyOf(text);
    // Before the map: the saved text has no changes, also when an edit gave it again.
    if (key === this.savedKey) {
      return NO_MARKS;
    }
    const found = this.texts.get(key);
    if (found === undefined || (delimiter ?? found.delimiter) !== found.delimiter) {
      return undefined;
    }
    return { count: found.count, cells: found.cells };
  }

  /** "columnCount" and "delimiter" are those of the table before the edit. */
  record(
    before: string,
    after: string,
    edit: TableEdit,
    columnCount: number,
    delimiter: Delimiter,
  ): void {
    const old = this.at(before, delimiter);
    if (old === undefined || before === after) {
      return;
    }
    const cells = movedMarks(old.cells, edit);
    for (const cell of newMarks(before, after, edit, columnCount, delimiter)) {
      cells.add(cell);
    }
    this.store(keyOf(after), { count: old.count + 1, cells, delimiter });
  }

  /** Forgets all other texts. */
  saved(text: string): void {
    this.savedKey = keyOf(text);
    this.texts.clear();
    this.storedMarks = 0;
  }

  /** Adds the newest text and removes the oldest ones above the limits. */
  private store(key: string, marks: Marks & { delimiter: Delimiter }): void {
    // Removed first, so that the text counts as the newest one.
    this.remove(key);
    this.texts.set(key, marks);
    this.storedMarks += marks.cells.size;
    for (const oldest of this.texts.keys()) {
      const isAbove = this.texts.size > MAX_TEXTS || this.storedMarks > this.maxStoredMarks;
      // The newest text always stays.
      if (!isAbove || oldest === key) {
        return;
      }
      this.remove(oldest);
    }
  }

  private remove(key: string): void {
    this.storedMarks -= this.texts.get(key)?.cells.size ?? 0;
    this.texts.delete(key);
  }
}
