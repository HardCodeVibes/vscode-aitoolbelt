// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { fromClipboard, toClipboard } from '../src/tables/csv/clipboard';

describe('toClipboard', () => {
  it('writes tabs and line ends, and quotes only where they are needed', () => {
    expect(
      toClipboard([
        ['a', 'x\ty'],
        ['1', ''],
      ]),
    ).toBe('a\t"x\ty"\n1\t');
    expect(toClipboard([['a,b', 'q"q', 'l\nl', 'r\rr']])).toBe('a,b\t"q""q"\t"l\nl"\t"r\rr"');
    expect(toClipboard([])).toBe('');
  });

  it('keeps an empty last row of one column', () => {
    expect(toClipboard([['']])).toBe('\n');
    expect(toClipboard([['a'], ['']])).toBe('a\n\n');
  });
});

describe('fromClipboard', () => {
  it('reads rows with any line end, also without the last one', () => {
    const rows = [
      ['a', 'b'],
      ['1', '2'],
    ];
    expect(fromClipboard('a\tb\r\n1\t2\r\n')).toEqual(rows);
    expect(fromClipboard('a\tb\n1\t2')).toEqual(rows);
  });

  it('reads quoted cells', () => {
    expect(fromClipboard('"x\ty"\t"q""q"\n"l\r\nl"\t5" pipe')).toEqual([
      ['x\ty', 'q"q'],
      ['l\r\nl', '5" pipe'],
    ]);
  });

  it('gives no cells for an empty clipboard, so that a paste clears nothing', () => {
    expect(fromClipboard('')).toEqual([]);
  });

  it('gives one empty cell for a line end', () => {
    expect(fromClipboard('\r\n')).toEqual([['']]);
  });

  it('takes an open quote as text and still splits the cells', () => {
    expect(fromClipboard('"open\tb\r\n1\t2\r\n')).toEqual([
      ['"open', 'b'],
      ['1', '2'],
    ]);
  });

  it('reads quoted cells also next to a cell with text behind its closing quote', () => {
    expect(fromClipboard('"hi" there\tx\n"l\nl"\ty\n')).toEqual([
      ['"hi" there', 'x'],
      ['l\nl', 'y'],
    ]);
    expect(fromClipboard('"l\nl"\t"q""q" end')).toEqual([['l\nl', '"q""q" end']]);
  });

  it('gives back what toClipboard wrote', () => {
    const values = ['', 'a', 'x\ty', 'q"q', '"', 'l\nl', 'l\r\nl', 'r\r', ' s ', 'ä日'];
    for (const first of values) {
      expect(fromClipboard(toClipboard([[first]]))).toEqual([[first]]);
      for (const second of values) {
        const row = [[first, second]];
        const column = [[first], [second]];
        expect(fromClipboard(toClipboard(row)), JSON.stringify(row)).toEqual(row);
        expect(fromClipboard(toClipboard(column)), JSON.stringify(column)).toEqual(column);
      }
    }
  });
});
