// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { CellValue } from 'exceljs';
import { describe, expect, it } from 'vitest';

import { columnName, excelCell, spreadsheetNumber, textKind, toCell } from '../src/tables/cellText';

describe('toCell', () => {
  it.each([
    [null, { text: '', kind: 'empty' }],
    [undefined, { text: '', kind: 'empty' }],
    ['', { text: '', kind: 'empty' }],
    ['007', { text: '007', kind: 'text' }],
    [0, { text: '0', kind: 'number' }],
    [0.25, { text: '0.25', kind: 'number' }],
    [12345678901234567890n, { text: '12345678901234567890', kind: 'number' }],
    [true, { text: 'TRUE', kind: 'boolean' }],
    [false, { text: 'FALSE', kind: 'boolean' }],
    [new Date(Date.UTC(2026, 0, 2)), { text: '2026-01-02', kind: 'date' }],
    [new Date(Date.UTC(2026, 0, 2, 13, 30)), { text: '2026-01-02 13:30:00', kind: 'date' }],
    [new Date(Date.UTC(2026, 0, 2, 23, 59, 59)), { text: '2026-01-02 23:59:59', kind: 'date' }],
    [new Date(NaN), { text: '', kind: 'error' }],
    [new Uint8Array([1, 255]), { text: '0x01ff', kind: 'text' }],
    [new Uint8Array(1000), { text: `0x${'00'.repeat(1000)}`, kind: 'text' }],
    [new Uint8Array(1001), { text: `0x${'00'.repeat(1000)}...`, kind: 'text' }],
    // A real date in Parquet and ODS, not a time without a date.
    [new Date(Date.UTC(1899, 11, 30, 13, 30)), { text: '1899-12-30 13:30:00', kind: 'date' }],
    [{ a: 1n }, { text: '{"a":"1"}', kind: 'text' }],
    [[1, new Uint8Array([10])], { text: '[1,"0x0a"]', kind: 'text' }],
  ])('toCell(%o)', (value, cell) => {
    expect(toCell(value)).toEqual(cell);
  });
});

describe('excelCell', () => {
  it.each([
    [null, { text: '', kind: 'empty' }],
    [1.5, { text: '1.5', kind: 'number' }],
    [new Date(Date.UTC(2026, 0, 2)), { text: '2026-01-02', kind: 'date' }],
    // A time without a date, in ExcelJS and in hucre.
    [new Date(Date.UTC(1899, 11, 30, 13, 30)), { text: '13:30:00', kind: 'date' }],
    [new Date(Date.UTC(1899, 11, 31, 13, 30)), { text: '13:30:00', kind: 'date' }],
    [new Date(Date.UTC(1904, 0, 1, 13, 30)), { text: '1904-01-01 13:30:00', kind: 'date' }],
    [new Date(Date.UTC(1899, 11, 30)), { text: '00:00:00', kind: 'date' }],
    [new Date(Date.UTC(1904, 0, 1)), { text: '1904-01-01', kind: 'date' }],
    [
      { formula: 'SUM(A1:A2)', result: 3 },
      { text: '3', kind: 'number', formula: 'SUM(A1:A2)' },
    ],
    [
      { formula: 'A1-A1', result: 0 },
      { text: '0', kind: 'number', formula: 'A1-A1' },
    ],
    [
      { formula: '1/0', result: { error: '#DIV/0!' } },
      { text: '#DIV/0!', kind: 'error', formula: '1/0' },
    ],
    [{ formula: 'A1' }, { text: '=A1', kind: 'text', formula: 'A1' }],
    [
      { sharedFormula: 'C1', result: 4 },
      { text: '4', kind: 'number' },
    ],
    [
      { sharedFormula: 'C1', formula: 'B2*2', result: 4 },
      { text: '4', kind: 'number', formula: 'B2*2' },
    ],
    [{ sharedFormula: 'C1' }, { text: '', kind: 'empty' }],
    [{ richText: [{ text: 'ri' }, { text: 'ch' }] }, { text: 'rich', kind: 'text' }],
    [
      { text: 'link', hyperlink: 'https://example.com' },
      { text: 'link', kind: 'text' },
    ],
    [
      { text: { richText: [{ text: 'link' }] }, hyperlink: 'https://example.com' },
      { text: 'link', kind: 'text' },
    ],
    [{ error: '#N/A' }, { text: '#N/A', kind: 'error' }],
  ])('excelCell(%o)', (value, cell) => {
    expect(excelCell(value as CellValue)).toEqual(cell);
  });

  it('knows a time without a date in the 1904 date system', () => {
    const text = (date: number): string => excelCell(new Date(date), true).text;
    expect(text(Date.UTC(1904, 0, 1, 13, 30))).toBe('13:30:00');
    expect(text(Date.UTC(1904, 0, 1))).toBe('1904-01-01');
    expect(text(Date.UTC(1904, 0, 2, 13, 30))).toBe('1904-01-02 13:30:00');
    expect(
      excelCell({ formula: 'A1', result: new Date(Date.UTC(1904, 0, 1, 13, 30)) }, true),
    ).toEqual({ text: '13:30:00', kind: 'date', formula: 'A1' });
  });
});

describe('spreadsheetNumber', () => {
  it.each([
    [3.3000000000000003, '3.3'],
    [0.1 + 0.2, '0.3'],
    [-1.1 * 3, '-3.3'],
    [2.9999999999999996, '3'],
    [1.5, '1.5'],
    [1e-7, '1e-7'],
    [0, '0'],
    // Whole numbers stay exact: they can be long IDs.
    [1234567890123456, '1234567890123456'],
    [9007199254740991, '9007199254740991'],
  ])('shows %d as %s', (value, text) => {
    expect(spreadsheetNumber(value)).toEqual({ text, kind: 'number' });
    expect(excelCell(value)).toEqual({ text, kind: 'number' });
    expect(excelCell({ formula: 'A1', result: value })).toMatchObject({ text, formula: 'A1' });
  });

  it('is not for Parquet, which stays exact', () => {
    expect(toCell(3.3000000000000003).text).toBe('3.3000000000000003');
  });
});

describe('textKind', () => {
  it.each([
    ['', 'empty'],
    ['12', 'number'],
    ['-1.50', 'number'],
    ['1.', 'text'],
    ['1e5', 'text'],
    ['a', 'text'],
  ])('%s is %s', (text, kind) => {
    expect(textKind(text)).toBe(kind);
  });
});

describe('columnName', () => {
  it('counts like a spreadsheet', () => {
    expect([0, 25, 26, 51, 52, 701, 702, 16383].map(columnName)).toEqual([
      'A',
      'Z',
      'AA',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
      'XFD',
    ]);
  });
});
