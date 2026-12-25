// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { csvCell } from './edit';
import { type CsvTable, parseCsv } from './parse';

/** Tabs and line ends, as Excel and other table programs read and write it. */
export function toClipboard(rows: readonly (readonly string[])[]): string {
  const text = rows.map((row) => row.map((cell) => csvCell(cell, '\t')).join('\t')).join('\n');
  // Without this line end, an empty last row would be lost.
  const last = rows.at(-1);
  return last?.length === 1 && last[0] === '' ? `${text}\n` : text;
}

/** True when the last cell has an open quote. Such a quote takes the rest of the text. */
function hasOpenQuote(table: CsvTable): boolean {
  const lastRow = table.rowCount - 1;
  const lastColumn = table.cellsInRow(lastRow) - 1;
  if (table.badQuoteRow === undefined || table.isQuoted(lastRow, lastColumn)) {
    return false;
  }
  // The value of a cell with a bad quote is its whole text. Two quotes do not close it.
  const value = table.value(lastRow, lastColumn);
  return value.startsWith('"') && !value.slice(1).replaceAll('""', '').includes('"');
}

/** The cells of the text. An empty text has none, so a paste of it clears nothing. */
export function fromClipboard(text: string): string[][] {
  const table = parseCsv(text, '\t');
  if (hasOpenQuote(table)) {
    // A quote that is only a character. Read as a quote, it could take all cells behind it.
    return text
      .replace(/\r?\n$/, '')
      .split(/\r?\n/)
      .map((line) => line.split('\t'));
  }
  return Array.from({ length: table.rowCount }, (_, row) =>
    Array.from({ length: table.cellsInRow(row) }, (_cell, column) => table.value(row, column)),
  );
}
