// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

export type Delimiter = ',' | ';' | '\t' | '|';
export type LineEnd = '\n' | '\r\n';

/** In the order that wins a tie. */
export const DELIMITERS: readonly Delimiter[] = [',', ';', '\t', '|'];
/** Rows that are enough to find the delimiter. */
const SAMPLE_ROWS = 200;

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;

/** A list of places that grows. One object per cell would need far too much memory. */
class Places {
  private items = new Uint32Array(1024);
  length = 0;

  push(place: number): void {
    if (this.length === this.items.length) {
      const larger = new Uint32Array(this.length * 2);
      larger.set(this.items);
      this.items = larger;
    }
    this.items[this.length++] = place;
  }

  /** A copy without the free room. */
  toArray(): Uint32Array {
    return this.items.slice(0, this.length);
  }
}

interface Scan {
  /** Start of each cell, row after row. */
  cellStarts: Uint32Array;
  /** Index of the first cell of each row, and the number of cells at the end. */
  firstCells: Uint32Array;
  /** End of each row, without the line end. */
  rowEnds: Uint32Array;
  /** Undefined: the text has no line end between its rows. */
  lineEnd: LineEnd | undefined;
  badQuoteRow: number | undefined;
}

/** The quote that closes the quoted text from `start`, or -1. Two quotes are one quote of the text. */
function closingQuote(text: string, start: number): number {
  let at = text.indexOf('"', start + 1);
  while (at !== -1 && text.charCodeAt(at + 1) === QUOTE) {
    at = text.indexOf('"', at + 2);
  }
  return at;
}

/** True at the end of the text, at the delimiter and at a line end. */
function isCellEnd(text: string, at: number, delimiter: number): boolean {
  if (at >= text.length) {
    return true;
  }
  const code = text.charCodeAt(at);
  return code === delimiter || code === LF || (code === CR && text.charCodeAt(at + 1) === LF);
}

function scan(text: string, delimiter: Delimiter, maxRows: number): Scan {
  const cellStarts = new Places();
  const firstCells = new Places();
  const rowEnds = new Places();
  const separator = delimiter.charCodeAt(0);
  let lineEnd: LineEnd | undefined;
  let badQuoteRow: number | undefined;
  let at = 0;
  while (at < text.length && rowEnds.length < maxRows) {
    firstCells.push(cellStarts.length);
    for (;;) {
      cellStarts.push(at);
      if (text.charCodeAt(at) === QUOTE) {
        const quote = closingQuote(text, at);
        // An open quote takes the rest of the text.
        at = quote === -1 ? text.length : quote + 1;
        if (quote === -1 || !isCellEnd(text, at, separator)) {
          badQuoteRow ??= rowEnds.length;
        }
      }
      // Also takes the text behind a closing quote. There, a quote is ordinary text.
      while (!isCellEnd(text, at, separator)) {
        at++;
      }
      if (text.charCodeAt(at) !== separator) {
        break;
      }
      at++;
    }
    rowEnds.push(at);
    if (at < text.length) {
      const found: LineEnd = text.charCodeAt(at) === CR ? '\r\n' : '\n';
      lineEnd ??= found;
      at += found.length;
    }
  }
  firstCells.push(cellStarts.length);
  return {
    cellStarts: cellStarts.toArray(),
    firstCells: firstCells.toArray(),
    rowEnds: rowEnds.toArray(),
    lineEnd,
    badQuoteRow,
  };
}

/** A place that the caller knows to be there. */
function read(places: Uint32Array, index: number): number {
  // The `?? 0` is only for the type: all callers pass an index inside the list.
  return places[index] ?? 0;
}

export interface CsvOptions {
  /** For a text without a line end. Default: '\n'. */
  lineEnd?: LineEnd;
  /** Stops after this number of rows. Such a table is not complete: do not change it. */
  maxRows?: number;
}

/** Where the cells of a CSV or TSV text are. Values are cut out of the text when they are needed. */
export class CsvTable {
  readonly text: string;
  readonly delimiter: Delimiter;
  readonly lineEnd: LineEnd; // of the first line end, else the one of the options
  readonly rowCount: number;
  readonly columnCount: number; // of the longest row
  /** The first row with another number of cells than row 0. */
  readonly unevenRow: number | undefined;
  /** The first row with an open quote, or with text behind a closing quote. */
  readonly badQuoteRow: number | undefined;
  private readonly places: Scan;

  constructor(
    text: string,
    delimiter: Delimiter,
    { lineEnd = '\n', maxRows = Infinity }: CsvOptions = {},
  ) {
    this.places = scan(text, delimiter, maxRows);
    this.text = text;
    this.delimiter = delimiter;
    this.lineEnd = this.places.lineEnd ?? lineEnd;
    this.badQuoteRow = this.places.badQuoteRow;
    this.rowCount = this.places.rowEnds.length;
    let columnCount = 0;
    let unevenRow: number | undefined;
    for (let row = 0; row < this.rowCount; row++) {
      const cells = this.cellsInRow(row);
      columnCount = Math.max(columnCount, cells);
      if (cells !== this.cellsInRow(0)) {
        unevenRow ??= row;
      }
    }
    this.columnCount = columnCount;
    this.unevenRow = unevenRow;
  }

  cellsInRow(row: number): number {
    const { firstCells } = this.places;
    return this.hasRow(row) ? read(firstCells, row + 1) - read(firstCells, row) : 0;
  }

  /** Place in the text, with the quotes. */
  range(row: number, column: number): { start: number; end: number } {
    if (!this.hasCell(row, column)) {
      throw new RangeError(`There is no cell ${column} in row ${row}.`);
    }
    const { cellStarts, firstCells, rowEnds } = this.places;
    const cell = read(firstCells, row) + column;
    const isLast = column === this.cellsInRow(row) - 1;
    // The delimiter is one character, so a cell ends right before the next one.
    const end = isLast ? read(rowEnds, row) : read(cellStarts, cell + 1) - 1;
    return { start: read(cellStarts, cell), end };
  }

  /** Without the line end. */
  rowRange(row: number): { start: number; end: number } {
    if (!this.hasRow(row)) {
      throw new RangeError(`There is no row ${row}.`);
    }
    const { cellStarts, firstCells, rowEnds } = this.places;
    return { start: read(cellStarts, read(firstCells, row)), end: read(rowEnds, row) };
  }

  /** '' when the row is shorter. */
  value(row: number, column: number): string {
    if (!this.hasCell(row, column)) {
      return '';
    }
    const { start, end } = this.range(row, column);
    return this.isQuoted(row, column)
      ? this.text.slice(start + 1, end - 1).replaceAll('""', '"')
      : this.text.slice(start, end);
  }

  /** False for a cell with a bad quote: its value is its whole text. */
  isQuoted(row: number, column: number): boolean {
    if (!this.hasCell(row, column)) {
      return false;
    }
    const { start, end } = this.range(row, column);
    return this.text.charCodeAt(start) === QUOTE && closingQuote(this.text, start) === end - 1;
  }

  private hasRow(row: number): boolean {
    return Number.isInteger(row) && row >= 0 && row < this.rowCount;
  }

  private hasCell(row: number, column: number): boolean {
    return Number.isInteger(column) && column >= 0 && column < this.cellsInRow(row);
  }
}

export function parseCsv(text: string, delimiter: Delimiter, options?: CsvOptions): CsvTable {
  return new CsvTable(text, delimiter, options);
}

/** The cells of row 0, and whether all sample rows have this number, at least 2. */
function sample(text: string, delimiter: Delimiter): { columns: number; fits: boolean } {
  const { firstCells, rowEnds } = scan(text, delimiter, SAMPLE_ROWS);
  const cells = (row: number) => read(firstCells, row + 1) - read(firstCells, row);
  const columns = rowEnds.length === 0 ? 0 : cells(0);
  let fits = columns >= 2;
  for (let row = 1; fits && row < rowEnds.length; row++) {
    fits = cells(row) === columns;
  }
  return { columns, fits };
}

export function findDelimiter(text: string): { delimiter: Delimiter; isClear: boolean } {
  if (!DELIMITERS.some((delimiter) => text.includes(delimiter))) {
    return { delimiter: ',', isClear: true };
  }
  const samples = DELIMITERS.map((delimiter) => ({ delimiter, ...sample(text, delimiter) }));
  const fitting = samples.filter(({ fits }) => fits);
  const candidates = fitting.length > 0 ? fitting : samples;
  // The sort is stable, so the order of DELIMITERS wins a tie.
  const [best] = candidates.toSorted((a, b) => b.columns - a.columns);
  // A second delimiter that splits row 0 can be the right one, with one uneven row below.
  const splitting = samples.filter(({ columns }) => columns >= 2);
  return {
    delimiter: best?.delimiter ?? ',',
    // Uneven rows do not matter here: they have their own reason for Read-only.
    isClear: splitting.length === 1,
  };
}
