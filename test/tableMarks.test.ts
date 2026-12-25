// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { planEdit, type TableEdit } from '../src/tables/csv/edit';
import { ChangeMarks } from '../src/tables/csv/marks';
import { type Delimiter, parseCsv } from '../src/tables/csv/parse';

function set(row: number, column: number, ...values: string[][]): TableEdit {
  const block = values.length > 0 ? values : [['x']];
  return { kind: 'setCells', row, column, values: block };
}

/** Marks of a saved text. "edit" changes the text like the editor does and records it. */
function editor(saved: string, delimiter: Delimiter = ',') {
  const marks = new ChangeMarks(saved);
  const edit = (before: string, change: TableEdit): string => {
    const table = parseCsv(before, delimiter);
    const plan = planEdit(table, change);
    if (!plan.ok) {
      throw new Error(plan.problem);
    }
    marks.record(before, plan.newText, change, table.columnCount, delimiter);
    return plan.newText;
  };
  const cells = (text: string) => [...(marks.at(text)?.cells ?? [])].sort();
  return { marks, edit, cells };
}

/** Marks in the cells 1,0 and 2,1 of a table with 3 columns and 4 rows. */
function marked() {
  const { marks, edit, cells } = editor('a,b,c\n1,2,3\n4,5,6\n7,8,9\n');
  const first = edit('a,b,c\n1,2,3\n4,5,6\n7,8,9\n', set(1, 0));
  const text = edit(first, set(2, 1));
  return { marks, edit, cells, text };
}

describe('ChangeMarks', () => {
  it('keeps the marks of each text', () => {
    const marks = new ChangeMarks('a,b\n1,2\n');
    marks.record('a,b\n1,2\n', 'a,b\n9,2\n', set(1, 0, ['9']), 2, ',');
    expect(marks.at('a,b\n9,2\n')).toEqual({ count: 1, cells: new Set(['1,0']) });
    marks.record('a,b\n9,2\n', 'a,b\n,\n9,2\n', { kind: 'insertRow', at: 1 }, 2, ',');
    expect(marks.at('a,b\n,\n9,2\n')).toEqual({
      count: 2,
      cells: new Set(['1,0', '1,1', '2,0']),
    });
    expect(marks.at('a,b\n9,2\n')?.count).toBe(1); // undo
    expect(marks.at('a,b\n1,2\n')).toEqual({ count: 0, cells: new Set() });
    expect(marks.at('typed in the text editor')).toBeUndefined();
    marks.saved('a,b\n9,2\n');
    expect(marks.at('a,b\n9,2\n')?.count).toBe(0);
    expect(marks.at('a,b\n1,2\n')).toBeUndefined();
  });

  it('marks only the cells of a block that changed', () => {
    const { marks, edit, cells } = editor('a,b\n1,2\n3,4\n');
    const text = edit('a,b\n1,2\n3,4\n', set(1, 0, ['1', 'x'], ['y', '4']));
    expect(cells(text)).toEqual(['1,1', '2,0']);
    expect(marks.at(text)?.count).toBe(1);
  });

  it('does not mark a cell with only another kind of line end', () => {
    const { edit, cells } = editor('a,b\r\n"1\r\n2",3\r\n');
    const text = edit('a,b\r\n"1\r\n2",3\r\n', set(1, 0, ['1\n2', '4']));
    expect(cells(text)).toEqual(['1,1']);
  });

  it('marks all cells of added rows, also the empty ones', () => {
    const { edit, cells } = editor('a,b,c\n1,2,3\n');
    const text = edit('a,b,c\n1,2,3\n', set(1, 1, ['2'], ['x'], ['']));
    expect(cells(text)).toEqual(['2,0', '2,1', '2,2', '3,0', '3,1', '3,2']);
  });

  it('reads the values with the delimiter of the table', () => {
    const { edit, cells } = editor('a;b\n1,0;2\n', ';');
    const text = edit('a;b\n1,0;2\n', set(1, 0, ['1,0', '3']));
    expect(cells(text)).toEqual(['1,1']);
  });

  it.each<[string, TableEdit, string[]]>([
    ['a row above', { kind: 'deleteRows', from: 0, count: 1 }, ['0,0', '1,1']],
    ['a marked row', { kind: 'deleteRows', from: 1, count: 1 }, ['1,1']],
    ['all marked rows', { kind: 'deleteRows', from: 1, count: 2 }, []],
    ['a row below', { kind: 'deleteRows', from: 3, count: 1 }, ['1,0', '2,1']],
  ])('moves the marks when it deletes %s', (_, change, expected) => {
    const { marks, edit, cells, text } = marked();
    const after = edit(text, change);
    expect(cells(after)).toEqual(expected);
    expect(marks.at(after)?.count).toBe(3);
  });

  it.each<[number, number, string[]]>([
    [1, 3, ['1,1', '3,0']],
    [3, 0, ['2,0', '3,1']],
    [2, 1, ['1,1', '2,0']],
    [3, 2, ['1,0', '3,1']],
  ])('moves the marks with a row from %i to %i', (from, to, expected) => {
    const { marks, edit, cells, text } = marked();
    const after = edit(text, { kind: 'moveRow', from, to });
    expect(cells(after)).toEqual(expected);
    expect(marks.at(after)?.count).toBe(3);
  });

  it('marks a new column and moves the marks behind it', () => {
    const { edit, cells, text } = marked();
    const after = edit(text, { kind: 'insertColumn', at: 1, name: 'n' });
    expect(cells(after)).toEqual(['0,1', '1,0', '1,1', '2,1', '2,2', '3,1']);
  });

  it.each<[number, number, string[]]>([
    [0, 1, ['2,0']],
    [1, 1, ['1,0']],
    [2, 1, ['1,0', '2,1']],
    [0, 2, []],
  ])('moves the marks when it deletes columns from %i, count %i', (from, count, expected) => {
    const { marks, edit, cells, text } = marked();
    const after = edit(text, { kind: 'deleteColumns', from, count });
    expect(cells(after)).toEqual(expected);
    expect(marks.at(after)?.count).toBe(3);
  });

  it('records nothing after a text that it does not know', () => {
    const marks = new ChangeMarks('a\n1\n');
    marks.record('a\n2\n', 'a\n3\n', set(1, 0, ['3']), 1, ',');
    expect(marks.at('a\n3\n')).toBeUndefined();
  });

  it('has no changes for the saved text, also after an edit that gives it again', () => {
    const { marks, edit, cells } = editor('a\n1\n');
    const changed = edit('a\n1\n', set(1, 0, ['2']));
    const back = edit(changed, set(1, 0, ['1']));
    expect(marks.at(back)).toEqual({ count: 0, cells: new Set() });
    expect(cells(changed)).toEqual(['1,0']);
  });

  it('does nothing when the text stays the same', () => {
    const { marks, edit } = editor('a\n1\n');
    const changed = edit('a\n1\n', set(1, 0, ['2']));
    marks.record(changed, changed, { kind: 'insertRow', at: 1 }, 1, ',');
    expect(marks.at(changed)).toEqual({ count: 1, cells: new Set(['1,0']) });
  });

  /** Records an inserted row behind "before". It adds "columns" marks to those before. */
  function addRow(marks: ChangeMarks, before: string, after: string, columns: number): void {
    marks.record(before, after, { kind: 'insertRow', at: 0 }, columns, ',');
  }

  it('removes the oldest texts when there are too many marks in all', () => {
    const marks = new ChangeMarks('0', { maxStoredMarks: 12 });
    addRow(marks, '0', '1', 2);
    addRow(marks, '1', '2', 2);
    addRow(marks, '2', '3', 2);
    // 2 + 4 + 6 marks are just allowed.
    expect(marks.at('1')?.cells.size).toBe(2);
    addRow(marks, '3', '4', 2);
    // 6 + 8 marks are too many, so only the newest text stays.
    expect(marks.at('1')).toBeUndefined();
    expect(marks.at('2')).toBeUndefined();
    expect(marks.at('3')).toBeUndefined();
    expect(marks.at('4')?.cells.size).toBe(8);
    expect(marks.at('0')?.count).toBe(0);
  });

  it('keeps the newest text, also when it alone has too many marks', () => {
    const marks = new ChangeMarks('0', { maxStoredMarks: 3 });
    addRow(marks, '0', '1', 2);
    addRow(marks, '1', '2', 5);
    expect(marks.at('1')).toBeUndefined();
    expect(marks.at('2')?.cells.size).toBe(7);
    addRow(marks, '2', '3', 1);
    expect(marks.at('2')).toBeUndefined();
    expect(marks.at('3')?.count).toBe(3);
  });

  it('counts a text once when it is made again, and none after a save', () => {
    const marks = new ChangeMarks('0', { maxStoredMarks: 6 });
    addRow(marks, '0', '1', 2);
    addRow(marks, '0', '2', 2);
    addRow(marks, '0', '1', 2);
    addRow(marks, '0', '3', 2);
    expect(marks.at('1')).toBeDefined();
    expect(marks.at('2')).toBeDefined();
    marks.saved('3');
    addRow(marks, '3', '4', 3);
    addRow(marks, '3', '5', 3);
    expect(marks.at('4')).toBeDefined();
  });

  it('allows 2,000,000 marks in all', () => {
    const marks = new ChangeMarks('0');
    addRow(marks, '0', '1', 1_000_000);
    addRow(marks, '0', '2', 1_000_000);
    expect(marks.at('1')).toBeDefined();
    addRow(marks, '0', '3', 1);
    expect(marks.at('1')).toBeUndefined();
    expect(marks.at('2')).toBeDefined();
  });

  it('keeps the newest 1,000 texts and the saved text', () => {
    const marks = new ChangeMarks('0');
    for (let index = 1; index <= 1001; index++) {
      const change: TableEdit = { kind: 'deleteRows', from: 0, count: 1 };
      marks.record(String(index - 1), String(index), change, 1, ',');
    }
    expect(marks.at('1')).toBeUndefined();
    expect(marks.at('2')?.count).toBe(2);
    expect(marks.at('1001')?.count).toBe(1001);
    expect(marks.at('0')?.count).toBe(0);
  });
});
