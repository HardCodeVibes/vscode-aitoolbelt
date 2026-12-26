// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import { boardProblem } from '../src/boards/format';
import { applyOperations, commentCount, type BoardOperation } from '../src/boards/operations';
import { boardRevision, cardRevision } from '../src/boards/revision';
import type { Board, Card } from '../src/boards/types';

const user = { actor: { kind: 'user', name: 'Sam' }, now: '2026-12-26T12:00:00Z' } as const;
const agent = { ...user, actor: { kind: 'agent', name: 'Claude Code' } } as const;

function card(id: number, type: Card['type'], more: Partial<Card> = {}): Card {
  return {
    id,
    type,
    title: `Card ${id}`,
    status: 'todo',
    priority: 'medium',
    createdAt: '2026-12-22T09:00:00Z',
    createdBy: user.actor,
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

const run = (ops: BoardOperation[], context: typeof user | typeof agent = user, from = board()) =>
  applyOperations(from, ops, context);

function done(
  ops: BoardOperation[],
  context: typeof user | typeof agent = user,
  from = board(),
): Board {
  const result = run(ops, context, from);
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(boardProblem(result.board)).toBeUndefined();
  return result.board;
}

function cardOf(from: Board, id: number): Card {
  const found = from.cards.find((c) => c.id === id);
  if (!found) {
    throw new Error(`no card ${id}`);
  }
  return found;
}

const rev = (id: number, from = board()) => cardRevision(cardOf(from, id));
const order = (from: Board) => from.cards.map((c) => c.id);

describe('names', () => {
  it.each(['user', 'agent'] as const)('cuts a long name of the %s before it is stored', (kind) => {
    const actor = { kind, name: `${'a'.repeat(99)}😀b` };
    const result = applyOperations(board(), [{ op: 'comment', id: 4, text: 'Hi' }], {
      actor,
      now: user.now,
    });
    const name = 'a'.repeat(99);
    expect(result.ok && result.board.cards[3]).toMatchObject({
      updatedBy: { kind, name },
      comments: [{ createdBy: { kind, name } }],
    });
  });
});

describe('add', () => {
  it('adds a card and its child in one call', () => {
    const r = run(
      [
        { op: 'add', ref: 's', type: 'story', title: 'S', parent: 1 },
        { op: 'add', type: 'task', title: 'T', parent: 's' },
      ],
      agent,
    );
    expect(r).toMatchObject({ ok: true, added: [{ ref: 's', id: 6 }, { id: 7 }], changed: [] });
    expect(r.ok && r.board.cards.at(-1)).toMatchObject({
      parent: 6,
      priority: 'medium',
      status: 'todo',
      createdBy: agent.actor,
      createdAt: user.now,
    });
  });

  it('writes no empty fields, and done as false', () => {
    const added = done([
      { op: 'add', type: 'task', title: 'A', description: '', blockedBy: [], checklist: [] },
      { op: 'add', type: 'task', title: 'B', checklist: [{ text: 'x' }], blockedBy: [4, 4] },
    ]);
    expect(Object.keys(cardOf(added, 6))).not.toEqual(
      expect.arrayContaining(['description', 'blockedBy', 'checklist', 'parent', 'storyPoints']),
    );
    expect(cardOf(added, 7)).toMatchObject({
      checklist: [{ text: 'x', done: false }],
      blockedBy: [4],
    });
  });

  it('puts a new done card to the top', () => {
    expect(order(done([{ op: 'add', type: 'task', title: 'A', status: 'done' }]))[0]).toBe(6);
  });

  it.each<[string, BoardOperation[]]>([
    ['an unknown ref', [{ op: 'add', type: 'task', title: 'A', parent: 'nothing' }]],
    [
      'a ref used twice',
      [
        { op: 'add', ref: 'a', type: 'task', title: 'A' },
        { op: 'add', ref: 'a', type: 'task', title: 'B' },
      ],
    ],
  ])('refuses %s', (_name, ops) => {
    expect(run(ops).ok).toBe(false);
  });

  it('does not name the id of a card that was not added', () => {
    const r = run([{ op: 'add', type: 'task', title: ' ' }]);
    expect(r).toMatchObject({
      ok: false,
      error: 'New card (operation 1): the title is missing or empty.',
    });
  });
});

describe('revisions', () => {
  it('is all or nothing and never changes the input', () => {
    const before = board();
    const ops: BoardOperation[] = [
      { op: 'move', id: 4, status: 'done' },
      { op: 'move', id: 99, status: 'done' },
    ];
    expect(run(ops, user, before)).toMatchObject({ ok: false, error: 'Card #99 does not exist.' });
    done([{ op: 'move', id: 4, status: 'done' }], user, before);
    expect(before).toEqual(board());
  });

  it('refuses an old revision and names the card', () => {
    expect(run([{ op: 'move', id: 4, rev: '000000', status: 'done' }], agent)).toMatchObject({
      ok: false,
      stale: 4,
    });
  });

  it('needs a revision from agents, not from the user', () => {
    expect(run([{ op: 'move', id: 4, status: 'done' }], agent).ok).toBe(false);
    expect(run([{ op: 'move', id: 4, status: 'done' }]).ok).toBe(true);
  });

  it('accepts two operations with the same revision', () => {
    const ops: BoardOperation[] = [
      { op: 'move', id: 4, rev: rev(4), status: 'done' },
      { op: 'edit', id: 4, rev: rev(4), title: 'N' },
    ];
    expect(run(ops, agent).ok).toBe(true);
  });

  it('does not change with a comment or with the order of the fields', () => {
    const commented = done([{ op: 'comment', id: 4, text: 'Hi' }]);
    expect(rev(4, commented)).toBe(rev(4));
    expect(rev(4)).toMatch(/^[0-9a-f]{6}$/);
    const { id, ...rest } = cardOf(board(), 4);
    expect(cardRevision({ ...rest, id })).toBe(rev(4));
  });

  it('checks the revision of title and description', () => {
    expect(run([{ op: 'board', title: 'T' }], agent).ok).toBe(false);
    expect(run([{ op: 'board', rev: '000000', title: 'T' }], agent)).toMatchObject({
      ok: false,
      stale: 'board',
    });
    const r = boardRevision(board());
    const changed = done([{ op: 'board', rev: r, title: 'T', description: 'D' }], agent);
    expect(changed).toMatchObject({ title: 'T', description: 'D' });
    expect(boardRevision(changed)).not.toBe(r);
    const emptied = done([{ op: 'board', title: '', description: '' }], user, changed);
    expect(emptied).toEqual(board());
  });
});

describe('edit, check and move', () => {
  it.each<[string, BoardOperation]>([
    ['a line break in a title', { op: 'edit', id: 4, title: 'a\n#9 task' }],
    [
      'an invisible character in a title',
      { op: 'edit', id: 4, title: `a${String.fromCodePoint(0x202e)}b` },
    ],
    ['an empty title', { op: 'edit', id: 4, title: ' ' }],
    ['an epic with a parent', { op: 'move', id: 5, parent: 1 }],
    ['a type that does not fit the children', { op: 'edit', id: 2, type: 'task' }],
    ['a card that blocks itself', { op: 'edit', id: 4, blockedBy: [4] }],
    ['points on a bug', { op: 'edit', id: 4, storyPoints: 3 }],
    ['deleting a card with children', { op: 'delete', id: 2 }],
    ['a checklist item that is not there', { op: 'check', id: 4, item: 1, done: true }],
    ['before and after together', { op: 'move', id: 4, before: 1, after: 2 }],
    ['a position at the card itself', { op: 'move', id: 4, before: 4 }],
    ['a position at a card that is not there', { op: 'move', id: 4, after: 99 }],
  ])('refuses %s', (_name, op) => {
    expect(run([op]).ok).toBe(false);
  });

  it('sets updatedAt and updatedBy on a change', () => {
    const changed = done([{ op: 'edit', id: 4, title: 'N' }]);
    expect(cardOf(changed, 4)).toMatchObject({ updatedAt: user.now, updatedBy: user.actor });
  });

  it('does nothing for the same values', () => {
    const r = run([
      { op: 'edit', id: 4, title: 'Card 4', description: '', storyPoints: null, blockedBy: [] },
      { op: 'move', id: 4, status: 'todo', parent: null },
      { op: 'move', id: 4, after: 3 },
    ]);
    expect(r).toMatchObject({ ok: true, changed: [] });
    expect(r.ok && r.board).toEqual(board());
  });

  it('removes the points of a story that becomes a bug', () => {
    const from = board();
    cardOf(from, 2).storyPoints = 5;
    const changed = done(
      [
        { op: 'move', id: 3, parent: null },
        { op: 'edit', id: 2, type: 'bug' },
      ],
      user,
      from,
    );
    expect(cardOf(changed, 2)).not.toHaveProperty('storyPoints');
  });

  it('keeps done of checklist items with the same text', () => {
    const from = board();
    cardOf(from, 4).checklist = [{ text: 'a', done: true }];
    const changed = done(
      [{ op: 'edit', id: 4, checklist: [{ text: 'b' }, { text: 'a' }] }],
      user,
      from,
    );
    expect(cardOf(changed, 4).checklist).toEqual([
      { text: 'b', done: false },
      { text: 'a', done: true },
    ]);
    const checked = done([{ op: 'check', id: 4, item: 1, done: true }], user, changed);
    expect(cardOf(checked, 4).checklist?.[0]).toEqual({ text: 'b', done: true });
  });

  it('does not set updatedAt for a pure change of the order', () => {
    const r = run([{ op: 'move', id: 4, before: 3 }]);
    expect(r).toMatchObject({ ok: true, changed: [4] });
    expect(r.ok && order(r.board)).toEqual([1, 2, 4, 3, 5]);
    expect(r.ok && cardOf(r.board, 4).updatedAt).toBeUndefined();
  });

  it('puts a card that enters Done to the top, but not an epic', () => {
    expect(order(done([{ op: 'move', id: 4, status: 'done' }]))).toEqual([4, 1, 2, 3, 5]);
    expect(order(done([{ op: 'move', id: 4, status: 'done', after: 2 }]))).toEqual([1, 2, 4, 3, 5]);
    expect(order(done([{ op: 'move', id: 5, status: 'done' }]))).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('delete', () => {
  it('lets agents delete only cards of agents without a comment of the user', () => {
    expect(run([{ op: 'delete', id: 4, rev: rev(4), comments: 0 }], agent).ok).toBe(false);
    const mine = done([{ op: 'add', type: 'task', title: 'Mine' }], agent);
    const r = rev(6, mine);
    const remove: BoardOperation = { op: 'delete', id: 6, rev: r, comments: 0 };
    expect(run([remove], agent, mine).ok).toBe(true);
    const commented = done([{ op: 'comment', id: 6, text: 'Keep it' }], user, mine);
    expect(run([{ ...remove, comments: 1 }], agent, commented).ok).toBe(false);
    const hidden = done(
      [
        { op: 'comment', id: 6, text: 'A reply', replyTo: 1 },
        { op: 'deleteComment', id: 6, comment: 1 },
      ],
      user,
      commented,
    );
    expect(run([{ ...remove, comments: 2 }], agent, hidden).ok).toBe(false);
  });

  it.each<[string, BoardOperation]>([
    ['changed', { op: 'editComment', id: 6, comment: 1, text: 'Keep it' }],
    ['deleted', { op: 'deleteComment', id: 6, comment: 1 }],
  ])('refuses an agent after the user %s a comment of an agent', (_name, operation) => {
    const mine = done(
      [
        { op: 'add', type: 'task', title: 'Mine' },
        { op: 'comment', id: 6, text: 'Note' },
        { op: 'comment', id: 6, text: 'Reply', replyTo: 1 },
      ],
      agent,
    );
    const touched = done([operation], user, mine);
    const remove: BoardOperation = { op: 'delete', id: 6, rev: rev(6, touched), comments: 2 };
    expect(run([remove], agent, mine).ok).toBe(true);
    expect(run([remove], agent, touched)).toMatchObject({
      ok: false,
      error: 'Card #6 has a comment of the user. Only the user can delete it.',
    });
  });

  it('needs the current number of comments from agents', () => {
    const mine = done(
      [
        { op: 'add', type: 'task', title: 'Mine' },
        { op: 'comment', id: 6, text: 'Note' },
      ],
      agent,
    );
    const remove = { op: 'delete', id: 6, rev: rev(6, mine) } as const;
    expect(run([remove], agent, mine).ok).toBe(false);
    expect(run([{ ...remove, comments: 0 }], agent, mine)).toMatchObject({ ok: false, stale: 6 });
    expect(run([{ ...remove, comments: 1 }], agent, mine).ok).toBe(true);
  });

  it('removes the card from every blockedBy', () => {
    const from = board();
    cardOf(from, 3).blockedBy = [4];
    const r = run([{ op: 'delete', id: 4 }], user, from);
    expect(r).toMatchObject({ ok: true, changed: [3] });
    expect(r.ok && cardOf(r.board, 3)).not.toHaveProperty('blockedBy');
  });

  it('never uses an id again', () => {
    const r = run([
      { op: 'add', type: 'task', title: 'A' },
      { op: 'delete', id: 6 },
      { op: 'add', type: 'task', title: 'B' },
    ]);
    expect(r).toMatchObject({ ok: true, added: [{ id: 7 }], changed: [] });
    expect(r.ok && r.board.cards.at(-1)?.id).toBe(7);
  });
});

describe('comments', () => {
  const thread: BoardOperation[] = [
    { op: 'comment', id: 4, text: 'A' },
    { op: 'comment', id: 4, text: 'B', replyTo: 1 },
  ];

  it('keeps a deleted comment that has replies', () => {
    const changed = done([...thread, { op: 'deleteComment', id: 4, comment: 1 }]);
    expect(cardOf(changed, 4).comments).toMatchObject([
      { id: 1, text: '', deleted: true, replies: [{ id: 2 }] },
    ]);
    expect(commentCount(cardOf(changed, 4))).toBe(2);
    const emptied = done([{ op: 'deleteComment', id: 4, comment: 2 }], user, changed);
    expect(cardOf(emptied, 4)).not.toHaveProperty('comments');
  });

  it('lets the user edit a comment', () => {
    const changed = done([...thread, { op: 'editComment', id: 4, comment: 2, text: 'C' }]);
    expect(cardOf(changed, 4).comments?.[0]?.replies[0]).toMatchObject({
      text: 'C',
      updatedAt: user.now,
      updatedBy: user.actor,
    });
    expect(cardOf(changed, 4).updatedBy).toEqual(user.actor);
  });

  it('refuses a reply to a deleted comment', () => {
    const deleted = done([...thread, { op: 'deleteComment', id: 4, comment: 1 }]);
    expect(run([{ op: 'comment', id: 4, text: 'x', replyTo: 1 }], user, deleted)).toMatchObject({
      ok: false,
      error: 'Card #4: this comment is deleted.',
    });
  });

  it.each<[string, BoardOperation]>([
    ['a reply to no comment', { op: 'comment', id: 4, text: 'x', replyTo: 9 }],
    ['an empty comment', { op: 'comment', id: 4, text: ' ' }],
    ['an edit of no comment', { op: 'editComment', id: 4, comment: 9, text: 'x' }],
  ])('refuses %s', (_name, op) => {
    expect(run([op]).ok).toBe(false);
  });
});

describe('rights and unknown fields', () => {
  it.each(['editComment', 'deleteComment', 'access', 'other'])('agents cannot use %s', (op) => {
    const from = done(thread());
    const operation = { op, id: 4, comment: 1, text: 'x', value: false };
    expect(run([operation as unknown as BoardOperation], agent, from).ok).toBe(false);
  });

  function thread(): BoardOperation[] {
    return [{ op: 'comment', id: 4, text: 'A' }];
  }

  it('lets the user switch the access of agents', () => {
    expect(done([{ op: 'access', value: false }]).agentAccess).toBe(false);
  });

  it('keeps unknown fields', () => {
    const from = done(thread());
    Object.assign(from, { extra: 1 });
    const bug = cardOf(from, 4);
    bug.checklist = [{ text: 'a', done: false }];
    Object.assign(bug, { extra: 2 });
    Object.assign(bug.checklist[0] ?? {}, { extra: 3 });
    Object.assign(bug.comments?.[0] ?? {}, { extra: 4 });
    const changed = done(
      [
        { op: 'edit', id: 4, title: 'N', checklist: [{ text: 'a' }] },
        { op: 'move', id: 4, status: 'done' },
        { op: 'check', id: 4, item: 1, done: true },
        { op: 'comment', id: 4, text: 'B', replyTo: 1 },
        { op: 'editComment', id: 4, comment: 1, text: 'C' },
      ],
      user,
      from,
    );
    expect(changed).toMatchObject({ extra: 1 });
    expect(cardOf(changed, 4)).toMatchObject({
      extra: 2,
      checklist: [{ extra: 3, done: true }],
      comments: [{ extra: 4, text: 'C' }],
    });
  });
});
