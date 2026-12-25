// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the state of a table tab (sheet, search, header) and the rows that the view shows.

import { toClipboard } from './csv/clipboard';
import type { TableEdit } from './csv/edit';
import type { Marks } from './csv/marks';
import { MAX_COPY_CELLS } from './limits';
import {
  MAX_ROWS_PER_ANSWER,
  MAX_SHOWN_TEXT,
  type ReadyTableView,
  type ShownCell,
  type ShownRow,
} from './protocol';
import type { Cell, SheetInfo, TableSource } from './types';

/** Cells that are read at once. The rows of a very wide table come in smaller parts. */
const MAX_CELLS_AT_ONCE = 500_000;
/** Cells in one answer to the view. */
const MAX_CELLS_PER_ANSWER = 50_000;
const WIDTH_ROWS = 100;
const MAX_WIDTH_HINT = 40;

/** The part of the view that comes from the table itself. */
export type TableContent = Pick<
  ReadyTableView,
  | 'version'
  | 'sheets'
  | 'sheet'
  | 'hiddenSheets'
  | 'header'
  | 'canToggleHeader'
  | 'columns'
  | 'shownRows'
  | 'totalRows'
  | 'search'
  | 'widthHints'
>;

/** A copy has more than MAX_COPY_CELLS cells. */
export class TooManyCellsError extends Error {
  constructor() {
    super('Too many cells to copy');
    this.name = 'TooManyCellsError';
  }
}

interface Choice {
  source: TableSource;
  sheet: number;
  search: string;
  hasHeader: boolean;
}

interface Shown extends Choice {
  version: number;
  /** Row numbers of the search. Undefined: all rows. */
  found: readonly number[] | undefined;
}

function sheetInfo({ source, sheet }: Choice): SheetInfo {
  return source.info.sheets[sheet] ?? { name: '', rows: 0, columns: 0 };
}

/** The number of the first row that is not the header. */
function firstRow({ source, hasHeader }: Choice): number {
  return hasHeader || source.info.fixedHeader ? 1 : 0;
}

function totalRows(choice: Choice): number {
  return Math.max(0, sheetInfo(choice).rows - firstRow(choice));
}

function shownRows(shown: Shown): number {
  return shown.found?.length ?? totalRows(shown);
}

/** The row numbers of some places, without `to`. */
function rowsAt(shown: Shown, from: number, to: number): number[] {
  if (shown.found !== undefined) {
    return shown.found.slice(from, to);
  }
  const length = Math.max(0, Math.min(to, totalRows(shown)) - from);
  return Array.from({ length }, (_, index) => firstRow(shown) + from + index);
}

/** The rows that have at most this number of cells, but at least one row. */
function rowsWithin(maxCells: number, choice: Choice): number {
  return Math.max(1, Math.floor(maxCells / Math.max(1, sheetInfo(choice).columns)));
}

/** The start of a long text, without half of a character at its end. */
function cutText(text: string): string {
  return text.slice(0, MAX_SHOWN_TEXT).replace(/\p{Cs}$/u, '');
}

function shownCells(cells: readonly Cell[], row: number, marks: Marks | undefined): ShownCell[] {
  return cells.map((cell, column) => ({
    ...cell,
    ...(cell.text.length > MAX_SHOWN_TEXT ? { text: cutText(cell.text), isCut: true } : {}),
    ...(marks?.cells.has(`${row},${column}`) === true ? { isChanged: true } : {}),
  }));
}

/** The sheet with the same name, else the one at the same place, else the first one. */
function sameSheet(old: Choice, next: TableSource): number {
  const { sheets } = next.info;
  const { name } = sheetInfo(old);
  if (sheets[old.sheet]?.name === name) {
    return old.sheet;
  }
  const byName = sheets.findIndex((sheet) => sheet.name === name);
  if (byName !== -1) {
    return byName;
  }
  return old.sheet < sheets.length ? old.sheet : 0;
}

/**
 * What one tab shows. A change is visible, with a new version, when its search is done; until then
 * all calls use the old state. The promise of a change ends when this change, or a newer one, is
 * visible. A read uses the state at its start, so take `version` right before the call.
 */
export class TableTab {
  private shown: Shown;
  /** The newest choice. It is `shown` when nothing is running. */
  private wanted: Choice;
  private newest: Promise<void> = Promise.resolve();
  private running = new AbortController();

  constructor(source: TableSource, { hasHeader }: { hasHeader: boolean }) {
    this.shown = { source, sheet: 0, search: '', hasHeader, version: 1, found: undefined };
    this.wanted = this.shown;
  }

  /**
   * The version of `source`, which can still be the old one while `setSource` waits. So the same
   * version is not enough for an edit: `source` must also be the source of the current document text.
   */
  get version(): number {
    return this.shown.version;
  }

  /** The source of the shown version. */
  get source(): TableSource {
    return this.shown.source;
  }

  get sheet(): number {
    return this.shown.sheet;
  }

  get search(): string {
    return this.shown.search;
  }

  /**
   * Keeps sheet, search and header when possible. Until the promise ends, `source` and `version` are
   * the old ones: allow an edit only when `source` is the source of the current document text.
   * The caller disposes the source that is not in use after this: the old one, or the new one when
   * the promise rejects, because then the old one stays.
   */
  setSource(source: TableSource): Promise<void> {
    return this.change({ source, sheet: sameSheet(this.wanted, source) });
  }

  /** Keeps the search. A sheet that is not there changes nothing. */
  setSheet(sheet: number): Promise<void> {
    const isSame = sheet === this.wanted.sheet;
    const isMissing = this.wanted.source.info.sheets[sheet] === undefined;
    return isSame || isMissing ? this.settled() : this.change({ sheet });
  }

  /** '' ends the search. */
  setSearch(search: string): Promise<void> {
    return search === this.wanted.search ? this.settled() : this.change({ search });
  }

  /** Changes nothing when the format always has a header. */
  setHeader(hasHeader: boolean): Promise<void> {
    const isSame = hasHeader === this.wanted.hasHeader || this.wanted.source.info.fixedHeader;
    return isSame ? this.settled() : this.change({ hasHeader });
  }

  async content(marks?: Marks): Promise<TableContent> {
    const { shown } = this;
    const { source, sheet, search, version } = shown;
    const { rows, columns } = sheetInfo(shown);
    const length = Math.min(rows, WIDTH_ROWS, rowsWithin(MAX_CELLS_AT_ONCE, shown));
    const first = await source.rows(
      sheet,
      Array.from({ length }, (_, row) => row),
    );
    const widthHints = new Array<number>(columns).fill(0);
    for (const cells of first) {
      for (const [column, { text }] of cells.entries()) {
        const longest = Math.max(widthHints[column] ?? 0, text.length);
        widthHints[column] = Math.min(longest, MAX_WIDTH_HINT);
      }
    }
    const [names] = first;
    return {
      version,
      sheets: source.info.sheets.map(({ name }) => name),
      sheet,
      hiddenSheets: source.info.hiddenSheets,
      header: firstRow(shown) === 1 && names ? shownCells(names, 0, marks) : undefined,
      canToggleHeader: !source.info.fixedHeader && rows > 0,
      columns,
      shownRows: shownRows(shown),
      totalRows: totalRows(shown),
      search,
      widthHints,
    };
  }

  /**
   * The rows at these places, without `to`. At most 500 rows and 50,000 cells, but at least one row
   * when there is one.
   */
  async rows(from: number, to: number, marks?: Marks): Promise<ShownRow[]> {
    const { shown } = this;
    const count = Math.min(MAX_ROWS_PER_ANSWER, rowsWithin(MAX_CELLS_PER_ANSWER, shown));
    const numbers = rowsAt(shown, from, Math.min(to, from + count));
    const rows = await shown.source.rows(shown.sheet, numbers);
    return numbers.map((row, index) => ({
      row,
      cells: shownCells(rows[index] ?? [], row, marks),
    }));
  }

  /** The whole text of a cell. `row` is the number of the row, not its place. */
  async cellText(row: number, column: number): Promise<string> {
    const { source, sheet } = this.shown;
    const [cells] = await source.rows(sheet, [row]);
    return cells?.[column]?.text ?? '';
  }

  /**
   * A block for the clipboard. `from` and `to` are places, without `to`. Rejects with
   * TooManyCellsError before it reads anything.
   */
  async copyText(from: number, to: number, column: number, columns: number): Promise<string> {
    const { shown } = this;
    const width = Math.max(0, Math.min(columns, sheetInfo(shown).columns - column));
    const end = Math.min(to, shownRows(shown));
    if (Math.max(0, end - from) * width > MAX_COPY_CELLS) {
      throw new TooManyCellsError();
    }
    const part = rowsWithin(MAX_CELLS_AT_ONCE, shown);
    const block: string[][] = [];
    for (let place = from; place < end; place += part) {
      const numbers = rowsAt(shown, place, Math.min(end, place + part));
      for (const cells of await shown.source.rows(shown.sheet, numbers)) {
        block.push(Array.from({ length: width }, (_, i) => cells[column + i]?.text ?? ''));
      }
    }
    return toClipboard(block);
  }

  /** Ends, or rejects, with the change that is running. */
  settled(): Promise<void> {
    return this.wanted === this.shown ? Promise.resolve() : this.newest;
  }

  private change(by: Partial<Choice>): Promise<void> {
    this.running.abort();
    this.running = new AbortController();
    const { source, sheet, search, hasHeader } = this.wanted;
    const wanted: Choice = { source, sheet, search, hasHeader, ...by };
    this.wanted = wanted;
    this.newest = this.show(wanted, this.running.signal);
    return this.newest;
  }

  private async show(wanted: Choice, signal: AbortSignal): Promise<void> {
    const { source, sheet, search } = wanted;
    let found: number[] | undefined;
    try {
      if (search !== '') {
        found = await source.search(sheet, search, firstRow(wanted) === 1, signal);
      }
    } catch (error) {
      if (this.wanted === wanted) {
        this.wanted = this.shown;
        throw error;
      }
    }
    if (this.wanted !== wanted) {
      // A newer change took over. It has this change too.
      return this.newest;
    }
    this.shown = { ...wanted, found, version: this.shown.version + 1 };
    this.wanted = this.shown;
  }
}

/** `rowsInSearch`: more than one row. `moveInSearch`: a new or a moved row. */
export type SearchProblem = 'rowsInSearch' | 'moveInSearch';

/**
 * Why an edit is not possible during a search. The shown rows are not neighbors in the file, so a
 * block would change hidden rows.
 */
export function editProblemInSearch(edit: TableEdit, search: string): SearchProblem | undefined {
  if (search === '') {
    return undefined;
  }
  switch (edit.kind) {
    case 'setCells':
      return edit.values.length > 1 ? 'rowsInSearch' : undefined;
    case 'deleteRows':
      return edit.count > 1 ? 'rowsInSearch' : undefined;
    case 'insertRow':
    case 'moveRow':
      return 'moveInSearch';
    case 'insertColumn':
    case 'deleteColumns':
      return undefined;
  }
}
