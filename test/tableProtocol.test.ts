// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { MAX_COLUMNS, MAX_SHOWN_ROWS, MAX_TEXT_BYTES } from '../src/tables/limits';
import {
  isTableMessage,
  MAX_CELL_LENGTH,
  MAX_EDIT_CELLS,
  MAX_ROWS_PER_ANSWER,
  MAX_SEARCH_LENGTH,
  TABLE_STRINGS,
} from '../src/tables/protocol';

const edit = (value: unknown, version: unknown = 3, id: unknown = 1): unknown => ({
  type: 'edit',
  id,
  version,
  edit: value,
});
const setCells = (values: unknown): unknown =>
  edit({ kind: 'setCells', row: 1, column: 2, values });

describe('isTableMessage', () => {
  it('accepts every message of the view', () => {
    for (const message of [
      { type: 'ready' },
      { type: 'retry' },
      { type: 'cancel' },
      { type: 'pickDelimiter' },
      { type: 'rows', version: 1, from: 0, to: 60 },
      { type: 'cell', version: 1, row: 0, column: 0 },
      { type: 'sheet', id: 1, sheet: 2 },
      { type: 'search', id: 0, text: '' },
      { type: 'search', id: 3, text: 'Berlin' },
      { type: 'header', id: 4, on: false },
      { type: 'setWrite', id: 5, write: true },
      { type: 'copy', version: 1, from: 0, to: MAX_SHOWN_ROWS, column: 0, columns: 5 },
      { type: 'paste', id: 7, version: 1, row: 4, column: 2 },
      setCells([['a', 'b'], ['']]),
      edit({ kind: 'insertRow', at: 5 }),
      edit({ kind: 'deleteRows', from: 1, count: 2 }),
      edit({ kind: 'moveRow', from: 1, to: 2 }),
      edit({ kind: 'insertColumn', at: 0, name: '' }),
      edit({ kind: 'deleteColumns', from: 0, count: 1 }),
    ]) {
      expect(isTableMessage(message), JSON.stringify(message)).toBe(true);
    }
  });

  it('refuses wrong messages', () => {
    for (const message of [
      null,
      undefined,
      'ready',
      [],
      {},
      { type: 'toString' },
      { type: ['ready'] },
      { type: 'rows', version: 1, from: 0 },
      { type: 'rows', version: 1, from: 5, to: 5 },
      { type: 'rows', version: 1, from: 5, to: 4 },
      { type: 'cell', version: 1, row: '0', column: 0 },
      { type: 'sheet', id: 1 },
      { type: 'sheet', sheet: 1 },
      { type: 'search', text: 'a' },
      { type: 'header', on: true },
      { type: 'setWrite', write: true },
      { type: 'search', id: 1, text: ['a'] },
      { type: 'header', id: 1, on: 1 },
      { type: 'setWrite', id: 1, write: 'true' },
      { type: 'copy', version: 1, from: 0, to: 0, column: 0, columns: 1 },
      { type: 'copy', version: 1, from: 0, to: 1, column: 0, columns: 0 },
      { type: 'paste', id: 1, version: 1, row: 1 },
      { type: 'paste', version: 1, row: 1, column: 1 },
    ]) {
      expect(isTableMessage(message), JSON.stringify(message)).toBe(false);
    }
  });

  it('refuses negative, broken and too large numbers', () => {
    for (const bad of [-1, 0.5, NaN, Infinity, 2 ** 53, '1', null]) {
      for (const message of [
        { type: 'rows', version: bad, from: 0, to: 1 },
        { type: 'rows', version: 1, from: bad, to: MAX_SHOWN_ROWS },
        { type: 'rows', version: 1, from: 0, to: bad },
        { type: 'cell', version: 1, row: bad, column: 0 },
        { type: 'cell', version: 1, row: 0, column: bad },
        { type: 'sheet', id: 1, sheet: bad },
        { type: 'sheet', id: bad, sheet: 1 },
        { type: 'search', id: bad, text: 'a' },
        { type: 'header', id: bad, on: true },
        { type: 'setWrite', id: bad, write: true },
        { type: 'copy', version: 1, from: 0, to: 1, column: bad, columns: 1 },
        { type: 'copy', version: 1, from: 0, to: 1, column: 0, columns: bad },
        { type: 'paste', id: 1, version: 1, row: bad, column: 0 },
        { type: 'paste', id: bad, version: 1, row: 1, column: 0 },
        edit({ kind: 'insertRow', at: 1 }, bad),
        edit({ kind: 'insertRow', at: 1 }, 1, bad),
        edit({ kind: 'insertRow', at: bad }),
        edit({ kind: 'moveRow', from: 1, to: bad }),
        edit({ kind: 'deleteRows', from: 0, count: bad }),
        edit({ kind: 'deleteColumns', from: bad, count: 1 }),
      ]) {
        expect(isTableMessage(message), `${JSON.stringify(message)} ${String(bad)}`).toBe(false);
      }
    }
  });

  it('limits row and column numbers', () => {
    const cell = (row: number, column: number) =>
      isTableMessage({ type: 'cell', version: 1, row, column });
    expect(cell(MAX_SHOWN_ROWS, MAX_COLUMNS - 1)).toBe(true);
    expect(cell(MAX_SHOWN_ROWS + 1, 0)).toBe(false);
    expect(cell(0, MAX_COLUMNS)).toBe(false);

    const copy = (columns: number) =>
      isTableMessage({ type: 'copy', version: 1, from: 0, to: 1, column: 0, columns });
    const deleteColumns = (count: number) =>
      isTableMessage(edit({ kind: 'deleteColumns', from: 0, count }));
    const insertColumn = (at: number) =>
      isTableMessage(edit({ kind: 'insertColumn', at, name: '' }));
    expect([copy(MAX_COLUMNS), deleteColumns(MAX_COLUMNS), insertColumn(MAX_COLUMNS - 1)]).toEqual([
      true,
      true,
      true,
    ]);
    expect([
      copy(MAX_COLUMNS + 1),
      deleteColumns(MAX_COLUMNS + 1),
      insertColumn(MAX_COLUMNS),
    ]).toEqual([false, false, false]);
  });

  it('limits all texts of an edit together', () => {
    const longest = 'x'.repeat(MAX_CELL_LENGTH);
    const full = Math.floor(MAX_TEXT_BYTES / MAX_CELL_LENGTH);
    const rest = 'x'.repeat(MAX_TEXT_BYTES - full * MAX_CELL_LENGTH);
    const rows = Array.from({ length: full }, () => [longest]);
    expect(isTableMessage(setCells([...rows, [rest]]))).toBe(true);
    expect(isTableMessage(setCells([...rows, [rest, 'x']]))).toBe(false);
  });

  it('limits the length of texts', () => {
    const search = (length: number) =>
      isTableMessage({ type: 'search', id: 1, text: 'x'.repeat(length) });
    expect(search(MAX_SEARCH_LENGTH)).toBe(true);
    expect(search(MAX_SEARCH_LENGTH + 1)).toBe(false);
    expect(isTableMessage(setCells([['x'.repeat(MAX_CELL_LENGTH)]]))).toBe(true);
    expect(isTableMessage(setCells([['a'], ['x'.repeat(MAX_CELL_LENGTH + 1)]]))).toBe(false);
    const column = (length: number) =>
      isTableMessage(edit({ kind: 'insertColumn', at: 0, name: 'x'.repeat(length) }));
    expect(column(MAX_CELL_LENGTH)).toBe(true);
    expect(column(MAX_CELL_LENGTH + 1)).toBe(false);
  });

  it('refuses wrong edits', () => {
    for (const value of [
      undefined,
      null,
      [],
      {},
      { kind: 'dropTable' },
      { kind: 'toString' },
      { kind: 'deleteRows', from: 1, count: 0 },
      { kind: 'insertColumn', at: 1 },
      { kind: 'setCells', row: 1, column: 1 },
    ]) {
      expect(isTableMessage(edit(value)), JSON.stringify(value)).toBe(false);
    }
    for (const values of [
      'a',
      [],
      [[]],
      ['a'],
      [[1]],
      [['a'], null],
      new Array(2),
      [new Array(2)],
    ]) {
      expect(isTableMessage(setCells(values)), JSON.stringify(values)).toBe(false);
    }
  });

  it('limits the number of cells of an edit', () => {
    const block = (rows: number, columns: number) =>
      setCells(new Array<string[]>(rows).fill(new Array<string>(columns).fill('')));
    expect(isTableMessage(block(MAX_EDIT_CELLS / 100, 100))).toBe(true);
    expect(isTableMessage(block(MAX_EDIT_CELLS / 100 + 1, 100))).toBe(false);
  });

  it('has the limits of the plan', () => {
    expect([MAX_SEARCH_LENGTH, MAX_CELL_LENGTH, MAX_EDIT_CELLS, MAX_ROWS_PER_ANSWER]).toEqual([
      1000, 1_000_000, 1_000_000, 500,
    ]);
    expect(MAX_COLUMNS).toBe(16_384);
  });
});

describe('TABLE_STRINGS', () => {
  it('has each text once', () => {
    expect(new Set(TABLE_STRINGS).size).toBe(TABLE_STRINGS.length);
  });

  it('has a singular for each count', () => {
    for (const [one, many] of [
      ['1 row', '{0} rows'],
      ['1 column', '{0} columns'],
      ['1 unsaved change', '{0} unsaved changes'],
      ['1 hidden sheet', '{0} hidden sheets'],
      ['{0} of 1 row', '{0} of {1} rows'],
    ]) {
      expect(TABLE_STRINGS).toContain(one);
      expect(TABLE_STRINGS).toContain(many);
    }
  });
});
