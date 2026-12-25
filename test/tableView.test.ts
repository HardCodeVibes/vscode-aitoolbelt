// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it, vi } from 'vitest';

import { csvSource } from '../src/tables/csv/csvSource';
import { type TableEdit } from '../src/tables/csv/edit';
import { type Delimiter, parseCsv } from '../src/tables/csv/parse';
import { MAX_COLUMNS, MAX_COPY_CELLS, MAX_SHOWN_ROWS } from '../src/tables/limits';
import { MAX_SHOWN_TEXT, TABLE_STRINGS } from '../src/tables/protocol';
import { editProblemInSearch, TableTab, TooManyCellsError } from '../src/tables/tableView';
import { editProblemText } from '../src/tables/texts';
import type { Cell, SheetInfo, TableInfo, TableSource } from '../src/tables/types';

const source = (text: string, delimiter: Delimiter = ',') => csvSource(parseCsv(text, delimiter));

const PEOPLE = 'id,city\n1,Berlin\n2,Accra\n3,berlin\n4,Oslo\n';
const tabOf = (text: string, hasHeader = true) => new TableTab(source(text), { hasHeader });
const rowNumbers = async (tab: TableTab) => (await tab.rows(0, 500)).map(({ row }) => row);

/** Sheets of texts. Each search waits until the test answers it. */
class FakeSource implements TableSource {
  readonly info: TableInfo;
  readonly searches: {
    sheet: number;
    text: string;
    hasHeader: boolean;
    signal: AbortSignal | undefined;
    answer: (rows: number[]) => void;
    fail: (error: Error) => void;
  }[] = [];

  constructor(
    private readonly sheets: Record<string, string[][]>,
    info: Partial<TableInfo> = {},
  ) {
    this.info = {
      sheets: Object.entries(sheets).map(([name, rows]): SheetInfo => ({
        name,
        rows: rows.length,
        columns: Math.max(0, ...rows.map((row) => row.length)),
      })),
      hiddenSheets: 0,
      fixedHeader: false,
      ...info,
    };
  }

  rows(sheet: number, rows: readonly number[]): Promise<Cell[][]> {
    const all = Object.values(this.sheets)[sheet] ?? [];
    return Promise.resolve(
      rows.map((row) => (all[row] ?? []).map((text): Cell => ({ text, kind: 'text' }))),
    );
  }

  search(sheet: number, text: string, hasHeader: boolean, signal?: AbortSignal): Promise<number[]> {
    return new Promise((answer, fail) => {
      this.searches.push({ sheet, text, hasHeader, signal, answer, fail });
    });
  }

  dispose(): void {
    // nothing to free
  }
}

describe('csvSource', () => {
  it('keeps the text of numbers', async () => {
    const [cells] = await source('007;1.50;1,5;-3;;x1;1.;TRUE', ';').rows(0, [0]);
    expect(cells).toEqual([
      { text: '007', kind: 'number' },
      { text: '1.50', kind: 'number' },
      { text: '1,5', kind: 'text' },
      { text: '-3', kind: 'number' },
      { text: '', kind: 'empty' },
      { text: 'x1', kind: 'text' },
      { text: '1.', kind: 'text' },
      { text: 'TRUE', kind: 'text' },
    ]);
  });

  it('has one sheet without a name', () => {
    expect(source(PEOPLE).info).toEqual({
      sheets: [{ name: '', rows: 5, columns: 2 }],
      hiddenSheets: 0,
      fixedHeader: false,
    });
  });

  it('gives the asked rows in their order, and no cells for a missing row', async () => {
    const rows = await source('a\nb\nc').rows(0, [2, 0, 9]);
    expect(rows.map((cells) => cells.map(({ text }) => text))).toEqual([['c'], ['a'], []]);
  });

  it('finds text in values, not in the text of the file', async () => {
    const table = source('Name,x\n"say ""Hi""",1\nab,cd\n"a,b",2\nname,3\n');
    const find = (text: string, hasHeader = true) => table.search(0, text, hasHeader);
    expect(await find('SAY "hi"')).toEqual([1]);
    expect(await find('""')).toEqual([]);
    expect(await find('b,c')).toEqual([]);
    expect(await find('A,B')).toEqual([3]);
    expect(await find('name')).toEqual([4]);
    expect(await find('name', false)).toEqual([0, 4]);
  });

  const large = () => source('some text,123\n'.repeat(400_000));

  it('lets other work run during a long search, and during many rows', async () => {
    const work: [string, () => Promise<unknown>][] = [
      ['search', () => large().search(0, 'nothing', true)],
      [
        'rows',
        () =>
          large().rows(
            0,
            Array.from({ length: 400_000 }, (_, row) => row),
          ),
      ],
    ];
    for (const [name, start] of work) {
      let isDone = false;
      const running = start().then(() => {
        isDone = true;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(isDone, name).toBe(false);
      await running;
    }
  });

  it('stops a search by its signal and by dispose', async () => {
    const table = large();
    const stop = new AbortController();
    const search = table.search(0, 'nothing', true, stop.signal);
    stop.abort();
    await expect(search).rejects.toThrow('aborted');

    const other = table.search(0, 'nothing', true);
    table.dispose();
    await expect(other).rejects.toThrow();
    await expect(table.rows(0, [0])).rejects.toThrow();
  });
});

describe('TableTab', () => {
  it('never has the header in the rows', async () => {
    const tab = tabOf(PEOPLE);
    expect(await rowNumbers(tab)).toEqual([1, 2, 3, 4]);
    expect(await tab.content()).toEqual({
      version: tab.version,
      sheets: [''],
      sheet: 0,
      hiddenSheets: 0,
      header: [
        { text: 'id', kind: 'text' },
        { text: 'city', kind: 'text' },
      ],
      canToggleHeader: true,
      columns: 2,
      shownRows: 4,
      totalRows: 4,
      search: '',
      widthHints: [2, 6],
    });
  });

  it('shows row 0 without the header', async () => {
    const tab = tabOf(PEOPLE);
    const { version } = tab;
    await tab.setHeader(false);
    expect(tab.version).toBeGreaterThan(version);
    expect(await rowNumbers(tab)).toEqual([0, 1, 2, 3, 4]);
    expect(await tab.content()).toMatchObject({ header: undefined, shownRows: 5, totalRows: 5 });
  });

  it('shows only the rows of a search', async () => {
    const tab = tabOf(PEOPLE);
    const { version } = tab;
    await tab.setSearch('BERLIN');
    expect(tab.version).toBeGreaterThan(version);
    expect(await rowNumbers(tab)).toEqual([1, 3]);
    expect(await tab.content()).toMatchObject({ search: 'BERLIN', shownRows: 2, totalRows: 4 });
    await tab.setSearch('');
    expect(await rowNumbers(tab)).toEqual([1, 2, 3, 4]);
  });

  it('searches again when the header changes', async () => {
    const tab = tabOf(PEOPLE);
    await tab.setSearch('i');
    expect(await rowNumbers(tab)).toEqual([1, 3]);
    await tab.setHeader(false);
    expect(await rowNumbers(tab)).toEqual([0, 1, 3]);
  });

  it('gives only the asked places, at most 500', async () => {
    const tab = tabOf('n\n'.repeat(2000));
    const numbers = async (from: number, to: number) =>
      (await tab.rows(from, to)).map(({ row }) => row);
    expect(await numbers(2, 4)).toEqual([3, 4]);
    expect(await numbers(1998, 2100)).toEqual([1999]);
    expect(await numbers(5000, 5010)).toEqual([]);
    expect(await numbers(0, 2000)).toHaveLength(500);
  });

  it('gives fewer rows of a very wide table, but at least one', async () => {
    // At most 50,000 cells.
    const wide = `${','.repeat(9_999)}\n`;
    expect(await tabOf(wide.repeat(20)).rows(0, 20)).toHaveLength(5);
    expect(await tabOf(`${','.repeat(60_000)}\n`.repeat(3)).rows(0, 2)).toHaveLength(1);
  });

  it('cuts long texts, and gives the whole text of a cell', async () => {
    const long = 'line\r\n'.repeat(5000 / 4);
    const tab = tabOf(`a,b\n"${long}",x\n`);
    const [row] = await tab.rows(0, 1);
    expect(row?.cells).toEqual([
      { text: long.slice(0, MAX_SHOWN_TEXT), kind: 'text', isCut: true },
      { text: 'x', kind: 'text' },
    ]);
    expect(await tab.cellText(1, 0)).toBe(long);
    expect(await tab.cellText(0, 1)).toBe('b');
    expect(await tab.cellText(7, 7)).toBe('');
  });

  it('does not cut a character in two', async () => {
    const [row] = await tabOf(`a\nx${'😀'.repeat(MAX_SHOWN_TEXT)}`).rows(0, 1);
    expect(row?.cells[0]?.text).toBe(`x${'😀'.repeat(MAX_SHOWN_TEXT / 2 - 1)}`);
  });

  it('marks changed cells, also in the header', async () => {
    const tab = tabOf(PEOPLE);
    const marks = { count: 2, cells: new Set(['0,1', '2,0']) };
    expect((await tab.content(marks)).header?.map(({ isChanged }) => isChanged)).toEqual([
      undefined,
      true,
    ]);
    const rows = await tab.rows(0, 2, marks);
    expect(rows.map(({ cells }) => cells.map(({ isChanged }) => isChanged))).toEqual([
      [undefined, undefined],
      [true, undefined],
    ]);
  });

  it('copies only the shown rows', async () => {
    const tab = tabOf(PEOPLE);
    expect(await tab.copyText(1, 3, 0, 2)).toBe('2\tAccra\n3\tberlin');
    await tab.setSearch('berlin');
    expect(await tab.copyText(0, 4, 0, 2)).toBe('1\tBerlin\n3\tberlin');
    expect(await tab.copyText(0, 1, 1, 9)).toBe('Berlin');
  });

  it('copies whole texts, and fills short rows', async () => {
    const long = 'x'.repeat(5000);
    expect(await tabOf(`a,b\n${long}\n1,2`).copyText(0, 2, 0, 2)).toBe(`${long}\t\n1\t2`);
  });

  it('copies more rows than one part has', async () => {
    const wide = (row: number) => `${String(row)}${','.repeat(99_999)}\n`;
    const tab = tabOf(Array.from({ length: 14 }, (_, row) => wide(row)).join(''));
    expect(await tab.copyText(0, 13, 0, 1)).toBe(
      Array.from({ length: 13 }, (_, row) => String(row + 1)).join('\n'),
    );
  });

  const bigSheet = (rows: number, columns: number) =>
    new FakeSource({}, { sheets: [{ name: 'Big', rows, columns }] });

  it('refuses to copy too many cells before it reads a row', async () => {
    // Like a sheet with one value in XFD1048576.
    const big = bigSheet(MAX_SHOWN_ROWS, MAX_COLUMNS);
    const read = vi.spyOn(big, 'rows');
    const tab = new TableTab(big, { hasHeader: false });
    await expect(tab.copyText(0, MAX_SHOWN_ROWS, 0, MAX_COLUMNS)).rejects.toThrow(
      TooManyCellsError,
    );
    await expect(tab.copyText(0, MAX_COPY_CELLS / 2 + 1, 5, 2)).rejects.toThrow(TooManyCellsError);
    expect(read).not.toHaveBeenCalled();
  });

  it('counts only the cells that are there for the limit of a copy', async () => {
    const tab = new TableTab(bigSheet(10, 2), { hasHeader: false });
    expect(await tab.copyText(0, MAX_SHOWN_ROWS, 1, MAX_COLUMNS)).toBe('\n'.repeat(10));
    const full = new TableTab(bigSheet(MAX_COPY_CELLS, 1), { hasHeader: false });
    expect(await full.copyText(0, MAX_COPY_CELLS, 0, 1)).toHaveLength(MAX_COPY_CELLS);
  });

  it('gives width hints of the first 100 rows, at most 40', async () => {
    const rows = ['a,b,c', ...Array.from({ length: 99 }, () => '123,,'), '123456789,,'];
    rows[5] = `1,${'x'.repeat(90)},`;
    const tab = tabOf(rows.join('\n'));
    expect((await tab.content()).widthHints).toEqual([3, 40, 1]);
    await tab.setSearch('123456789');
    expect((await tab.content()).widthHints).toEqual([3, 40, 1]);
  });

  it('works for an empty table', async () => {
    const tab = tabOf('');
    expect(await tab.rows(0, 10)).toEqual([]);
    expect(await tab.content()).toMatchObject({
      header: undefined,
      canToggleHeader: false,
      columns: 0,
      shownRows: 0,
      totalRows: 0,
      widthHints: [],
    });
  });

  it('cannot turn off the names of a Parquet file', async () => {
    const parquet = new FakeSource({ '': [['n'], ['1']] }, { fixedHeader: true, totalRows: 9 });
    const tab = new TableTab(parquet, { hasHeader: false });
    const { version } = tab;
    await tab.setHeader(false);
    expect(tab.version).toBe(version);
    expect(await rowNumbers(tab)).toEqual([1]);
    expect(await tab.content()).toMatchObject({ canToggleHeader: false, totalRows: 1 });
  });

  it('changes the sheet and keeps the search', async () => {
    const book = new FakeSource(
      { A: [['h'], ['1']], B: [['h'], ['2'], ['3']] },
      { hiddenSheets: 1 },
    );
    const tab = new TableTab(book, { hasHeader: true });
    const { version } = tab;
    await tab.setSheet(1);
    expect(tab.version).toBeGreaterThan(version);
    expect(await tab.content()).toMatchObject({
      sheets: ['A', 'B'],
      sheet: 1,
      hiddenSheets: 1,
      shownRows: 2,
    });
    const searching = tab.setSearch('3');
    book.searches[0]?.answer([2]);
    await searching;
    const changing = tab.setSheet(0);
    expect(book.searches[1]).toMatchObject({ sheet: 0, text: '3', hasHeader: true });
    book.searches[1]?.answer([]);
    await changing;
    expect(await tab.content()).toMatchObject({ sheet: 0, search: '3', shownRows: 0 });
  });

  it('does nothing for a missing sheet and for the same value', async () => {
    const tab = tabOf(PEOPLE);
    const { version } = tab;
    await tab.setSheet(1);
    await tab.setSheet(0);
    await tab.setSearch('');
    await tab.setHeader(true);
    expect(tab.version).toBe(version);
  });

  it('does not replace a newer search with a slow old one', async () => {
    const slow = new FakeSource({ A: [['h'], ['1'], ['2']] });
    const tab = new TableTab(slow, { hasHeader: true });
    const first = tab.setSearch('1');
    const second = tab.setSearch('2');
    expect(slow.searches[0]?.signal?.aborted).toBe(true);
    expect(slow.searches[1]?.signal?.aborted).toBe(false);
    slow.searches[1]?.answer([2]);
    await second;
    const { version } = tab;
    slow.searches[0]?.answer([1]);
    await first;
    expect(tab.version).toBe(version);
    expect(tab.search).toBe('2');
    expect(await rowNumbers(tab)).toEqual([2]);
  });

  it('stops a search when the search ends, and ignores its error', async () => {
    const slow = new FakeSource({ A: [['h'], ['1']] });
    const tab = new TableTab(slow, { hasHeader: true });
    const search = tab.setSearch('1');
    await tab.setSearch('');
    expect(slow.searches[0]?.signal?.aborted).toBe(true);
    slow.searches[0]?.fail(new Error('aborted'));
    await search;
    expect(await rowNumbers(tab)).toEqual([1]);
  });

  it('shows the old rows until the search is done', async () => {
    const slow = new FakeSource({ A: [['h'], ['1'], ['2']] });
    const tab = new TableTab(slow, { hasHeader: true });
    const { version } = tab;
    const search = tab.setSearch('2');
    expect([tab.version, tab.search]).toEqual([version, '']);
    expect(await rowNumbers(tab)).toEqual([1, 2]);
    slow.searches[0]?.answer([2]);
    await search;
    expect(tab.search).toBe('2');
  });

  it('keeps a change of the header that comes during a search', async () => {
    const slow = new FakeSource({ A: [['h'], ['1']] });
    const tab = new TableTab(slow, { hasHeader: true });
    const search = tab.setSearch('h');
    const header = tab.setHeader(false);
    expect(slow.searches[1]).toMatchObject({ text: 'h', hasHeader: false });
    slow.searches[0]?.answer([]);
    slow.searches[1]?.answer([0]);
    await Promise.all([search, header]);
    expect(await rowNumbers(tab)).toEqual([0]);
  });

  it('gives the error of a failed search and stays as it was', async () => {
    const slow = new FakeSource({ A: [['h'], ['1']] });
    const tab = new TableTab(slow, { hasHeader: true });
    const { version } = tab;
    const search = tab.setSearch('1');
    slow.searches[0]?.fail(new Error('broken'));
    await expect(search).rejects.toThrow('broken');
    expect([tab.version, tab.search]).toEqual([version, '']);
    await tab.setSearch('');
    const again = tab.setSearch('1');
    slow.searches[1]?.answer([1]);
    await again;
    expect(tab.search).toBe('1');
  });

  it('keeps the sheet, search and header with a new source, and the version goes up', async () => {
    const tab = new TableTab(new FakeSource({ A: [['a']], B: [['b'], ['1']] }), {
      hasHeader: true,
    });
    await tab.setSheet(1);
    await tab.setHeader(false);
    const { version } = tab;
    const next = new FakeSource({ New: [['n']], A: [['a']], B: [['b'], ['1'], ['2']] });
    await tab.setSource(next);
    expect(tab.version).toBeGreaterThan(version);
    expect(await tab.content()).toMatchObject({ sheet: 2, header: undefined, totalRows: 3 });

    await tab.setSource(new FakeSource({ X: [['x']], Y: [['y']], Z: [['z']] }));
    expect(tab.sheet).toBe(2); // the name is gone, the place is there
    await tab.setSource(new FakeSource({ X: [['x']] }));
    expect(tab.sheet).toBe(0);

    const csv = tabOf(PEOPLE);
    await csv.setSearch('oslo');
    const before = csv.version;
    await csv.setSource(source('id,city\n1,Oslo\n2,Rome\n3,Oslo\n'));
    expect(csv.version).toBeGreaterThan(before);
    expect(csv.search).toBe('oslo');
    expect(await rowNumbers(csv)).toEqual([1, 3]);
  });
});

describe('TableTab.source', () => {
  it('is the source of the shown version, also while a new one waits for its search', async () => {
    const old = new FakeSource({ A: [['h'], ['1']] });
    const tab = new TableTab(old, { hasHeader: true });
    const search = tab.setSearch('1');
    old.searches[0]?.answer([1]);
    await search;
    const { version } = tab;

    const next = new FakeSource({ A: [['h'], ['2'], ['1']] });
    const change = tab.setSource(next);
    expect(tab.source).toBe(old);
    expect(tab.version).toBe(version);
    next.searches[0]?.answer([2]);
    await change;
    expect(tab.source).toBe(next);
    expect(tab.version).toBeGreaterThan(version);
  });

  it('stays the old one when the new one fails', async () => {
    const old = new FakeSource({ A: [['h'], ['1']] });
    const tab = new TableTab(old, { hasHeader: true });
    const search = tab.setSearch('1');
    old.searches[0]?.answer([1]);
    await search;
    const next = new FakeSource({ A: [['h']] });
    const change = tab.setSource(next);
    next.searches[0]?.fail(new Error('broken'));
    await expect(change).rejects.toThrow('broken');
    expect(tab.source).toBe(old);
  });
});

describe('editProblemInSearch', () => {
  const oneRow: TableEdit[] = [
    { kind: 'setCells', row: 1, column: 0, values: [['a', 'b']] },
    { kind: 'deleteRows', from: 1, count: 1 },
    { kind: 'insertColumn', at: 0, name: '' },
    { kind: 'deleteColumns', from: 0, count: 3 },
  ];
  const moreRows: TableEdit[] = [
    { kind: 'setCells', row: 1, column: 0, values: [['a'], ['b']] },
    { kind: 'deleteRows', from: 1, count: 2 },
  ];
  const otherPlaces: TableEdit[] = [
    { kind: 'insertRow', at: 1 },
    { kind: 'moveRow', from: 1, to: 2 },
  ];

  it('allows edits of one row and of columns', () => {
    for (const edit of oneRow) {
      expect(editProblemInSearch(edit, 'x'), edit.kind).toBeUndefined();
    }
  });

  it('refuses more rows, new rows and moved rows', () => {
    for (const edit of moreRows) {
      const problem = editProblemInSearch(edit, 'x');
      expect(problem, edit.kind).toBe('rowsInSearch');
    }
    for (const edit of otherPlaces) {
      const problem = editProblemInSearch(edit, 'x');
      expect(problem, edit.kind).toBe('moveInSearch');
    }
  });

  it('has the same texts as the view', () => {
    const l10n = { t: (text: string) => text };
    for (const [problem, text] of [
      ['rowsInSearch', 'End the search to change more than one row.'],
      ['moveInSearch', 'End the search to insert or move rows.'],
    ] as const) {
      expect(editProblemText(l10n, problem)).toBe(text);
      expect(TABLE_STRINGS).toContain(text);
    }
  });

  it('allows everything without a search', () => {
    for (const edit of [...oneRow, ...moreRows, ...otherPlaces]) {
      expect(editProblemInSearch(edit, ''), edit.kind).toBeUndefined();
    }
  });
});
