// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  boardProblem,
  emptyBoard,
  isAllowedParent,
  readBoard,
  smallestChange,
  writeBoard,
} from '../src/boards/format';
import { LIMITS, type Board, type Card } from '../src/boards/types';

const card = (id: number, more: object = {}) => ({
  id,
  type: 'task',
  title: `Card ${id}`,
  status: 'todo',
  priority: 'medium',
  createdAt: '2026-12-26T10:00:00Z',
  createdBy: { kind: 'user', name: 'Sam' },
  ...more,
});
const file = (cards: unknown[], more: object = {}) =>
  JSON.stringify({ version: 1, agentAccess: true, nextId: 100, cards, ...more }, null, 2) + '\n';
const comment = (id: number, more: object = {}) => ({
  id,
  text: `Comment ${id}`,
  createdAt: '2026-12-26T10:00:00Z',
  createdBy: { kind: 'user', name: 'Sam' },
  replies: [],
  ...more,
});
const many = <T>(count: number, make: (id: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index + 1));

function cardAt(board: Board, index: number): Card {
  const found = board.cards[index];
  if (!found) {
    throw new Error('No card');
  }
  return found;
}

function read(text: string): Board {
  const result = readBoard(text);
  if (!result.ok) {
    throw new Error(result.detail);
  }
  return result.board;
}

describe('readBoard', () => {
  it('reads an empty file as an empty board', () => {
    expect(readBoard(' \n')).toEqual({
      ok: true,
      board: { version: 1, agentAccess: true, nextId: 1, cards: [] },
    });
  });

  it('keeps unknown fields', () => {
    const text = file([card(1, { color: 'red' })], { team: 'A' });
    const result = readBoard(text);
    expect(result.ok && writeBoard(result.board, text)).toBe(text);
  });

  it('keeps unknown fields at every level', () => {
    const text = file([
      card(1, {
        createdBy: { kind: 'user', name: 'Sam', avatar: 'a.png' },
        checklist: [{ text: 'A', done: false, due: 'soon' }],
        comments: [comment(1, { pinned: true, replies: [comment(2, { mood: 'good' })] })],
      }),
    ]).replace('"id": 1,', '"__proto__": {\n        "a": 1\n      },\n      "id": 1,');
    const board = read(text);
    board.cards[0] = { ...cardAt(board, 0) };
    expect(writeBoard(board, text)).toBe(text);
  });

  it('fills the missing defaults', () => {
    const text = JSON.stringify({ version: 1, cards: [card(4, { priority: undefined })] });
    expect(read(text)).toMatchObject({
      agentAccess: true,
      nextId: 5,
      cards: [{ priority: 'medium' }],
    });
  });

  it.each([
    ['<<<<<<< HEAD\n{}', 'broken'],
    ['{"version":1,"cards":[', 'broken'],
    ['[]', 'broken'],
    [file([], { version: 2 }), 'newer'],
    [file([card(1), card(1)]), 'rules'],
    [file([card(1, { parent: 9 })]), 'rules'],
    [file([card(1), card(2, { parent: 1 })]), 'rules'], // a task is no parent
    [file([card(1, { type: 'epic', parent: 2 }), card(2, { type: 'epic' })]), 'rules'],
    [file([card(1, { storyPoints: 3 })]), 'rules'], // only stories
    [file([card(1, { blockedBy: [2] }), card(2, { blockedBy: [1] })]), 'rules'],
    [file([card(1, { blockedBy: [9] })]), 'rules'],
    [file([card(1)], { nextId: 1 }), 'rules'],
    [file([card(1, { title: 'a\nb' })]), 'rules'],
  ])('refuses %s', (text, reason) => {
    expect(readBoard(text)).toMatchObject({ ok: false, reason });
  });

  it.each<[string, string]>([
    ['no version', JSON.stringify({ cards: [] })],
    ['no cards', JSON.stringify({ version: 1 })],
    ['a card that is no object', file([1])],
    ['agentAccess as a text', file([], { agentAccess: 'false' })],
    ['a title of the board with a line break', file([], { title: 'a\nb' })],
    ['a long title of the board', file([], { title: 'x'.repeat(LIMITS.title + 1) })],
    ['a description of the board that is no text', file([], { description: 1 })],
    ['a card without an id', file([card(1, { id: undefined })])],
    ['an id that is no whole number', file([card(1.5)])],
    ['an unknown type', file([card(1, { type: 'feature' })])],
    ['an unknown status', file([card(1, { status: 'open' })])],
    ['an unknown priority', file([card(1, { priority: 'huge' })])],
    ['an empty title', file([card(1, { title: ' ' })])],
    ['a long title', file([card(1, { title: 'x'.repeat(LIMITS.title + 1) })])],
    ['no creation time', file([card(1, { createdAt: undefined })])],
    ['a time that is no time', file([card(1, { updatedAt: 'yesterday' })])],
    ['an unknown kind of actor', file([card(1, { createdBy: { kind: 'bot', name: 'B' } })])],
    ['a name with a line break', file([card(1, { updatedBy: { kind: 'user', name: 'a\nb' } })])],
    [
      'a long name',
      file([card(1, { createdBy: { kind: 'user', name: 'x'.repeat(LIMITS.name + 1) } })]),
    ],
    [
      'a long name in a comment',
      file([
        card(1, {
          comments: [
            comment(1, { updatedBy: { kind: 'agent', name: 'x'.repeat(LIMITS.name + 1) } }),
          ],
        }),
      ]),
    ],
    [
      'a long checklist text',
      file([card(1, { checklist: [{ text: 'x'.repeat(LIMITS.checklistText + 1), done: true }] })]),
    ],
    ['a parent that is null', file([card(1, { parent: null })])],
    ['too many story points', file([card(1, { type: 'story', storyPoints: 1001 })])],
    ['a card that blocks itself', file([card(1, { blockedBy: [1] })])],
    ['a long description', file([card(1, { description: 'x'.repeat(LIMITS.description + 1) })])],
    ['a control character in a description', file([card(1, { description: 'a\x00b' })])],
    [
      'too many checklist items',
      file([card(1, { checklist: many(LIMITS.checklist + 1, () => ({ text: 'a', done: true })) })]),
    ],
    ['a line break in a checklist', file([card(1, { checklist: [{ text: 'a\nb', done: true }] })])],
    ['a checklist item without done', file([card(1, { checklist: [{ text: 'a' }] })])],
    ['a double comment id', file([card(1, { comments: [comment(1, { replies: [comment(1)] })] })])],
    ['no replies', file([card(1, { comments: [comment(1, { replies: undefined })] })])],
    [
      'a long comment',
      file([card(1, { comments: [comment(1, { text: 'x'.repeat(LIMITS.comment + 1) })] })]),
    ],
    [
      'too many comments with the replies',
      file([
        card(1, {
          comments: [comment(1000, { replies: many(LIMITS.comments, (id) => comment(id)) })],
        }),
      ]),
    ],
    [
      'too many cards',
      file(
        many(LIMITS.cards + 1, (id) => card(id)),
        { nextId: 9999 },
      ),
    ],
    ['a too large file', file([], { extra: 'ä'.repeat(LIMITS.fileBytes / 2) })],
  ])('refuses %s with the reason rules', (_name, text) => {
    expect(readBoard(text)).toMatchObject({ ok: false, reason: 'rules' });
  });

  it('accepts lines and tabs in texts, a deleted comment and a chain of blockers', () => {
    const text = file([
      card(1, { type: 'epic', description: 'a\r\n\tb' }),
      card(2, { type: 'story', parent: 1, storyPoints: 0, blockedBy: [3, 4] }),
      card(3, { parent: 2, blockedBy: [4] }),
      card(4, {
        type: 'bug',
        parent: 1,
        comments: [comment(1, { text: '', deleted: true, replies: [comment(2)] })],
      }),
    ]);
    expect(readBoard(text)).toMatchObject({ ok: true });
  });

  it('accepts names and checklist texts at their limits', () => {
    const text = file([
      card(1, {
        createdBy: { kind: 'user', name: 'x'.repeat(100) },
        checklist: [{ text: 'x'.repeat(500), done: true }],
      }),
    ]);
    expect(readBoard(text)).toMatchObject({ ok: true });
  });

  it('names the card in the detail', () => {
    expect(readBoard(file([card(5, { parent: 9 })]))).toMatchObject({
      detail: 'Card #5: the parent #9 does not exist.',
    });
  });
});

describe('readBoard and values that cannot be written back', () => {
  const BACKSLASH = String.fromCharCode(92);
  /** A file with "field" as the text of an unknown field of the second card. */
  const withRaw = (field: string) =>
    file([card(1), card(2, { extra: 0 })]).replace('"extra": 0', `"extra": ${field}`);
  const nested = (levels: number) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
  const refused = (text: string) => {
    const result = readBoard(text);
    expect(result).toMatchObject({ ok: false, reason: 'rules' });
    return result.ok ? '' : result.detail;
  };

  it.each([
    '1234567890123456789',
    '-9007199254740993',
    '1e999',
    '1e-999',
    '0.10000000000000000001',
  ])('refuses the number %s', (number) => {
    expect(refused(withRaw(`[${number}]`))).toMatch(/^Line \d+: .*number/);
  });

  it.each(['1.0', '1E2', '-0', '0.000', '100e-2', '1e23', '9007199254740992', '-12.50'])(
    'accepts the number %s',
    (number) => {
      expect(readBoard(withRaw(number))).toMatchObject({ ok: true });
    },
  );

  it.each([
    ['an unknown field', '{ "a": 1, "a": 2 }', 'a'],
    ['a key with an escape', `{ "team": 1, "te${BACKSLASH}u0061m": 2 }`, 'team'],
  ])('refuses a key that is twice: %s', (_name, field, key) => {
    expect(refused(withRaw(field))).toContain(`"${key}" is there twice`);
  });

  it.each(['description', 'cards'])('refuses the known field %s twice', (key) => {
    const text = file([], { description: 'a' }).replace('{', `{ "${key}": [],`);
    expect(refused(text)).toContain(`"${key}" is there twice`);
  });

  it('does not name a key with hidden characters', () => {
    const key = `a${BACKSLASH}nb`;
    expect(refused(withRaw(`{ "${key}": 1, "${key}": 2 }`))).toMatch(
      /^Line \d+: a key is there twice in one object\.$/,
    );
  });

  it('is not confused by braces, quotes, escapes and numbers in texts', () => {
    const tricky = [
      '{"a":1,"a":2}',
      '}]',
      '"a": 1e999, "a"',
      'quote " and backslash \\',
      '\\',
      '1234567890123456789',
    ];
    const text = file([
      card(1, { extra: tricky, '{"': 1, '\\': 2, id2: { id: 1 } }),
      card(2, { extra: { extra: [{ a: 1 }, { a: 1 }], a: '","a":' } }),
    ]);
    expect(writeBoard(read(text), text)).toBe(text);
  });

  it('refuses a file that is nested too deeply', () => {
    expect(refused(withRaw(nested(1100)))).toBe('The file is nested deeper than 1100 levels.');
    expect(refused(withRaw(nested(100_000)))).toContain('nested deeper');
  });

  it('writes what it reads near the depth limit', () => {
    const text = withRaw(nested(1090));
    expect(() => writeBoard(read(text), text)).not.toThrow();
  });

  it('reads and writes a chain of as many replies as the limit allows', () => {
    let chain = comment(LIMITS.comments);
    for (let id = LIMITS.comments - 1; id > 0; id--) {
      chain = comment(id, { replies: [chain] });
    }
    // On one line: with an indent, such a chain alone is larger than the 5 MB of a file.
    const text = JSON.stringify(JSON.parse(file([card(1, { comments: [chain] })])));
    expect(writeBoard(read(text), text)).toBe(text);
  });
});

describe('boardProblem', () => {
  it('is undefined for a good board and the detail for a bad one', () => {
    const board = read(file([card(1)]));
    expect(boardProblem(board)).toBeUndefined();
    cardAt(board, 0).parent = 9;
    expect(boardProblem(board)).toBe('Card #1: the parent #9 does not exist.');
  });
});

describe('writeBoard', () => {
  it('changes only the lines of one card in a file with tabs and CRLF', () => {
    const before = JSON.stringify(JSON.parse(file([card(1), card(2)])), null, '\t').replace(
      /\n/g,
      '\r\n',
    );
    const board = read(before);
    cardAt(board, 1).title = 'New';
    const after = writeBoard(board, before);
    expect(after).toBe(before.replace('Card 2', 'New'));
    expect(smallestChange(before, after)?.text).toBe('New');
  });

  // No agentAccess, no nextId, no priority.
  const bare =
    JSON.stringify(
      { version: 1, cards: [card(1, { priority: undefined }), card(2, { priority: undefined })] },
      null,
      4,
    ) + '\n';
  const written = (board: Board) =>
    JSON.parse(writeBoard(board, bare)) as { cards: object[]; [key: string]: unknown };

  it('does not add the defaults that the file did not have', () => {
    const board = read(bare);
    cardAt(board, 1).title = 'New';
    expect(writeBoard(board, bare)).toBe(bare.replace('Card 2', 'New'));
  });

  it('writes a value that is no longer the default', () => {
    const board = read(bare);
    board.agentAccess = false;
    cardAt(board, 1).priority = 'high';
    const result = written(board);
    expect(result).toMatchObject({ agentAccess: false, cards: [{}, { priority: 'high' }] });
    expect(result).not.toHaveProperty('nextId');
    expect(result.cards[0]).not.toHaveProperty('priority');
  });

  it('keeps the defaults that the file had', () => {
    const before = file([card(1)], { nextId: 2 });
    const board = read(before);
    cardAt(board, 0).title = 'New';
    expect(writeBoard(board, before)).toBe(before.replace('Card 1', 'New'));
  });

  it('writes nextId when a card was added', () => {
    const board = read(bare);
    board.cards.push(card(3) as Card);
    board.nextId = 4;
    const result = written(board);
    expect(result).toMatchObject({ nextId: 4, cards: [{}, {}, { priority: 'medium' }] });
    expect(result).not.toHaveProperty('agentAccess');
    expect(result.cards[1]).not.toHaveProperty('priority');
  });

  it('writes nextId when a card was deleted, so that its id is not used again', () => {
    const board = read(bare);
    board.cards.pop();
    expect(written(board)).toMatchObject({ nextId: 3 });
  });

  it('writes nextId when a card was added and deleted again', () => {
    const board = read(bare);
    board.nextId = 4;
    expect(written(board)).toMatchObject({ nextId: 4 });
  });

  it('does not change the board that it gets', () => {
    const board = read(bare);
    writeBoard(board, bare);
    expect(board).toMatchObject({
      agentAccess: true,
      nextId: 3,
      cards: [{ priority: 'medium' }, { priority: 'medium' }],
    });
  });

  it('keeps no line break at the end', () => {
    const before = file([card(1)]).trimEnd();
    expect(writeBoard(read(before), before)).toBe(before);
  });

  it('keeps the blank space before the first brace', () => {
    const before = ` \r\n\t\r\n${file([card(1)]).replace(/\n/g, '\r\n')}`;
    expect(writeBoard(read(before), before)).toBe(before);
    const oneLine = `    ${JSON.stringify(JSON.parse(file([card(1)])))}\n`;
    expect(writeBoard(read(oneLine), oneLine)).toBe(oneLine);
  });

  it.each(['<<<<<<< HEAD', '{"version":1,', '[]', '{}', '{"version":2,"cards":[]}'])(
    'never replaces %s',
    (before) => {
      expect(() => writeBoard(emptyBoard(), before)).toThrow();
    },
  );

  it('keeps a file on one line on one line', () => {
    const before = JSON.stringify(JSON.parse(file([card(1)])));
    expect(writeBoard(read(before), before)).toBe(before);
  });

  it('writes a new file with two spaces and a line break', () => {
    expect(writeBoard(emptyBoard('Shop'), '')).toBe(
      JSON.stringify(
        { version: 1, title: 'Shop', agentAccess: true, nextId: 1, cards: [] },
        null,
        2,
      ) + '\n',
    );
  });
});

describe('smallestChange', () => {
  const apply = (before: string, after: string) => {
    const change = smallestChange(before, after) ?? { start: 0, end: 0, text: '' };
    return before.slice(0, change.start) + change.text + before.slice(change.end);
  };

  it('is undefined for equal texts', () => {
    expect(smallestChange('a', 'a')).toBeUndefined();
  });

  it.each([
    ['', 'abc'],
    ['abc', ''],
    ['aa', 'aaa'],
    ['aaa', 'aa'],
    ['a\r\nb', 'a\nb'],
    ['a\nb', 'a\r\nb'],
  ])('turns %j into %j', (before, after) => {
    expect(apply(before, after)).toBe(after);
  });

  it('does not split a CRLF', () => {
    expect(smallestChange('a\r\nb', 'a\rxb')).toEqual({ start: 1, end: 3, text: '\rx' });
    expect(smallestChange('a\r\nb', 'ax\nb')).toEqual({ start: 1, end: 3, text: 'x\n' });
  });

  it('does not split a surrogate pair', () => {
    // The first two share the first half, the first and the third the second half.
    const one = String.fromCodePoint(0x1f600);
    for (const other of [0x1f601, 0x1f200].map((code) => String.fromCodePoint(code))) {
      expect(smallestChange(`a${one}b`, `a${other}b`)).toEqual({ start: 1, end: 3, text: other });
    }
  });
});

describe('isAllowedParent', () => {
  it('allows a story under an epic, and bugs and tasks under an epic or a story', () => {
    const types = ['epic', 'story', 'bug', 'task'] as const;
    const allowed = types.flatMap((child) =>
      types
        .filter((parent) => isAllowedParent(child, parent))
        .map((parent) => child + '<' + parent),
    );
    expect(allowed).toEqual(['story<epic', 'bug<epic', 'bug<story', 'task<epic', 'task<story']);
  });
});
