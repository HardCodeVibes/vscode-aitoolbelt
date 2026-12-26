// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import {
  boardRows,
  childrenOf,
  dropOperation,
  epicOf,
  moveCard,
  openBlockers,
  progressOf,
  replayMoves,
  orderOf,
  writtenComments,
  type BoardFilter,
} from '../src/boards/tree';
import { applyOperations } from '../src/boards/operations';
import type { Board, Card, MoveOperation } from '../src/boards/types';

function card(id: number, type: Card['type'], more: Partial<Card> = {}): Card {
  return {
    id,
    type,
    title: `Card ${id}`,
    status: 'todo',
    priority: 'medium',
    createdAt: '2026-12-22T09:00:00Z',
    createdBy: { kind: 'user', name: 'Sam' },
    ...more,
  };
}

/** Epic 1, story 2 (in 1), task 3 (in 2), bug 4 (alone), epic 5. */
function board(): Board {
  return {
    version: 1,
    agentAccess: true,
    nextId: 6,
    cards: [
      card(1, 'epic'),
      card(2, 'story', { parent: 1 }),
      card(3, 'task', { parent: 2 }),
      card(4, 'bug'),
      card(5, 'epic'),
    ],
  };
}

function cardOf(from: Board, id: number): Card {
  const found = from.cards.find((c) => c.id === id);
  if (!found) {
    throw new Error(`no card ${id}`);
  }
  return found;
}

const all: BoardFilter = { text: '', types: [], priorities: [], blocked: false };

function shown(from: Board, filter: Partial<BoardFilter>): number[] {
  return boardRows(from, { ...all, ...filter }).flatMap((r) =>
    Object.values(r.cells).flatMap((cell) => cell.map((c) => c.id)),
  );
}

describe('the tree', () => {
  it('knows children and the epic of a card', () => {
    const from = board();
    expect(childrenOf(from, 1).map((c) => c.id)).toEqual([2]);
    expect(epicOf(from, cardOf(from, 3))?.id).toBe(1);
    expect(epicOf(from, cardOf(from, 4))).toBeUndefined();
    expect(epicOf(from, cardOf(from, 1))).toBeUndefined();
  });

  it('counts all cards below an epic', () => {
    expect(progressOf(board(), 1)).toEqual({ done: 0, total: 2 });
    const from = board();
    cardOf(from, 3).status = 'done';
    expect(progressOf(from, 1)).toEqual({ done: 1, total: 2 });
  });

  it('does not count a blocker that is done', () => {
    const from = board();
    cardOf(from, 4).blockedBy = [2, 3];
    cardOf(from, 2).status = 'done';
    expect(openBlockers(from, cardOf(from, 4))).toEqual([3]);
    expect(shown(from, { blocked: true })).toEqual([4]);
  });

  it('puts the child of a story into the row of its epic', () => {
    const rows = boardRows(board(), all);
    expect(rows.map((r) => [r.epic?.id, r.cells.todo.map((c) => c.id)])).toEqual([
      [1, [2, 3]],
      [5, []],
      [undefined, [4]],
    ]);
  });

  it('counts all cards of a row, also the hidden ones', () => {
    const from = board();
    cardOf(from, 3).status = 'done';
    const rows = boardRows(from, { ...all, types: ['bug'] });
    expect(rows.map((r) => r.progress)).toEqual([
      { done: 1, total: 2 },
      { done: 0, total: 0 },
      { done: 0, total: 1 },
    ]);
  });

  it('knows the epics that match', () => {
    const found = (filter: Partial<BoardFilter>): boolean[] =>
      boardRows(board(), { ...all, ...filter }).map((r) => r.isEpicFound);
    expect(found({ text: '#5' })).toEqual([false, true, false]);
    expect(found({ text: 'card 3' })).toEqual([false, false, false]);
    expect(found({ types: ['bug'] })).toEqual([false, false, false]);
  });

  it('counts comments with replies, but no deleted ones', () => {
    const comment = { text: 'A', createdAt: '', createdBy: { kind: 'user', name: 'Sam' } } as const;
    const reply = { ...comment, id: 2, replies: [{ ...comment, id: 3, replies: [] }] };
    const top = { ...comment, id: 1, deleted: true as const, replies: [reply] };
    expect(writtenComments(card(1, 'task', { comments: [top] }))).toBe(2);
    expect(writtenComments(card(1, 'task'))).toBe(0);
  });

  it('filters by text, id, type and priority', () => {
    const from = board();
    cardOf(from, 4).description = 'The total is wrong';
    cardOf(from, 2).priority = 'high';
    expect(shown(from, { text: '#3' })).toEqual([3]);
    expect(shown(from, { text: ' TOTAL is ' })).toEqual([4]);
    expect(shown(from, { text: 'card 2' })).toEqual([2]);
    expect(shown(from, { types: ['bug', 'task'] })).toEqual([3, 4]);
    expect(shown(from, { priorities: ['high'] })).toEqual([2]);
  });
});

describe('dropOperation', () => {
  it('ends the link to the story in another row and keeps it in the same row', () => {
    expect(dropOperation(board(), 3, { epic: 5, status: 'todo' })).toMatchObject({ parent: 5 });
    expect(dropOperation(board(), 3, { epic: null, status: 'todo' })).toMatchObject({
      parent: null,
    });
    expect(dropOperation(board(), 3, { epic: 1, status: 'done' })).toEqual({
      op: 'move',
      id: 3,
      status: 'done',
    });
  });

  it.each([
    ['on its own cell', {}],
    ['before itself', { before: 3 }],
    ['after itself', { after: 3 }],
    ['after the card in front of it', { after: 2 }],
  ])('changes nothing %s', (_name, position) => {
    expect(dropOperation(board(), 3, { epic: 1, status: 'todo', ...position })).toBeUndefined();
  });

  it('changes nothing before the next card of the cell', () => {
    expect(dropOperation(board(), 2, { epic: 1, status: 'todo', before: 3 })).toBeUndefined();
  });

  it('keeps the position', () => {
    expect(dropOperation(board(), 3, { epic: 1, status: 'todo', before: 2 })).toEqual({
      op: 'move',
      id: 3,
      before: 2,
    });
    expect(dropOperation(board(), 3, { epic: null, status: 'done', after: 4 })).toEqual({
      op: 'move',
      id: 3,
      status: 'done',
      parent: null,
      after: 4,
    });
  });

  it('uses only before when a target has before and after', () => {
    expect(dropOperation(board(), 3, { epic: 1, status: 'done', before: 2, after: 4 })).toEqual({
      op: 'move',
      id: 3,
      status: 'done',
      before: 2,
    });
  });

  it('sorts epics', () => {
    expect(dropOperation(board(), 5, { epic: null, status: 'todo', before: 1 })).toEqual({
      op: 'move',
      id: 5,
      before: 1,
    });
    expect(dropOperation(board(), 1, { epic: null, status: 'todo', before: 5 })).toBeUndefined();
    expect(dropOperation(board(), 5, { epic: null, status: 'todo', after: 1 })).toBeUndefined();
  });
});

describe('moveCard', () => {
  const order = (result: Board) =>
    result.cards.map(({ id, status, parent }) => ({ id, status, parent }));
  const real = (from: Board, operation: MoveOperation) => {
    const result = applyOperations(from, [operation], {
      actor: { kind: 'user', name: 'Sam' },
      now: '2026-12-26T10:00:00Z',
    });
    if (!result.ok) {
      throw new Error(result.error);
    }
    return result.board;
  };

  /** Each target of a drop for each card, also with a position. */
  const moves = (): MoveOperation[] => {
    const from = board();
    const ids = from.cards.map(({ id }) => id);
    return ids.flatMap((id) =>
      [null, 1, 5].flatMap((epic) =>
        (['todo', 'done'] as const).flatMap((status) =>
          [{}, ...ids.flatMap((other) => [{ before: other }, { after: other }])].flatMap(
            (position) => dropOperation(from, id, { epic, status, ...position }) ?? [],
          ),
        ),
      ),
    );
  };

  it('gives the order and the values of the real rules', () => {
    let checked = 0;
    for (const operation of moves()) {
      const from = board();
      const result = applyOperations(from, [operation], {
        actor: { kind: 'user', name: 'Sam' },
        now: '2026-12-26T10:00:00Z',
      });
      if (result.ok) {
        checked += 1;
        expect(order(moveCard(from, operation)), JSON.stringify(operation)).toEqual(
          order(result.board),
        );
        expect(from).toEqual(board());
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('changes nothing when it runs again on the new board', () => {
    const operation: MoveOperation = { op: 'move', id: 3, status: 'done' };
    const once = real(board(), operation);
    expect(order(moveCard(once, operation))).toEqual(order(once));
  });

  it('keeps the board when the card or the target is gone', () => {
    expect(order(moveCard(board(), { op: 'move', id: 99, status: 'done' }))).toEqual(
      order(board()),
    );
    expect(order(moveCard(board(), { op: 'move', id: 3, before: 99 }))).toEqual(order(board()));
  });
});

describe('replayMoves', () => {
  const pending = (from: Board, operations: MoveOperation[]) => {
    let shown = from;
    return operations.map((operation) => {
      shown = moveCard(shown, operation);
      return { operation, result: orderOf(shown) };
    });
  };
  // The second move takes away the target of the first one.
  const moves: MoveOperation[] = [
    { op: 'move', id: 4, before: 3 },
    { op: 'move', id: 3, before: 2 },
  ];
  const both = moves.reduce(moveCard, board());

  it('shows all moves on the old board', () => {
    expect(replayMoves(board(), pending(board(), moves))).toEqual(both);
  });

  it('does not run a move again that the board already has', () => {
    // Running both again would give another order.
    expect(orderOf(moves.reduce(moveCard, both))).not.toBe(orderOf(both));
    expect(replayMoves(both, pending(board(), moves))).toEqual(both);
    const first = moveCard(board(), moves[0] as MoveOperation);
    expect(replayMoves(first, pending(board(), moves))).toEqual(both);
  });
});
