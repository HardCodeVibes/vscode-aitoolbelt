// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: widths and places of the columns, in pixels.

import type { TableEdit } from '../../tables/csv/edit';

const MIN_WIDTH = 40;
const MAX_WIDTH = 1000;

/** The width that the user drags. */
export function limitWidth(width: number): number {
  return Math.round(Math.max(MIN_WIDTH, Math.min(width, MAX_WIDTH)));
}

/** `hint` is the longest text in characters, `nameWidth` the space of the column name in pixels. */
function firstWidth(hint: number, nameWidth: number): number {
  return Math.max(60, Math.min(Math.max(hint * 8 + 24, Math.ceil(nameWidth)), 340));
}

/** The left border of each column, and the right border of the last one. */
export function columnBorders(
  columns: number,
  hints: readonly number[],
  nameWidths: readonly number[],
  widths: ReadonlyMap<number, number>,
): number[] {
  const borders = [0];
  let border = 0;
  for (let column = 0; column < columns; column++) {
    border += widths.get(column) ?? firstWidth(hints[column] ?? 0, nameWidths[column] ?? 0);
    borders.push(border);
  }
  return borders;
}

/** The last column that starts at `x` or left of it. */
function columnAt(borders: readonly number[], x: number): number {
  let low = 0;
  let high = Math.max(0, borders.length - 2);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((borders[middle] ?? 0) <= x) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

/** The columns between two pixels, without `to`. */
export function columnsBetween(
  borders: readonly number[],
  left: number,
  right: number,
): { from: number; to: number } {
  const to = Math.min(columnAt(borders, right) + 1, borders.length - 1);
  return { from: columnAt(borders, left), to };
}

/** The dragged widths stay with their columns when a column comes or goes. */
export function widthsAfter(
  widths: ReadonlyMap<number, number>,
  edit: TableEdit,
): ReadonlyMap<number, number> {
  if (edit.kind === 'insertColumn') {
    const { at } = edit;
    return new Map(
      [...widths].map(([column, width]) => [column < at ? column : column + 1, width]),
    );
  }
  if (edit.kind === 'deleteColumns') {
    const { from, count } = edit;
    return new Map(
      [...widths]
        .filter(([column]) => column < from || column >= from + count)
        .map(([column, width]) => [column < from ? column : column - count, width]),
    );
  }
  return widths;
}
