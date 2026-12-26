// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { applyOperations } from '../src/boards/operations';
import { emptyBoard, readBoard } from '../src/boards/format';
import { problemText } from '../src/boards/problemTexts';
import { type Actor, type Board, type BoardOperation, LIMITS } from '../src/boards/types';

const user: Actor = { kind: 'user', name: 'Sam' };
const agent: Actor = { kind: 'agent', name: 'Claude Code' };
const now = '2026-12-26T10:00:00Z';
const add = (title: string, more: object = {}): BoardOperation => ({
  op: 'add',
  type: 'task',
  title,
  ...more,
});

function boardWith(...operations: BoardOperation[]): Board {
  const result = applyOperations(emptyBoard('Shop'), operations, { actor: user, now });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.board;
}

describe('codes of refused operations', () => {
  const two = boardWith(add('One'), add('Two', { blockedBy: [1] }));

  it.each<[string, BoardOperation, object]>([
    ['an unknown card', { op: 'delete', id: 9 }, { code: 'notFound', id: 9 }],
    ['an old rev of a card', { op: 'delete', id: 1, rev: 'old' }, { code: 'stale', id: 1 }],
    ['an old rev of the board', { op: 'board', rev: 'old' }, { code: 'stale' }],
    ['a wrong parent', { op: 'move', id: 1, parent: 2 }, { code: 'parent', id: 1 }],
    ['a parent that is not there', { op: 'move', id: 1, parent: 9 }, { code: 'parent', id: 1 }],
    ['a circle', { op: 'edit', id: 1, blockedBy: [2] }, { code: 'circle' }],
    ['a long title', add('a'.repeat(201)), { code: 'title', limit: LIMITS.title }],
    [
      'a comment that is not there',
      { op: 'deleteComment', id: 1, comment: 3 },
      { code: 'comment' },
    ],
  ])('has a code for %s', (_name, operation, expected) => {
    const result = applyOperations(two, [operation], { actor: user, now });
    expect(result).toMatchObject({ ok: false, ...expected });
  });

  it('has a code for a card with children', () => {
    const board = boardWith(add('E', { type: 'epic', ref: 'e' }), add('T', { parent: 'e' }));
    const result = applyOperations(board, [{ op: 'delete', id: 1 }], { actor: user, now });
    expect(result).toMatchObject({ ok: false, code: 'children', id: 1 });
  });

  it('has a code for what only the user can do', () => {
    const result = applyOperations(two, [{ op: 'access', value: false }], { actor: agent, now });
    expect(result).toMatchObject({ ok: false, code: 'permission' });
  });

  it('has a code and the limit for too many cards', () => {
    const many = boardWith(...Array.from({ length: LIMITS.cards }, (_, i) => add(`Card ${i}`)));
    const result = applyOperations(many, [add('One more')], { actor: user, now });
    expect(result).toMatchObject({ ok: false, code: 'limit', limit: LIMITS.cards });
  });

  it('gives a broken file its reason as code', () => {
    expect(readBoard('{')).toMatchObject({ ok: false, reason: 'broken', code: 'broken' });
  });
});

describe('problemText', () => {
  it('puts the values into the text', () => {
    expect(problemText({ code: 'notFound', id: 4 })).toEqual({
      key: 'Card #{0} does not exist any more. Load the board again.',
      values: [4],
    });
    expect(problemText({ code: 'limit', limit: 2000 }).values).toEqual([2000]);
  });

  it('has another text for a stale board than for a stale card', () => {
    expect(problemText({ code: 'stale', id: 1 }).key).not.toBe(problemText({ code: 'stale' }).key);
  });

  it.each([
    'broken',
    'newer',
    'rules',
    'large',
    'typing',
    'untrusted',
    'missing',
    'encoding',
    'wrongPlace',
    'exists',
    'tooLarge',
    'changedOnDisk',
    'notSaved',
    'needsRevert',
    'stillUnsaved',
    'mixed',
    'unclear',
    'stale',
    'notFound',
    'comment',
    'limit',
    'title',
    'parent',
    'circle',
    'children',
    'storyPoints',
    'permission',
    'ref',
    'position',
    'checklist',
    'revMissing',
    'invalid',
  ] as const)('has a text without words for agents for %s', (code) => {
    const { key } = problemText({ code, id: 1, limit: 5 });
    expect(key).not.toBe('');
    expect(key).not.toMatch(/\brev\b|the user|Read the board/i);
  });
});
