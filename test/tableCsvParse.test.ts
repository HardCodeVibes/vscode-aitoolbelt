// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { type CsvTable, type Delimiter, findDelimiter, parseCsv } from '../src/tables/csv/parse';

const rowValues = (table: CsvTable) =>
  Array.from({ length: table.rowCount }, (_, r) =>
    Array.from({ length: table.cellsInRow(r) }, (_, c) => table.value(r, c)),
  );

const values = (text: string, delimiter: Delimiter = ',') => rowValues(parseCsv(text, delimiter));

/** The text of each cell as it stands in the file. */
const places = (table: CsvTable) =>
  Array.from({ length: table.rowCount }, (_, r) =>
    Array.from({ length: table.cellsInRow(r) }, (_, c) => {
      const { start, end } = table.range(r, c);
      return table.text.slice(start, end);
    }),
  );

/** A fixed sequence of numbers, so a failure comes back on each run. */
function randomNumbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % below;
  };
}

describe('parseCsv', () => {
  it('uses the given line end only when the text has none', () => {
    expect(parseCsv('a,b', ',', { lineEnd: '\r\n' }).lineEnd).toBe('\r\n');
    expect(parseCsv('a,b\n1,2', ',', { lineEnd: '\r\n' }).lineEnd).toBe('\n');
  });

  it('can stop after a number of rows', () => {
    expect(rowValues(parseCsv('a\nb\nc\n', ',', { maxRows: 2 }))).toEqual([['a'], ['b']]);
  });

  it('reads rows and cells', () => {
    expect(values('')).toEqual([]);
    expect(values('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(values('a\n\nb\n')).toEqual([['a'], [''], ['b']]);
    expect(values(' "a",007')).toEqual([[' "a"', '007']]);
    expect(values('5" pipe,b')).toEqual([['5" pipe', 'b']]);
  });

  it('adds no row for an empty rest after the last line end', () => {
    expect(values('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(values('\n')).toEqual([['']]);
    expect(values('\r\n\r\n')).toEqual([[''], ['']]);
    expect(values('a\n""')).toEqual([['a'], ['']]);
  });

  it('keeps an empty cell behind the last delimiter', () => {
    expect(values('a,')).toEqual([['a', '']]);
    expect(values('a,\r\nb,\r\n')).toEqual([
      ['a', ''],
      ['b', ''],
    ]);
    expect(values(',')).toEqual([['', '']]);
    expect(parseCsv('a,\r\n', ',').range(0, 1)).toEqual({ start: 2, end: 2 });
  });

  it('reads quoted cells', () => {
    expect(values('"a,1","say ""hi""","x\ny"\n')).toEqual([['a,1', 'say "hi"', 'x\ny']]);
    expect(values('"","""","a\r\nb"\r\n')).toEqual([['', '"', 'a\r\nb']]);
    const table = parseCsv('a,"b",""\n', ',');
    expect([0, 1, 2].map((column) => table.isQuoted(0, column))).toEqual([false, true, true]);
  });

  it('takes a single carriage return as text', () => {
    expect(values('a\rb,c\r')).toEqual([['a\rb', 'c\r']]);
    expect(parseCsv('a\r\r\n', ',').range(0, 0)).toEqual({ start: 0, end: 2 });
    expect(parseCsv('"a"\r', ',').badQuoteRow).toBe(0);
    expect(parseCsv('"a"\rb\n', ',').badQuoteRow).toBe(0);
  });

  it('knows the place of each cell and each row', () => {
    expect(parseCsv('a,"b"\n', ',').range(0, 1)).toEqual({ start: 2, end: 5 });
    const table = parseCsv('a,"x\r\ny"\r\n\r\nlast,1', ',');
    expect(places(table)).toEqual([['a', '"x\r\ny"'], [''], ['last', '1']]);
    expect(table.rowRange(0)).toEqual({ start: 0, end: 8 });
    expect(table.rowRange(1)).toEqual({ start: 10, end: 10 });
    expect(table.rowRange(2)).toEqual({ start: 12, end: 18 });
  });

  it('keeps the whole text of a cell with a bad quote', () => {
    const behind = parseCsv('"a"b,c\nd,e\n', ',');
    expect(behind.badQuoteRow).toBe(0);
    expect(rowValues(behind)).toEqual([
      ['"a"b', 'c'],
      ['d', 'e'],
    ]);
    expect(behind.isQuoted(0, 0)).toBe(false);

    const open = parseCsv('a,b\n"x,2\n', ',');
    expect(open.badQuoteRow).toBe(1);
    expect(rowValues(open)).toEqual([['a', 'b'], ['"x,2\n']]);
    expect(open.rowRange(1)).toEqual({ start: 4, end: 9 });
    expect(open.isQuoted(1, 0)).toBe(false);

    expect(values('"')).toEqual([['"']]);
    expect(values('"""')).toEqual([['"""']]);
    expect(parseCsv('a,b\n"c",d\n', ',').badQuoteRow).toBeUndefined();
  });

  it('counts columns and finds the first uneven row', () => {
    const table = parseCsv('a,b\n1,2\n1,2,3\n1\n', ',');
    expect(table.rowCount).toBe(4);
    expect(table.columnCount).toBe(3);
    expect(table.unevenRow).toBe(2);
    expect(parseCsv('a,b\n1,2\n', ',').unevenRow).toBeUndefined();
    expect(parseCsv('', ',').columnCount).toBe(0);
  });

  it('answers for cells that are not there', () => {
    const table = parseCsv('a,b\nc\n', ',');
    expect(table.value(1, 1)).toBe('');
    expect(table.value(9, 0)).toBe('');
    expect(table.value(0, -1)).toBe('');
    expect(table.isQuoted(1, 1)).toBe(false);
    expect(table.cellsInRow(2)).toBe(0);
    expect(() => table.range(1, 1)).toThrow(RangeError);
    expect(() => table.range(2, 0)).toThrow(RangeError);
    expect(() => table.rowRange(2)).toThrow(RangeError);
  });

  it('takes only whole numbers for rows and columns', () => {
    const table = parseCsv('a,b\nc,d\n', ',');
    for (const wrong of [NaN, 0.5, Infinity]) {
      expect(() => table.rowRange(wrong), String(wrong)).toThrow(RangeError);
      expect(() => table.range(wrong, 0), String(wrong)).toThrow(RangeError);
      expect(() => table.range(1, wrong), String(wrong)).toThrow(RangeError);
      expect(table.cellsInRow(wrong), String(wrong)).toBe(0);
      expect(table.value(wrong, 0), String(wrong)).toBe('');
      expect(table.value(1, wrong), String(wrong)).toBe('');
      expect(table.isQuoted(1, wrong), String(wrong)).toBe(false);
    }
  });

  it('takes the line end of the first line', () => {
    expect(parseCsv('a', ',').lineEnd).toBe('\n');
    expect(parseCsv('a\r\nb\n', ',').lineEnd).toBe('\r\n');
    expect(parseCsv('a\nb\r\n', ',').lineEnd).toBe('\n');
    expect(parseCsv('"x\r\ny"\nb', ',').lineEnd).toBe('\n');
  });

  it('uses the given delimiter', () => {
    expect(values('a;b,c', ';')).toEqual([['a', 'b,c']]);
    expect(values('a\tb', '\t')).toEqual([['a', 'b']]);
    expect(values('a|"b|c"', '|')).toEqual([['a', 'b|c']]);
  });

  it('gives the exact places of many generated files', () => {
    const next = randomNumbers(1);
    const cells = ['', 'a', '007', ' b ', 'c"d', 'é😀', '""', '"e,;\t|"', '"f\r\ng"', '"h""i"'];
    for (let run = 0; run < 2000; run++) {
      const delimiter = ([',', ';', '\t', '|'] as const)[next(4)] ?? ',';
      const rows = Array.from({ length: 1 + next(5) }, () =>
        Array.from({ length: 1 + next(4) }, () => cells[next(cells.length)] ?? ''),
      );
      const lines = rows.map((row) => row.join(delimiter));
      const lineEnds = lines.map(() => (next(2) === 0 ? '\n' : '\r\n'));
      // Without a last line end, an empty last line is no row.
      const hasFinalEnd = next(2) === 0 || lines.at(-1) === '';
      const text = lines
        .map((line, i) => line + (i < lines.length - 1 || hasFinalEnd ? (lineEnds[i] ?? '') : ''))
        .join('');
      const table = parseCsv(text, delimiter);
      expect(places(table), JSON.stringify(text)).toEqual(rows);
      expect(table.badQuoteRow).toBeUndefined();
    }
  });

  it('covers any text with cells, delimiters and line ends', () => {
    const next = randomNumbers(2);
    const parts = ['a', ',', '"', '\r', '\n', ' '];
    for (let run = 0; run < 5000; run++) {
      const text = Array.from({ length: next(14) }, () => parts[next(parts.length)]).join('');
      const table = parseCsv(text, ',');
      let at = 0;
      for (let row = 0; row < table.rowCount; row++) {
        const rowPlace = table.rowRange(row);
        expect(rowPlace.start, JSON.stringify(text)).toBe(at);
        for (let column = 0; column < table.cellsInRow(row); column++) {
          if (column > 0) {
            expect(text[at]).toBe(',');
          }
          const { start, end } = table.range(row, column);
          expect(start, JSON.stringify(text)).toBe(column === 0 ? at : at + 1);
          expect(end).toBeGreaterThanOrEqual(start);
          at = end;
        }
        expect(rowPlace.end).toBe(at);
        const lineEnd = /^(?:\r?\n)?/.exec(text.slice(at))?.[0] ?? '';
        expect(lineEnd !== '' || at === text.length, JSON.stringify(text)).toBe(true);
        at += lineEnd.length;
      }
      expect(at, JSON.stringify(text)).toBe(text.length);
    }
  });

  it('reads more cells than the first block of places holds', () => {
    const table = parseCsv('a,b,c\n'.repeat(5000), ',');
    expect(table.rowCount).toBe(5000);
    expect(table.value(4999, 2)).toBe('c');
    expect(table.range(4999, 2)).toEqual({ start: 29998, end: 29999 });
  });
});

describe('findDelimiter', () => {
  it('is clear when only one delimiter fits', () => {
    expect(findDelimiter('a;b\n1;2')).toEqual({ delimiter: ';', isClear: true });
    expect(findDelimiter('a;b\n1,5;2')).toEqual({ delimiter: ';', isClear: true });
    expect(findDelimiter('a\tb\r\n1\t2\r\n')).toEqual({ delimiter: '\t', isClear: true });
    expect(findDelimiter('a|b\n"1|x"|2')).toEqual({ delimiter: '|', isClear: true });
    expect(findDelimiter('"a";"b"\n"1,2";"3"')).toEqual({ delimiter: ';', isClear: true });
  });

  it('takes the comma when the text has no delimiter', () => {
    expect(findDelimiter('name\nAnna')).toEqual({ delimiter: ',', isClear: true });
    expect(findDelimiter('')).toEqual({ delimiter: ',', isClear: true });
  });

  it('takes the most columns of row 0 when it is not clear', () => {
    expect(findDelimiter('1,5;2,5\n3,5;4,5')).toEqual({ delimiter: ',', isClear: false });
    expect(findDelimiter('a;b;c,d\n1;2;3,4')).toEqual({ delimiter: ';', isClear: false });
  });

  it('is clear when only one delimiter splits row 0, also with uneven rows', () => {
    expect(findDelimiter('a;b;c\n1')).toEqual({ delimiter: ';', isClear: true });
    expect(findDelimiter('a,b\n1;2;3\n4\n')).toEqual({ delimiter: ',', isClear: true });
    expect(findDelimiter(`${'a;b\n'.repeat(199)}x\n`)).toEqual({ delimiter: ';', isClear: true });
    // Row 0 has only one cell.
    expect(findDelimiter('Report\na;b\n').isClear).toBe(false);
  });

  it('prefers a delimiter that fits over one with more columns', () => {
    // ';' and ',' fit; '|' has the most columns in row 0, but its rows are uneven.
    expect(findDelimiter('a;b,c|d|e|f\n1;2,3')).toEqual({ delimiter: ',', isClear: false });
  });

  it('is not clear when another delimiter also splits row 0', () => {
    // A semicolon file with decimal commas and one uneven row.
    expect(findDelimiter('1,5;x\n2,5;y;z\n')).toEqual({ delimiter: ',', isClear: false });
    expect(findDelimiter('1,5;x\n2,5\n3,5;y\n').isClear).toBe(false);
  });

  it('stays clear when only the rows below have another delimiter', () => {
    expect(findDelimiter('a;b\n1,5;2')).toEqual({ delimiter: ';', isClear: true });
    expect(findDelimiter('a,b\nx;y,2')).toEqual({ delimiter: ',', isClear: true });
  });

  it('looks only at the first 200 rows', () => {
    // Both fit there, and the comma wins a tie. With row 200, only the semicolon would fit.
    const rows = 'a;b,c\n'.repeat(200);
    expect(findDelimiter(`${rows}a;b\n`).delimiter).toBe(',');
    expect(findDelimiter(`${'a;b,c\n'.repeat(199)}a;b\n`).delimiter).toBe(';');
  });
});
