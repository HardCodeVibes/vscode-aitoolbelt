// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  columnBorders,
  columnsBetween,
  limitWidth,
  widthsAfter,
} from '../../src/webview/table/columns';
import {
  blockOf,
  fitSelection,
  moveSelection,
  selectCell,
  type Selection,
} from '../../src/webview/table/selection';

const SIZE = { rows: 4, columns: 3 };

describe('moveSelection', () => {
  it('moves the active cell and stops at all four borders', () => {
    const start = selectCell(1, 1);
    const moved = (rows: number, columns: number) =>
      moveSelection(start, { rows, columns }, SIZE, false);
    expect(moved(1, 0)).toEqual(selectCell(2, 1));
    expect(moved(0, -1)).toEqual(selectCell(1, 0));
    expect(moved(-9, 0)).toEqual(selectCell(0, 1));
    expect(moved(9, 0)).toEqual(selectCell(3, 1));
    expect(moved(0, -9)).toEqual(selectCell(1, 0));
    expect(moved(0, 9)).toEqual(selectCell(1, 2));
  });

  it('keeps the anchor when it extends, else the block ends', () => {
    const block = moveSelection(selectCell(1, 1), { rows: 2, columns: 1 }, SIZE, true);
    expect(block).toEqual({ active: { place: 3, column: 2 }, anchor: { place: 1, column: 1 } });
    expect(moveSelection(block, { rows: -1, columns: 0 }, SIZE, false)).toEqual(selectCell(2, 2));
  });

  it('stays at the start of an empty table', () => {
    const size = { rows: 0, columns: 0 };
    expect(moveSelection(selectCell(0, 0), { rows: 1, columns: 1 }, size, false)).toEqual(
      selectCell(0, 0),
    );
  });
});

describe('blockOf and fitSelection', () => {
  const block: Selection = { active: { place: 1, column: 0 }, anchor: { place: 3, column: 2 } };

  it('gives the same block for both directions, without `to`', () => {
    const expected = { from: 1, to: 4, column: 0, columns: 3 };
    expect(blockOf(block)).toEqual(expected);
    expect(blockOf({ active: block.anchor, anchor: block.active })).toEqual(expected);
    expect(blockOf(selectCell(2, 1))).toEqual({ from: 2, to: 3, column: 1, columns: 1 });
  });

  it('stays inside of a smaller table', () => {
    expect(fitSelection(block, { rows: 2, columns: 2 })).toEqual({
      active: { place: 1, column: 0 },
      anchor: { place: 1, column: 1 },
    });
  });
});

describe('columns', () => {
  it('calculates widths from the hints, and uses dragged widths', () => {
    // At least 60, hint * 8 + 24, at most 340.
    expect(columnBorders(4, [0, 10, 40], [], new Map([[3, 41]]))).toEqual([0, 60, 164, 504, 545]);
    expect(columnBorders(0, [], [], new Map())).toEqual([0]);
    // The names need more space than the hints, but not more than the maximum.
    expect(columnBorders(3, [5, 5, 5], [71.2, 10, 900], new Map())).toEqual([0, 72, 136, 476]);
    expect([limitWidth(1), limitWidth(99.6), limitWidth(5000)]).toEqual([40, 100, 1000]);
  });

  it('finds the visible columns', () => {
    const borders = columnBorders(16_384, [], [], new Map());
    expect(columnsBetween(borders, -200, 50)).toEqual({ from: 0, to: 1 });
    expect(columnsBetween(borders, 60, 119)).toEqual({ from: 1, to: 2 });
    expect(columnsBetween(borders, 59, 120)).toEqual({ from: 0, to: 3 });
    expect(columnsBetween(borders, 60 * 16_383, 9_999_999)).toEqual({ from: 16_383, to: 16_384 });
    expect(columnsBetween([0], 0, 800)).toEqual({ from: 0, to: 0 });
  });

  it('keeps dragged widths at their columns', () => {
    const widths = new Map([
      [0, 50],
      [2, 70],
    ]);
    const after = (edit: Parameters<typeof widthsAfter>[1]) => [...widthsAfter(widths, edit)];
    expect(after({ kind: 'insertColumn', at: 1, name: '' })).toEqual([
      [0, 50],
      [3, 70],
    ]);
    expect(after({ kind: 'deleteColumns', from: 0, count: 2 })).toEqual([[0, 70]]);
    expect(after({ kind: 'insertRow', at: 0 })).toEqual([...widths]);
  });
});
