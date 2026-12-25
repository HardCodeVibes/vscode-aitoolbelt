// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { joinChanges, planEdit, type TableEdit, type TextChange } from '../src/tables/csv/edit';
import { type CsvTable, type Delimiter, type LineEnd, parseCsv } from '../src/tables/csv/parse';

/** The new text, or the problem. */
function run(text: string, edit: TableEdit, delimiter: Delimiter = ','): string {
  const plan = planEdit(parseCsv(text, delimiter), edit);
  return plan.ok ? plan.newText : plan.problem;
}

function set(row: number, column: number, value: string): TableEdit {
  return { kind: 'setCells', row, column, values: [[value]] };
}

function valuesOf(table: CsvTable): string[][] {
  return Array.from({ length: table.rowCount }, (_, row) =>
    Array.from({ length: table.cellsInRow(row) }, (_, column) => table.value(row, column)),
  );
}

/** Puts the changes into the text, and checks that they are sorted and do not touch. */
function apply(text: string, changes: readonly TextChange[]): string {
  let result = '';
  let at = 0;
  for (const [index, { start, end, text: added }] of changes.entries()) {
    expect(end).toBeGreaterThanOrEqual(start);
    expect(start).toBeGreaterThan(index === 0 ? -1 : at);
    result += text.slice(at, start) + added;
    at = end;
  }
  return result + text.slice(at);
}

/** Whole numbers from 0 to below the limit, always the same for a seed. */
function randomNumbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % below;
  };
}

describe('planEdit: setCells', () => {
  it('replaces only the cell', () => {
    expect(run('a,b\n"1", 2\n', set(1, 1, 'x'))).toBe('a,b\n"1",x\n');
    expect(planEdit(parseCsv('a,b\n1,2\n', ','), set(1, 0, 'x'))).toEqual({
      ok: true,
      changes: [{ start: 4, end: 5, text: 'x' }],
      newText: 'a,b\nx,2\n',
    });
  });

  it('writes quotes when the old cell has them or the value needs them', () => {
    expect(run('a,b\n"1",2\n', set(1, 0, '9'))).toBe('a,b\n"9",2\n');
    expect(run('a,b\n1,2\n', set(1, 0, 'x,"y"'))).toBe('a,b\n"x,""y""",2\n');
    expect(run('a;b\n1;2\n', set(1, 0, 'x,y'), ';')).toBe('a;b\nx,y;2\n');
  });

  it('writes the line end of the file into a cell', () => {
    for (const value of ['x\ny', 'x\r\ny', 'x\ry']) {
      expect(run('a,b\r\n1,2', set(1, 0, value))).toBe('a,b\r\n"x\r\ny",2');
      expect(run('a,b\n1,2', set(1, 0, value))).toBe('a,b\n"x\ny",2');
    }
  });

  it('keeps an empty row of a table with one column', () => {
    expect(run('a\nb', set(1, 0, ''))).toBe('a\n""');
  });

  it('adds rows below the last row', () => {
    expect(run('a,b\n1,2', set(2, 0, 'x'))).toBe('a,b\n1,2\nx,');
    expect(run('a,b\n1,2\n', set(2, 1, 'x'))).toBe('a,b\n1,2\n,x\n');
    expect(run('a\n1', set(2, 0, ''))).toBe('a\n1\n""');
  });

  it('makes one change of the last cell and a new row that touch', () => {
    const edit: TableEdit = { kind: 'setCells', row: 1, column: 1, values: [['x'], ['y']] };
    expect(planEdit(parseCsv('a,b\r\n1,', ','), edit)).toEqual({
      ok: true,
      changes: [{ start: 7, end: 7, text: 'x\r\n,y' }],
      newText: 'a,b\r\n1,x\r\n,y',
    });
  });

  it('leaves cells alone that a short row of the block does not have', () => {
    const edit: TableEdit = {
      kind: 'setCells',
      row: 0,
      column: 0,
      values: [['x'], [], ['y', 'z']],
    };
    expect(run('a,b\n1,2\n3,4', edit)).toBe('x,b\n1,2\ny,z');
  });

  it('changes nothing when the cell has the value', () => {
    expect(planEdit(parseCsv('a,b\n', ','), set(0, 0, 'a'))).toMatchObject({
      ok: true,
      changes: [],
      newText: 'a,b\n',
    });
    // The cell editor of a browser gives '\n' for each line end.
    const lines = parseCsv('a,b\r\n"x\r\ny",2', ',');
    expect(planEdit(lines, set(1, 0, 'x\ny'))).toMatchObject({ ok: true, changes: [] });
    const block: TableEdit = { kind: 'setCells', row: 0, column: 0, values: [] };
    expect(planEdit(lines, block)).toMatchObject({ ok: true, changes: [] });
  });

  it('never adds columns', () => {
    const values = [['x', 'y']];
    expect(run('a,b\n1,2', { kind: 'setCells', row: 1, column: 1, values })).toBe('tooManyColumns');
    expect(run('a,b\n1,2', { kind: 'setCells', row: 2, column: 1, values })).toBe('tooManyColumns');
  });

  it('takes a very long block', () => {
    const values = Array.from({ length: 200_000 }, () => ['x']);
    const newText = run('a\n1\n', { kind: 'setCells', row: 1, column: 0, values });
    expect(newText).toBe('a\n' + 'x\n'.repeat(200_000));
  });
});

describe('planEdit: rows', () => {
  it('inserts a row', () => {
    expect(run('a,b\n1,2', { kind: 'insertRow', at: 1 })).toBe('a,b\n,\n1,2');
    expect(run('a,b\n1,2', { kind: 'insertRow', at: 0 })).toBe(',\na,b\n1,2');
    expect(run('a,b\n1,2', { kind: 'insertRow', at: 2 })).toBe('a,b\n1,2\n,');
    expect(run('a,b\r\n1,2\r\n', { kind: 'insertRow', at: 2 })).toBe('a,b\r\n1,2\r\n,\r\n');
    expect(run('a\n1', { kind: 'insertRow', at: 1 })).toBe('a\n""\n1');
  });

  it('deletes rows', () => {
    expect(run('a,b\n1,2\n3,4', { kind: 'deleteRows', from: 2, count: 1 })).toBe('a,b\n1,2');
    expect(run('a,b\n1,2\n3,4\n', { kind: 'deleteRows', from: 1, count: 2 })).toBe('a,b\n');
    expect(run('a,b\n1,2\n3,4', { kind: 'deleteRows', from: 0, count: 2 })).toBe('3,4');
    expect(run('a,b', { kind: 'deleteRows', from: 0, count: 1 })).toBe('lastRow');
  });

  it('moves a row and leaves a missing last line end missing', () => {
    expect(run('a\n1\n2', { kind: 'moveRow', from: 2, to: 1 })).toBe('a\n2\n1');
    expect(run('a\n1\n2\n3', { kind: 'moveRow', from: 0, to: 3 })).toBe('1\n2\n3\na');
    expect(run('a\r\n1\r\n2\r\n', { kind: 'moveRow', from: 0, to: 1 })).toBe('1\r\na\r\n2\r\n');
    expect(planEdit(parseCsv('a\n1\n', ','), { kind: 'moveRow', from: 1, to: 1 })).toMatchObject({
      ok: true,
      changes: [],
    });
  });

  it('changes only two places when a row moves far', () => {
    const table = parseCsv('a\nb\nc\nd\ne\n', ',');
    expect(planEdit(table, { kind: 'moveRow', from: 0, to: 3 })).toMatchObject({
      changes: [
        { start: 0, end: 2, text: '' },
        { start: 7, end: 7, text: '\na' },
      ],
    });
  });

  it('keeps an empty row that becomes the last one', () => {
    expect(run('a\n\nb', { kind: 'deleteRows', from: 2, count: 1 })).toBe('a\n""');
    expect(run('a\n\nb', { kind: 'moveRow', from: 1, to: 2 })).toBe('a\nb\n""');
    expect(run('a\n\nb', { kind: 'moveRow', from: 2, to: 1 })).toBe('a\nb\n""');
    expect(run('a\n\nb', { kind: 'moveRow', from: 2, to: 0 })).toBe('b\na\n""');
    // With a last line end, the row is safe as it is.
    expect(run('a\n\nb\n', { kind: 'deleteRows', from: 2, count: 1 })).toBe('a\n\n');
  });
});

describe('planEdit: columns', () => {
  it('inserts a column', () => {
    expect(run('a,b\n1,2', { kind: 'insertColumn', at: 2, name: 'c' })).toBe('a,b,c\n1,2,');
    expect(run('a,b\n1,2', { kind: 'insertColumn', at: 0, name: 'x,y' })).toBe('"x,y",a,b\n,1,2');
    expect(run('a\r\n\r\n', { kind: 'insertColumn', at: 1, name: 'l\nl' })).toBe(
      'a,"l\r\nl"\r\n,\r\n',
    );
  });

  it('deletes columns', () => {
    expect(run('a,b\n1,2', { kind: 'deleteColumns', from: 0, count: 1 })).toBe('b\n2');
    expect(run('a,b,c\n1,"2",3\n', { kind: 'deleteColumns', from: 1, count: 1 })).toBe(
      'a,c\n1,3\n',
    );
    expect(run('a,b', { kind: 'deleteColumns', from: 0, count: 2 })).toBe('lastColumn');
  });

  it('keeps the empty rows when one column is left', () => {
    expect(run('a,b\n1,', { kind: 'deleteColumns', from: 0, count: 1 })).toBe('b\n""');
    expect(run('a,b\n,2', { kind: 'deleteColumns', from: 1, count: 1 })).toBe('a\n""');
  });
});

describe('planEdit: wrong input', () => {
  const wrongNumbers = [-1, 0.5, NaN, Infinity, -Infinity, 9, 2 ** 53];

  it('refuses numbers that are not in the table', () => {
    const text = 'a,b\n1,2\n';
    for (const wrong of wrongNumbers) {
      const edits: TableEdit[] = [
        set(wrong, 0, 'x'),
        set(0, wrong, 'x'),
        { kind: 'insertRow', at: wrong },
        { kind: 'deleteRows', from: wrong, count: 1 },
        { kind: 'deleteRows', from: 0, count: wrong },
        { kind: 'moveRow', from: wrong, to: 0 },
        { kind: 'moveRow', from: 0, to: wrong },
        { kind: 'insertColumn', at: wrong, name: 'x' },
        { kind: 'deleteColumns', from: wrong, count: 1 },
        { kind: 'deleteColumns', from: 0, count: wrong },
      ];
      for (const edit of edits) {
        expect(run(text, edit), JSON.stringify(edit)).toBe('notInTable');
      }
    }
  });

  it('refuses numbers right behind the table', () => {
    const text = 'a,b\n1,2\n';
    expect(run(text, set(3, 0, 'x'))).toBe('notInTable');
    expect(run(text, set(0, 2, 'x'))).toBe('notInTable');
    expect(run(text, { kind: 'insertRow', at: 3 })).toBe('notInTable');
    expect(run(text, { kind: 'deleteRows', from: 1, count: 2 })).toBe('notInTable');
    expect(run(text, { kind: 'moveRow', from: 0, to: 2 })).toBe('notInTable');
    expect(run(text, { kind: 'insertColumn', at: 3, name: 'x' })).toBe('notInTable');
    expect(run(text, { kind: 'deleteColumns', from: 1, count: 2 })).toBe('notInTable');
  });

  it('refuses tables with uneven rows, bad quotes or no rows', () => {
    for (const text of ['a,b\n1\n', 'a,b\n1,"2', 'a,b\n"1"x,2\n', '']) {
      expect(run(text, set(0, 0, 'x')), text).toBe('notInTable');
      expect(run(text, { kind: 'insertRow', at: 0 }), text).toBe('notInTable');
      expect(run(text, { kind: 'insertColumn', at: 0, name: 'x' }), text).toBe('notInTable');
    }
  });

  it('refuses an edit when the new text does not give the expected table', () => {
    // The lone '\r' at the end would become a part of the line end.
    expect(run('a\nb\r', { kind: 'moveRow', from: 1, to: 0 })).toBe('unexpected');
    expect(run('a\nb\r', { kind: 'insertRow', at: 2 })).toBe('unexpected');
  });
});

describe('planEdit: random tables', () => {
  const VALUES = ['', 'a', '1.50', 'x,y', 'q"q', 'l\nl', ' s ', 'ä日'];

  it('gives the table of a plain array edit', () => {
    const next = randomNumbers(3);
    const pick = <T>(items: readonly T[], other: T): T => items[next(items.length)] ?? other;
    const value = () => pick(VALUES, '');
    const block = (rows: number, columns: number) =>
      Array.from({ length: rows }, () => Array.from({ length: columns }, value));
    const kinds = new Set<string>();

    for (let runNumber = 0; runNumber < 2000; runNumber++) {
      const delimiter = pick<Delimiter>([',', ';', '\t', '|'], ',');
      const lineEnd = pick<LineEnd>(['\n', '\r\n'], '\n');
      const inFile = (text: string) => text.replaceAll('\n', lineEnd);
      const rowCount = 1 + next(8);
      const columnCount = 1 + next(5);
      const rows = block(rowCount, columnCount).map((row) => row.map(inFile));
      const lines = rows.map((row) =>
        row
          .map((cell) =>
            next(4) === 0 || cell.includes(delimiter) || /["\r\n]/.test(cell)
              ? '"' + cell.replaceAll('"', '""') + '"'
              : cell,
          )
          .join(delimiter),
      );
      // Without a last line end, an empty last line is no row.
      const hasFinalEnd = next(2) === 0 || lines.at(-1) === '';
      const text = lines.join(lineEnd) + (hasFinalEnd ? lineEnd : '');
      const table = parseCsv(text, delimiter);
      expect(valuesOf(table), JSON.stringify(text)).toEqual(rows);
      // One row without a line end does not say which one the file has.
      const written = (cell: string) => cell.replaceAll('\n', table.lineEnd);

      const expected = rows.map((row) => [...row]);
      let edit: TableEdit;
      switch (next(6)) {
        case 0: {
          const row = next(rowCount + 1);
          const column = next(columnCount);
          const values = block(1 + next(3), 1 + next(columnCount - column));
          edit = { kind: 'setCells', row, column, values };
          for (const [i, cells] of values.entries()) {
            const target = (expected[row + i] ??= Array.from({ length: columnCount }, () => ''));
            for (const [j, cell] of cells.entries()) {
              // The same text with the other line end is the same value.
              if (target[column + j]?.replaceAll('\r\n', '\n') !== cell) {
                target[column + j] = written(cell);
              }
            }
          }
          break;
        }
        case 1: {
          const at = next(rowCount + 1);
          edit = { kind: 'insertRow', at };
          expected.splice(
            at,
            0,
            Array.from({ length: columnCount }, () => ''),
          );
          break;
        }
        case 2: {
          const from = next(rowCount);
          const count = 1 + next(rowCount - from);
          edit = { kind: 'deleteRows', from, count };
          expected.splice(from, count);
          break;
        }
        case 3: {
          const from = next(rowCount);
          const to = next(rowCount);
          edit = { kind: 'moveRow', from, to };
          expected.splice(to, 0, ...expected.splice(from, 1));
          break;
        }
        case 4: {
          const at = next(columnCount + 1);
          const name = value();
          edit = { kind: 'insertColumn', at, name };
          for (const [i, row] of expected.entries()) {
            row.splice(at, 0, i === 0 ? written(name) : '');
          }
          break;
        }
        default: {
          const from = next(columnCount);
          const count = 1 + next(columnCount - from);
          edit = { kind: 'deleteColumns', from, count };
          for (const row of expected) {
            row.splice(from, count);
          }
        }
      }

      const label = JSON.stringify({ text, edit });
      const plan = planEdit(table, edit);
      if (expected.length === 0) {
        expect(plan, label).toEqual({ ok: false, problem: 'lastRow' });
        continue;
      }
      if (expected[0]?.length === 0) {
        expect(plan, label).toEqual({ ok: false, problem: 'lastColumn' });
        continue;
      }
      if (!plan.ok) {
        expect.fail(plan.problem + ': ' + label);
      }
      kinds.add(edit.kind);
      expect(valuesOf(parseCsv(plan.newText, delimiter)), label).toEqual(expected);
      expect(apply(text, plan.changes), label).toBe(plan.newText);
      expect(/\r?\n$/.test(plan.newText), label).toBe(hasFinalEnd);
      if (edit.kind === 'setCells' && edit.row + edit.values.length <= rowCount) {
        const { row, column, values } = edit;
        const ranges = values.flatMap((cells, i) =>
          cells.map((_, j) => table.range(row + i, column + j)),
        );
        for (const { start, end } of plan.changes) {
          expect(
            ranges.some((range) => range.start <= start && end <= range.end),
            label,
          ).toBe(true);
        }
      }
    }
    expect(kinds.size).toBe(6);
  });
});

describe('joinChanges', () => {
  it('gives the same new text with one change', () => {
    const text = 'a,b\n1,2\n3,4\n';
    const plan = planEdit(parseCsv(text, ','), { kind: 'insertColumn', at: 1, name: 'n' });
    if (!plan.ok) {
      throw new Error(plan.problem);
    }
    const joined = joinChanges(text, plan.newText, plan.changes);
    expect(joined).toHaveLength(1);
    expect(joined[0]?.start).toBe(2);
    expect(apply(text, joined)).toBe(plan.newText);
    expect(joinChanges(text, text, [])).toEqual([]);
  });
});
