// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  createdCard,
  fieldOperation,
  isPosted,
  pointsProblem,
  restOfNew,
  changesOf,
  commentOf,
  commentRows,
  emptyDraft,
  hasText,
  isDraft,
  isTyped,
  movedPosition,
  noteKey,
  noteProblem,
  operationOf,
  parentChoices,
  placeOf,
  problemsOf,
  typeChoices,
  waitingFor,
  withField,
  withOwnChange,
  withoutSaved,
  withoutSame,
  hasNewerText,
  withTheirs,
  type CardFields,
  type Draft,
  type Note,
  type Place,
  type Target,
} from '../src/boards/cardDraft';
import { applyOperations } from '../src/boards/operations';
import { isBoardMessage } from '../src/boards/protocol';
import { boardRevision, cardRevision } from '../src/boards/revision';
import type { Board, BoardComment, BoardOperation, Card } from '../src/boards/types';

const AT = '2026-12-26T10:00:00Z';
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const BELL = String.fromCharCode(7);
const sam = { kind: 'user', name: 'Sam' } as const;
const card = (id: number, more: Partial<Card> = {}): Card => ({
  id,
  type: 'task',
  title: `Card ${id}`,
  status: 'todo',
  priority: 'medium',
  createdAt: AT,
  createdBy: sam,
  ...more,
});
const boardOf = (...cards: Card[]): Board => ({
  version: 1,
  title: 'Shop',
  agentAccess: true,
  nextId: 100,
  cards,
});
const stateOf = (board: Board) => ({
  board,
  revisions: Object.fromEntries(board.cards.map((item) => [item.id, cardRevision(item)])),
  boardRevision: boardRevision(board),
});
const target = (id: number): Target => ({ kind: 'card', id, createdAt: AT });
const at = (board: Board, where: Target): Place => {
  const place = placeOf(where, stateOf(board));
  if (!place) {
    throw new Error('The card is not there.');
  }
  return place;
};
const apply = (board: Board, operations: BoardOperation[]): Board => {
  const result = applyOperations(board, operations, { actor: sam, now: '2026-12-26T11:00:00Z' });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.board;
};
const comment = (id: number, replies: BoardComment[] = [], more = {}): BoardComment => ({
  id,
  text: `Comment ${id}`,
  createdAt: AT,
  createdBy: sam,
  replies,
  ...more,
});

const STORY = card(2, { type: 'story', parent: 1, storyPoints: 5, description: 'Old\r\ntext' });
const BOARD = boardOf(card(1, { type: 'epic' }), STORY, card(3, { parent: 2 }), card(4));
const draft = emptyDraft(target(2));
const NEW: Target = { kind: 'new', status: 'todo' };

describe('changed fields', () => {
  it('keeps the revision of the first change and forgets it when nothing is changed', () => {
    const place = at(BOARD, target(2));
    let next = withField(draft, place, 'title', 'New');
    expect(next.rev).toBe(place.rev);
    const later = { ...place, rev: 'later' };
    next = withField(next, later, 'description', 'New');
    expect(next.rev).toBe(place.rev);
    next = withField(withField(next, later, 'title', 'Card 2'), later, 'description', 'Old\ntext');
    expect(next).toEqual(draft);
  });

  it('are only the ones that differ from the board now', () => {
    const next = withField(draft, at(BOARD, target(2)), 'title', 'New');
    const changed = boardOf(...BOARD.cards.map((c) => (c.id === 2 ? { ...c, title: 'New' } : c)));
    expect(changesOf(next, at(changed, target(2)))).toEqual({});
    expect(hasText(next, at(changed, target(2)))).toBe(false);
  });

  it('do not count other line ends or empty items', () => {
    const place = at(BOARD, target(2));
    expect(place.fields.description).toBe('Old\ntext');
    let next = withField(draft, place, 'description', 'Old\ntext');
    next = withField(next, place, 'checklist', [{ text: ' ', done: false }]);
    expect(changesOf(next, place)).toEqual({});
    // The empty item is still there to type in.
    expect(next.changed.checklist).toHaveLength(1);
  });

  it('leave out the points when the type of a new card is no story', () => {
    const place = at(BOARD, NEW);
    let next = withField(emptyDraft(NEW), place, 'type', 'story');
    next = withField(next, place, 'storyPoints', '8');
    expect(changesOf(next, place)).toEqual({ type: 'story', storyPoints: '8' });
    next = withField(next, place, 'type', 'bug');
    expect(changesOf(next, place)).toEqual({ type: 'bug' });
  });

  it('have typed story points of a card next to them', () => {
    const place = at(BOARD, target(2));
    expect(hasText({ ...draft, points: '8' }, place)).toBe(true);
    // The same number in another form.
    expect(hasText({ ...draft, points: '5,0' }, place)).toBe(false);
    expect(hasText({ ...draft, points: '8' }, undefined)).toBe(true);
    // They are no part of a save.
    const typedPoints: Draft = { ...draft, points: '8' };
    expect(changesOf(typedPoints, place)).toEqual({});
    const task = at(BOARD, target(4));
    expect(hasText({ ...emptyDraft(target(4)), points: '8' }, task)).toBe(false);
  });
});

describe('a card that is gone', () => {
  it.each([
    ['deleted', []],
    ['another card with its id', [card(2, { createdAt: '2026-12-27T10:00:00Z' })]],
  ])('%s: the text counts as typed', (_name, cards) => {
    const next = withField(draft, at(BOARD, target(2)), 'title', 'New');
    const place = placeOf(target(2), stateOf(boardOf(...cards)));
    expect(place).toBeUndefined();
    expect(hasText(next, place)).toBe(true);
    expect(hasText(draft, place)).toBe(false);
  });
});

describe('operations', () => {
  it('has only the changed texts of a card in a save', () => {
    const place = at(BOARD, target(2));
    let next = withField(draft, place, 'description', 'New');
    next = withField(next, place, 'checklist', [
      { text: 'a', done: true },
      { text: '  ', done: false },
    ]);
    const operation = operationOf(next, place);
    expect(operation).toEqual({
      op: 'edit',
      id: 2,
      rev: place.rev,
      description: 'New',
      checklist: [{ text: 'a', done: true }],
    });
    expect(isBoardMessage({ type: 'apply', request: 1, operations: [operation] })).toBe(true);
    expect(apply(BOARD, [operation]).cards.find(({ id }) => id === 2)?.description).toBe('New');
  });

  it.each([
    [{ type: 'task' }, { op: 'edit', type: 'task' }],
    [{ priority: 'high' }, { op: 'edit', priority: 'high' }],
    [{ storyPoints: '2,5' }, { op: 'edit', storyPoints: 2.5 }],
    [{ storyPoints: ' ' }, { op: 'edit', storyPoints: null }],
    [{ blockedBy: [4] }, { op: 'edit', blockedBy: [4] }],
    [{ status: 'done' }, { op: 'move', status: 'done' }],
    [{ parent: null }, { op: 'move', parent: null }],
  ] as const)('sends the field %j on its own', (own, expected) => {
    const operation = fieldOperation(2, 'abc', own as Partial<CardFields>);
    expect(operation).toEqual({ id: 2, rev: 'abc', ...expected });
    expect(isBoardMessage({ type: 'apply', request: 1, operations: [operation] })).toBe(true);
  });

  it('adds a card and changes the board', () => {
    const newTarget: Target = { kind: 'new', status: 'in-review', parent: 2 };
    const place = at(BOARD, newTarget);
    const next = withField(emptyDraft(newTarget), place, 'title', 'New');
    expect(operationOf(next, place)).toEqual({
      op: 'add',
      type: 'task',
      title: 'New',
      status: 'in-review',
      priority: 'medium',
      parent: 2,
    });
    const head = at(BOARD, { kind: 'board' });
    expect(operationOf(withField(emptyDraft({ kind: 'board' }), head, 'title', ''), head)).toEqual({
      op: 'board',
      rev: head.rev,
      title: '',
    });
  });
});

describe('after a save', () => {
  const place = at(BOARD, target(2));
  const typed = withField(draft, place, 'title', 'New');
  const saved = changesOf(typed, place);
  const now = at(apply(BOARD, [operationOf(typed, place)]), target(2));

  it('has no changes any more', () => {
    expect(withoutSaved({ ...typed, open: ['title'] }, saved, place, now)).toEqual(draft);
  });

  it('keeps what the user typed after the click, with the new revision', () => {
    const more = withField(typed, place, 'title', 'Newer');
    expect(withoutSaved({ ...more, open: ['title'] }, saved, place, now)).toEqual({
      ...draft,
      open: ['title'],
      changed: { title: 'Newer' },
      rev: now.rev,
    });
  });

  it('keeps the old revision when somebody else changed the card at the same time', () => {
    const more = withField(typed, place, 'title', 'Newer');
    const other = { ...now, rev: 'other', fields: { ...now.fields, description: 'Theirs' } };
    expect(withoutSaved(more, saved, place, other).rev).toBe(place.rev);
  });

  it('is a new start when the board has all typed texts already', () => {
    const list = [{ text: 'a', done: false }];
    const mine = { ...withField(typed, place, 'checklist', list), open: ['title' as const] };
    const later = { ...now, fields: { ...now.fields, checklist: list } };
    // The text field stays open: maybe the user is typing in it.
    expect(withoutSame(mine, later)).toEqual({ ...draft, open: ['title'] });
    expect(withoutSame(mine, now)).toBe(mine);
    expect(withoutSame(draft, now)).toBe(draft);
    const empty = { ...mine, changed: { checklist: [...list, { text: '', done: false }] } };
    // The user wants to type in the empty item.
    expect(withoutSame(empty, later)).toEqual({ ...empty, rev: later.rev });
  });

  describe('and an own change that is saved at once', () => {
    const other = at(
      boardOf(...BOARD.cards.map((c) => (c.id === 2 ? { ...c, title: 'Theirs' } : c))),
      target(2),
    );
    const afterMine = (board: Board, own: Partial<CardFields>): Place => {
      const { rev } = at(board, target(2));
      return at(apply(board, [fieldOperation(2, rev, own)]), target(2));
    };
    const boardWith = (more: Partial<Card>): Board =>
      boardOf(...BOARD.cards.map((c) => (c.id === 2 ? { ...c, ...more } : c)));

    it.each([
      { status: 'done' },
      { priority: 'high' },
      { parent: null },
      { storyPoints: '8' },
      { blockedBy: [4] },
    ] as Partial<CardFields>[])('follows the revision after %j', (own) => {
      const after = afterMine(BOARD, own);
      expect(after.rev).not.toBe(place.rev);
      expect(withOwnChange(typed, place, own, after)).toEqual({ ...typed, rev: after.rev });
    });

    it('follows also when the type drops the story points', () => {
      const board = boardOf(card(1, { type: 'epic' }), STORY);
      const before = at(board, target(2));
      const after = afterMine(board, { type: 'task' });
      const mine = withField(draft, before, 'title', 'New');
      expect(withOwnChange(mine, before, { type: 'task' }, after).rev).toBe(after.rev);
    });

    it('follows two own changes, one after the other', () => {
      const first = afterMine(BOARD, { status: 'done' });
      const second = afterMine(boardWith({ status: 'done' }), { priority: 'high' });
      const next = withOwnChange(typed, place, { status: 'done' }, first);
      expect(withOwnChange(next, first, { priority: 'high' }, second).rev).toBe(second.rev);
    });

    it('does not follow when somebody changed the card before it', () => {
      const after = afterMine(boardWith({ title: 'Theirs' }), { status: 'done' });
      expect(withOwnChange(typed, other, { status: 'done' }, after)).toBe(typed);
    });

    it.each([
      ['another field', { status: 'done', title: 'Theirs' }],
      ['the same field', { status: 'in-review' }],
      ['a field that this version does not know', { status: 'done', color: 'red' }],
    ])('does not follow when somebody changed %s together with it', (_name, more) => {
      const after = at(boardWith(more as Partial<Card>), target(2));
      expect(withOwnChange(typed, place, { status: 'done' }, after)).toBe(typed);
    });

    it('starts no revision without a typed text', () => {
      const after = afterMine(BOARD, { status: 'done' });
      expect(withOwnChange(draft, place, { status: 'done' }, after)).toBe(draft);
    });
  });

  it('keeps the own text when the user takes the one of the others', () => {
    const once = withTheirs(typed, place);
    expect(once).toEqual({ ...draft, kept: [{ title: 'New' }] });
    const twice = withTheirs(withField(once, place, 'title', 'Newer'), place);
    expect(twice.kept).toEqual([{ title: 'New' }, { title: 'Newer' }]);
    expect(withTheirs(once, place)).toEqual(once);
    expect(hasText(withTheirs(typed, place), place)).toBe(true);
  });
});

describe('types, parents and blockers', () => {
  const reasons = (id: number | undefined, parent: number | null) =>
    typeChoices(BOARD, id, parent).map(({ type, reason }) => [type, reason?.text]);

  it('offers only the types that fit', () => {
    expect(reasons(2, 1)).toEqual([
      ['epic', 'does not fit to the parent'],
      ['story', undefined],
      ['bug', 'does not fit to the children'],
      ['task', 'does not fit to the children'],
    ]);
    expect(reasons(undefined, 2).filter(([, reason]) => reason === undefined)).toEqual([
      ['bug', undefined],
      ['task', undefined],
    ]);
    expect(reasons(undefined, null).every(([, reason]) => reason === undefined)).toBe(true);
  });

  it('offers only the parents that fit', () => {
    const ids = (id: number | undefined, type: Card['type']) =>
      parentChoices(BOARD, id, type).map((other) => other.id);
    expect(ids(undefined, 'epic')).toEqual([]);
    expect(ids(undefined, 'story')).toEqual([1]);
    expect(ids(3, 'bug')).toEqual([1, 2]);
    expect(ids(2, 'task')).toEqual([1]);
  });

  it('finds the blockers that make a circle, and ends in one', () => {
    const chain = boardOf(
      card(1),
      card(2, { blockedBy: [1] }),
      card(3, { blockedBy: [2] }),
      card(4),
    );
    expect([...waitingFor(chain, 1)]).toEqual([1, 2, 3]);
    expect([...waitingFor(chain, 3)]).toEqual([3]);
    const circle = boardOf(card(1, { blockedBy: [2] }), card(2, { blockedBy: [1] }));
    expect(waitingFor(circle, 1).size).toBe(2);
  });
});

describe('problems', () => {
  const place = at(BOARD, target(2));
  it.each([
    ['title', '', 'A title is needed.'],
    ['title', 'a'.repeat(201), 'This text is too long: {0} of {1} characters.'],
    ['title', `a${ZERO_WIDTH_SPACE}b`, 'invisible character'],
    ['description', 'a'.repeat(20_001), 'too long'],
    ['description', `a${BELL}`, 'control character'],
    ['checklist', Array.from({ length: 51 }, () => ({ text: 'a', done: false })), 'at most'],
    ['checklist', [{ text: 'a'.repeat(501), done: false }], 'too long'],
  ] as const)('%s %#', (name, value, text) => {
    const next = { ...draft, changed: { [name]: value } } as Draft;
    expect(problemsOf(next, place, BOARD)[name]?.text).toContain(text);
  });

  it('accepts the limits, and the extension does too', () => {
    const next: Draft = {
      ...draft,
      changed: {
        title: 'a'.repeat(200),
        description: 'a'.repeat(20_000),
        checklist: Array.from({ length: 50 }, () => ({ text: 'a'.repeat(500), done: false })),
      },
    };
    expect(problemsOf(next, place, BOARD)).toEqual({});
    const operations = [operationOf(next, place)];
    expect(isBoardMessage({ type: 'apply', request: 1, operations })).toBe(true);
  });

  it.each([
    ['1000', undefined],
    ['2,5', undefined],
    ['', undefined],
    ['1001', 'Story points are a number'],
    ['-1', 'Story points are a number'],
    ['many', 'Story points are a number'],
  ])('knows the story points %j', (text, problem) => {
    const check = pointsProblem(text)?.text;
    expect(problem === undefined ? check : check?.startsWith(problem)).toBe(
      problem === undefined ? undefined : true,
    );
    const next = { ...emptyDraft(NEW), changed: { title: 'a', type: 'story', storyPoints: text } };
    expect('storyPoints' in problemsOf(next as Draft, at(BOARD, NEW), BOARD)).toBe(
      problem !== undefined,
    );
  });

  it.each([
    [99, 'does not exist any more'],
    [4, 'does not fit'],
  ])('knows that the parent %i of a new card is not possible', (parent, text) => {
    const next = { ...emptyDraft(NEW), changed: { title: 'a', parent } };
    expect(problemsOf(next, at(BOARD, NEW), BOARD).parent?.text).toContain(text);
  });

  it('allows an empty title only for the board', () => {
    const where: Target = { kind: 'board' };
    const next = { ...emptyDraft(where), changed: { title: '' } };
    expect(problemsOf(next, at(BOARD, where), BOARD)).toEqual({});
    const newTarget: Target = { kind: 'new', status: 'todo' };
    const problems = problemsOf(emptyDraft(newTarget), at(BOARD, newTarget), BOARD);
    expect(problems.title?.text).toBe('A title is needed.');
  });

  it('names the limit of the cards', () => {
    const full = boardOf(...Array.from({ length: 2000 }, (_, index) => card(index + 1)));
    const newTarget: Target = { kind: 'new', status: 'todo' };
    const next = { ...emptyDraft(newTarget), changed: { title: 'a' } };
    expect(problemsOf(next, at(full, newTarget), full).card?.values).toEqual([2000]);
  });
});

describe('comments', () => {
  const deleted = comment(4, [comment(5)], { deleted: true, text: '' });
  const withComments = card(2, { comments: [comment(1, [comment(2, [comment(3)])]), deleted] });

  it('gives the tree as a list', () => {
    const rows = commentRows(withComments).map(({ comment: { id }, level, parent }) => [
      id,
      level,
      parent?.id,
    ]);
    expect(rows).toEqual([
      [1, 1, undefined],
      [2, 2, 1],
      [3, 3, 2],
      [4, 1, undefined],
      [5, 2, 4],
    ]);
  });

  it('finds a comment only by id and time, and not a deleted one', () => {
    const reply = (id: number, createdAt = AT): Note => ({
      kind: 'reply',
      text: 'x',
      comment: { id, createdAt },
    });
    expect(commentOf(reply(3), withComments)?.id).toBe(3);
    expect(commentOf(reply(3, '2026-12-27T10:00:00Z'), withComments)).toBeUndefined();
    expect(commentOf(reply(4), withComments)).toBeUndefined();
    expect(noteKey(reply(3))).not.toBe(noteKey(reply(3, '2026-12-27T10:00:00Z')));
  });

  it('counts an edit as typed only when the text is another one', () => {
    const edit: Note = { kind: 'edit', text: 'Comment 1', comment: { id: 1, createdAt: AT } };
    expect(isTyped(edit, withComments)).toBe(false);
    expect(isTyped({ ...edit, text: 'Other' }, withComments)).toBe(true);
    // The comment is gone, so this is the only copy.
    expect(isTyped(edit, undefined)).toBe(true);
  });

  it('knows the limits', () => {
    const full = card(2, { comments: Array.from({ length: 500 }, (_, i) => comment(i + 1)) });
    const note: Note = { kind: 'new', text: 'x' };
    expect(noteProblem(note, full)?.text).toContain('at most');
    const edit: Note = { kind: 'edit', text: 'x', comment: { id: 1, createdAt: AT } };
    expect(noteProblem(edit, full)).toBeUndefined();
    expect(noteProblem({ ...note, text: 'a'.repeat(10_001) }, withComments)?.text).toContain(
      'long',
    );
    expect(noteProblem({ ...note, text: 'a'.repeat(10_000) }, withComments)).toBeUndefined();
  });
});

describe('a text that was being sent when its page went away', () => {
  const sentDraft: Draft = {
    ...emptyDraft(NEW),
    changed: { title: 'New', description: 'Text', status: 'done' },
    sent: 100,
  };

  it('is found on the board as a card', () => {
    const made = card(100, { title: 'New' });
    expect(createdCard(sentDraft, boardOf(...BOARD.cards, made))).toBe(made);
  });

  it.each([
    ['is older', card(99, { title: 'New' })],
    ['has another title', card(100, { title: 'Newer' })],
    ['is from an agent', card(100, { title: 'New', createdBy: { kind: 'agent', name: 'A' } })],
  ])('is not a card that %s', (_name, other) => {
    expect(createdCard(sentDraft, boardOf(other))).toBeUndefined();
  });

  it('is found by its id, also with a newer title', () => {
    const board = boardOf(card(100, { title: 'Old' }), card(101, { title: 'New' }));
    expect(createdCard({ ...sentDraft, made: 100 }, board)?.id).toBe(100);
    expect(createdCard({ ...sentDraft, made: 102 }, board)).toBeUndefined();
  });

  it('knows a text that is newer than the sent one', () => {
    expect(hasNewerText(sentDraft, sentDraft.changed)).toBe(false);
    expect(hasNewerText(sentDraft, { title: 'New' })).toBe(true);
    expect(hasNewerText({ ...sentDraft, changed: {} }, { title: 'New' })).toBe(true);
  });

  it('is not looked for without the mark', () => {
    const { target: to, changed } = sentDraft;
    expect(
      createdCard({ ...emptyDraft(to), changed }, boardOf(card(100, { title: 'New' }))),
    ).toBeUndefined();
  });

  it('goes on with the texts that the new card does not have', () => {
    const made = at(boardOf(card(100, { title: 'New', description: 'Text' })), target(100));
    expect(restOfNew(sentDraft, target(100), made)).toEqual(emptyDraft(target(100)));
    const more = { ...sentDraft, changed: { ...sentDraft.changed, description: 'Text 2' } };
    expect(restOfNew(more, target(100), made)).toEqual({
      ...emptyDraft(target(100)),
      rev: made.rev,
      changed: { description: 'Text 2' },
      open: ['description'],
    });
  });

  const reply = comment(8, [], { text: 'Hello' });
  const parent = { id: 7, createdAt: AT };
  it.each([
    ['a comment', { kind: 'new' }, [reply], true],
    ['a reply', { kind: 'reply', comment: parent }, [comment(7, [reply])], true],
    ['a comment on another level', { kind: 'new' }, [comment(7, [reply])], false],
    ['a reply to another comment', { kind: 'reply', comment: parent }, [comment(7), reply], false],
    ['an older comment', { kind: 'new' }, [{ ...reply, id: 3 }], false],
    [
      'a comment of an agent',
      { kind: 'new' },
      [{ ...reply, createdBy: { kind: 'agent', name: 'A' } }],
      false,
    ],
    ['another text', { kind: 'new' }, [{ ...reply, text: 'Hello!' }], false],
  ])('is found as %s', (_name, note, comments, isFound) => {
    const sentNote = { ...note, text: 'Hello', sent: 8 } as Note;
    const place = card(2, { comments: comments as BoardComment[] });
    expect(isPosted(sentNote, place)).toBe(isFound);
    expect(isPosted({ ...note, text: 'Hello' } as Note, place)).toBe(false);
  });
});

describe('movedPosition', () => {
  it.each([
    ['typed before it', 'abc', 'XYabc', 2, 4, 4],
    ['typed behind it', 'abc', 'abcXY', 1, 1, 1],
    ['typed exactly there', 'abcd', 'abXcd', 2, 2, 3],
    ['deleted around it', 'abcdef', 'af', 3, 1, 1],
    ['all replaced', 'abc', '', 2, 0, 0],
    ['nothing changed', 'abc', 'abc', 2, 2, 2],
  ])('%s', (_name, before, after, position, first, second) => {
    expect(movedPosition(before, after, position, 'before')).toBe(first);
    expect(movedPosition(before, after, position, 'after')).toBe(second);
  });
});

describe('isDraft', () => {
  const full: Draft = {
    target: target(2),
    rev: 'abc',
    changed: { title: 'a', parent: null, checklist: [{ text: 'a', done: true }] },
    open: ['title'],
    notes: {
      new: { kind: 'new', text: 'x' },
      [`edit:1:${AT}`]: { kind: 'edit', text: 'x', comment: { id: 1, createdAt: AT } },
    },
    kept: [{ description: 'b' }],
    made: 8,
    points: '5',
    sent: 7,
  };

  it('accepts what the dialog stores', () => {
    expect(isDraft(JSON.parse(JSON.stringify(full)))).toBe(true);
    expect(isDraft(emptyDraft({ kind: 'new', status: 'todo' }))).toBe(true);
    expect(isDraft(emptyDraft({ kind: 'board' }))).toBe(true);
  });

  it.each([
    ['nothing', undefined],
    ['another target', { ...full, target: { kind: 'x' } }],
    ['a wrong field', { ...full, changed: { title: 1 } }],
    ['an unknown field', { ...full, changed: { other: 'a' } }],
    ['a wrong note', { ...full, notes: { new: { kind: 'reply', text: 'x' } } }],
    ['a wrong editor', { ...full, open: ['x'] }],
    ['wrong kept texts', { ...full, kept: [{ title: 1 }] }],
    ['a wrong id of a new card', { ...full, made: 'x' }],
    ['wrong points', { ...full, points: 5 }],
    ['a wrong mark', { ...full, sent: 'x' }],
    ['a wrong mark of a note', { ...full, notes: { new: { kind: 'new', text: 'x', sent: 'x' } } }],
  ])('refuses %s', (_name, value) => {
    expect(isDraft(value)).toBe(false);
  });
});
