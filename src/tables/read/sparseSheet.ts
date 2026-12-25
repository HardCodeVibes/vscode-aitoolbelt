// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { Cell, SheetInfo, TableInfo, TableSource } from '../types';

/** All numbers start at 0. The end is part of the range. */
export interface MergedRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

/** The cells of a row, in the order of their columns. */
interface SparseRow {
  columns: number[];
  cells: Cell[];
}

/** Ranges of a real file do not overlap, so a row cannot be in more ranges than it has columns. */
const MAX_RANGES_IN_ROW = 16_384;

const EMPTY: Cell = { text: '', kind: 'empty' };

/** Keeps only the cells that have a value. A sheet can have its only value in XFD1048576. */
export class SparseSheet {
  private readonly rowMap = new Map<number, SparseRow>();
  private cells = 0;

  get cellCount(): number {
    return this.cells;
  }

  /** The size of the used area. */
  get size(): { rows: number; columns: number } {
    let rows = 0;
    let columns = 0;
    for (const [index, row] of this.rowMap) {
      rows = Math.max(rows, index + 1);
      columns = Math.max(columns, (row.columns.at(-1) ?? -1) + 1);
    }
    return { rows, columns };
  }

  set(rowIndex: number, column: number, cell: Cell): void {
    if (cell.kind === 'empty' && cell.formula === undefined) {
      return;
    }
    let row = this.rowMap.get(rowIndex);
    if (row === undefined) {
      row = { columns: [], cells: [] };
      this.rowMap.set(rowIndex, row);
    }
    // Files have their cells in order, so this is nearly always the end.
    let at = row.columns.length;
    while (at > 0 && (row.columns[at - 1] ?? 0) > column) {
      at--;
    }
    if (at > 0 && row.columns[at - 1] === column) {
      row.cells[at - 1] = cell;
      return;
    }
    if (at === row.columns.length) {
      row.columns.push(column);
      row.cells.push(cell);
    } else {
      row.columns.splice(at, 0, column);
      row.cells.splice(at, 0, cell);
    }
    this.cells++;
  }

  /** In a merged range, only the first cell has a value. Looks only at cells that are there. */
  clearMerged(ranges: readonly MergedRange[]): void {
    if (ranges.length === 0) {
      return;
    }
    const waiting = [...ranges].sort((a, b) => a.startRow - b.startRow);
    let next = 0;
    let active: MergedRange[] = [];
    let firstEnd = Infinity;
    for (const rowIndex of [...this.rowMap.keys()].sort((a, b) => a - b)) {
      const start = next;
      while ((waiting[next]?.startRow ?? Infinity) <= rowIndex) {
        next++;
      }
      if (next > start || firstEnd < rowIndex) {
        active = active
          .concat(waiting.slice(start, next))
          .filter((range) => range.endRow >= rowIndex)
          .sort((a, b) => a.startCol - b.startCol);
        if (active.length > MAX_RANGES_IN_ROW) {
          throw new Error('Too many merged ranges');
        }
        firstEnd = active.reduce((end, range) => Math.min(end, range.endRow), Infinity);
      }
      if (active.length > 0) {
        this.clearInRow(rowIndex, active);
      }
    }
  }

  private clearInRow(rowIndex: number, ranges: readonly MergedRange[]): void {
    const row = this.rowMap.get(rowIndex);
    if (row === undefined) {
      return;
    }
    let at = 0;
    const kept = row.columns.map((column) => {
      while ((ranges[at]?.endCol ?? Infinity) < column) {
        at++;
      }
      const range = ranges[at];
      const isCovered =
        range !== undefined &&
        range.startCol <= column &&
        !(range.startRow === rowIndex && range.startCol === column);
      return !isCovered;
    });
    if (kept.every(Boolean)) {
      return;
    }
    const columns = row.columns.filter((_, index) => kept[index]);
    this.cells -= row.columns.length - columns.length;
    if (columns.length === 0) {
      this.rowMap.delete(rowIndex);
      return;
    }
    this.rowMap.set(rowIndex, { columns, cells: row.cells.filter((_, index) => kept[index]) });
  }

  /** The cells up to the last one with a value. */
  row(index: number): Cell[] {
    const row = this.rowMap.get(index);
    if (row === undefined) {
      return [];
    }
    const cells = new Array<Cell>((row.columns.at(-1) ?? -1) + 1).fill(EMPTY);
    row.columns.forEach((column, at) => {
      cells[column] = row.cells[at] ?? EMPTY;
    });
    return cells;
  }

  /** `text` is in lower case. */
  search(text: string, firstRow: number): number[] {
    const found: number[] = [];
    for (const [index, row] of this.rowMap) {
      if (index >= firstRow && hasText(row.cells, text)) {
        found.push(index);
      }
    }
    return found.sort((a, b) => a - b);
  }
}

/** `text` is in lower case. */
export function hasText(cells: readonly Cell[], text: string): boolean {
  return cells.some((cell) => cell.text.toLowerCase().includes(text));
}

export interface NamedSheet {
  name: string;
  cells: SparseSheet;
}

/** The table of a workbook that is in the memory. */
export class WorkbookSource implements TableSource {
  readonly info: TableInfo;
  private sheets: readonly NamedSheet[];

  constructor(sheets: readonly NamedSheet[], hiddenSheets: number) {
    this.sheets = sheets;
    this.info = {
      sheets: sheets.map(({ name, cells }): SheetInfo => ({ name, ...cells.size })),
      hiddenSheets,
      fixedHeader: false,
    };
  }

  rows(sheet: number, rows: readonly number[]): Promise<Cell[][]> {
    const cells = this.sheets[sheet]?.cells;
    return Promise.resolve(rows.map((row) => cells?.row(row) ?? []));
  }

  search(sheet: number, text: string, hasHeader: boolean): Promise<number[]> {
    const cells = this.sheets[sheet]?.cells;
    return Promise.resolve(cells?.search(text.toLowerCase(), hasHeader ? 1 : 0) ?? []);
  }

  dispose(): void {
    this.sheets = [];
  }
}
