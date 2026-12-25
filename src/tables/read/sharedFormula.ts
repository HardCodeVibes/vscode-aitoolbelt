// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Cells that were filled down share one formula. The file has its text only in the first cell.

import { columnName } from '../cellText';
import { MAX_COLUMNS, MAX_SHOWN_ROWS } from '../limits';

/** Text, quoted names, brackets, whole columns, whole rows, and all other names and references. */
const TOKENS =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}(?![\p{L}\p{N}_.(!$])|\$?\d+:\$?\d+(?![\p{L}\p{N}_.])|[\p{L}\p{N}_$.\\?]+[(!]?/gu;

/** 'A' -> 1, 'AA' -> 27 */
export function columnNumber(letters: string): number {
  let column = 0;
  for (const letter of letters) {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  return column;
}

function moveColumn(dollar: string, letters: string, by: number): string | undefined {
  const column = columnNumber(letters) + (dollar === '' ? by : 0);
  return column >= 1 && column <= MAX_COLUMNS ? dollar + columnName(column - 1) : undefined;
}

function moveRow(dollar: string, digits: string, by: number): string | undefined {
  const row = Number(digits) + (dollar === '' ? by : 0);
  return row >= 1 && row <= MAX_SHOWN_ROWS ? dollar + row.toString() : undefined;
}

/** The formula of a cell that is `rows` below and `columns` right of the first cell. */
export function moveFormula(formula: string, rows: number, columns: number): string {
  return formula.replace(TOKENS, (token) => {
    const cell = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,6})$/.exec(token);
    if (cell !== null) {
      const [, columnDollar = '', letters = '', rowDollar = '', digits = ''] = cell;
      if (columnNumber(letters) > MAX_COLUMNS) {
        return token; // a name, for example XYZ1
      }
      const column = moveColumn(columnDollar, letters, columns);
      const row = moveRow(rowDollar, digits, rows);
      return column === undefined || row === undefined ? '#REF!' : column + row;
    }
    const whole = /^(\$?)([A-Z]+|\d+):(\$?)([A-Z]+|\d+)$/.exec(token);
    if (whole === null) {
      return token;
    }
    const [, startDollar = '', start = '', endDollar = '', end = ''] = whole;
    const move = /\d/.test(start) ? moveRow : moveColumn;
    const by = /\d/.test(start) ? rows : columns;
    const first = move(startDollar, start, by);
    const last = move(endDollar, end, by);
    return first === undefined || last === undefined ? '#REF!' : `${first}:${last}`;
  });
}
