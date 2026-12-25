// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import type { ReadyTableView } from '../../src/tables/protocol';
import { columnMove, rowMove } from '../../src/webview/table/commands';
import { ListChoices } from '../../src/webview/table/listChoices';
import { RowRequests } from '../../src/webview/table/rowRequests';
import { selectCell } from '../../src/webview/table/selection';

const VIEW: ReadyTableView = {
  kind: 'ready',
  version: 1,
  search: '',
  sheet: 0,
  shownRows: 5000,
  totalRows: 5000,
  columns: 3,
  write: true,
} as ReadyTableView;

describe('RowRequests', () => {
  it('asks once for the drawn rows and the rows around them', () => {
    const requests = new RowRequests();
    requests.draw({ from: 1000, to: 1050 });
    const [first] = requests.take(VIEW, new Map());
    expect(first?.from).toBe(900);
    expect(first?.to).toBeGreaterThanOrEqual(1050);
    expect(requests.take(VIEW, new Map())).toEqual([]);
    requests.close(900);
    expect(requests.take(VIEW, new Map())).toEqual([first]);
  });

  it('has at most two open requests', () => {
    const requests = new RowRequests();
    for (const from of [0, 1000, 2000]) {
      requests.draw({ from, to: from + 10 });
      expect(requests.take(VIEW, new Map())).toHaveLength(from === 2000 ? 0 : 1);
    }
    requests.clear();
    expect(requests.take(VIEW, new Map())).toHaveLength(1);
  });
});

describe('ListChoices', () => {
  it('sends the newest choices and waits for the answer to the last message', () => {
    const choices = new ListChoices();
    let id = 0;
    const newId = (): number => ++id;
    expect(choices.take(newId)).toEqual([]);
    choices.add({ search: 'a' });
    choices.add({ search: 'b', sheet: 1 });
    expect(choices.hasSearch).toBe(true);
    expect(choices.isOpen).toBe(false);
    expect(choices.take(newId)).toEqual([
      { type: 'sheet', id: 1, sheet: 1 },
      { type: 'search', id: 2, text: 'b' },
    ]);
    choices.close({ ...VIEW, requestAnswer: 1 }, 1);
    expect(choices.isOpen).toBe(true);
    choices.close({ ...VIEW, requestAnswer: 2 }, 1);
    expect(choices.isOpen).toBe(false);
  });
});

describe('moves', () => {
  it('inserts next to the selected block and selects the new row or column', () => {
    const selection = { active: { place: 2, column: 1 }, anchor: { place: 3, column: 2 } };
    expect(columnMove(VIEW, selection, 'insertColumnRight')).toEqual({
      edit: { kind: 'insertColumn', at: 3, name: '' },
      selection: selectCell(2, 3),
    });
    expect(rowMove(VIEW, selection, 2, 'deleteRows')).toEqual({
      edit: { kind: 'deleteRows', from: 2, count: 2 },
      selection: selectCell(2, 1),
    });
    expect(rowMove(VIEW, selection, 2, 'moveRowUp')).toEqual({
      edit: { kind: 'moveRow', from: 2, to: 1 },
      selection: selectCell(1, 1),
    });
  });
});
