// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import { boardProblem } from '../src/boards/format';
import { applyOperations } from '../src/boards/operations';
import { boardRevision, cardRevision } from '../src/boards/revision';
import {
  boardListText,
  boardText,
  cardLine,
  cardsText,
  refusedText,
  updatedText,
} from '../src/boards/toolTexts';
import type { Board, BoardComment, Card } from '../src/boards/types';

const path = '/workspace/.aitools/boards/shop.ai-board';
const sam = { kind: 'user', name: 'Sam' } as const;
const createdAt = '2026-12-22T09:00:00Z';

function card(id: number, type: Card['type'], more: Partial<Card> = {}): Card {
  const title = `Card ${id}`;
  return {
    id,
    type,
    title,
    status: 'todo',
    priority: 'medium',
    createdAt,
    createdBy: sam,
    ...more,
  };
}

function comment(id: number, more: Partial<BoardComment> = {}): BoardComment {
  return { id, text: `Comment ${id}`, createdAt, createdBy: sam, replies: [], ...more };
}

function boardOf(cards: Card[]): Board {
  return { version: 1, title: 'Web shop', agentAccess: true, nextId: cards.length + 1, cards };
}

const epic1 = card(1, 'epic', { status: 'in-progress' });
const story2 = card(2, 'story', {
  status: 'in-progress',
  parent: 1,
  storyPoints: 5,
  checklist: [1, 2, 3, 4].map((n) => ({ text: `Item ${n}`, done: n < 3 })),
});
const task4 = card(4, 'task', { title: 'Plain' });
const bug5 = card(5, 'bug', {
  title: 'Total is wrong with two vouchers',
  priority: 'urgent',
  parent: 2,
  blockedBy: [6],
  comments: [comment(1)],
});
const b = boardOf([
  epic1,
  story2,
  card(3, 'task', { status: 'done', parent: 2 }),
  task4,
  bug5,
  card(6, 'task', { status: 'in-progress', parent: 2 }),
  card(7, 'epic'),
  card(8, 'story', { status: 'in-review', parent: 7 }),
  card(9, 'task', { status: 'done', parent: 8 }),
  card(10, 'bug', { status: 'in-review' }),
  card(11, 'task'),
]);

const many = (n: number) => boardOf(Array.from({ length: n }, (_, i) => card(i + 1, 'task')));

const withCard = (more: Partial<Card>) => boardOf([card(1, 'epic'), card(2, 'task', more)]);

function textOf(board: Board, args: Partial<Parameters<typeof boardText>[1]> = {}): string {
  const text = boardText(board, { path, ...args });
  if (!text.ok) {
    throw new Error(text.error);
  }
  return text.value;
}

const idsOf = (text: string) => [...text.matchAll(/^#(\d+) /gm)].map((m) => Number(m[1]));

describe('cardLine', () => {
  it('leaves out default values', () => {
    expect(cardLine(b, bug5)).toBe(
      `#5 bug todo urgent ^2 r:${cardRevision(bug5)} "Total is wrong with two vouchers" blocked:6 comments:1`,
    );
    expect(cardLine(b, task4)).toBe(`#4 task todo r:${cardRevision(task4)} "Plain"`);
    expect(cardLine(b, story2)).toContain(' points:5 checklist:2/4 children:3');
  });
});

describe('boardText', () => {
  it('starts with the board and ends with the number of done cards', () => {
    const lines = textOf(b).split('\n');
    expect(lines[0]).toBe(
      `"Web shop" r:${boardRevision(b)} 11 cards: 4 todo, 3 in-progress, 2 in-review, 2 done`,
    );
    expect(lines.at(-1)).toBe('2 done cards left out. Use "status": ["done"].');
  });

  it('gives every one of 120 cards once, in 3 pages', () => {
    const ids: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const text = textOf(many(120), cursor === undefined ? {} : { cursor });
      ids.push(...idsOf(text));
      cursor = /"cursor": "(\d+)"/.exec(text)?.[1];
      pages++;
    } while (cursor !== undefined && pages < 10);
    expect([pages, new Set(ids).size, ids.length]).toEqual([3, 120, 120]);
  });

  it('filters', () => {
    expect(idsOf(textOf(b, { status: ['done'] }))).toEqual([3, 9]);
    expect(idsOf(textOf(b, { type: ['bug'] }))).toEqual([5, 10]);
    expect(idsOf(textOf(b, { priority: ['urgent'] }))).toEqual([5]);
    expect(idsOf(textOf(b, { parent: 1 }))).toEqual([2, 5, 6]);
    expect(idsOf(textOf(b, { text: 'VOUCHERS' }))).toEqual([5]);
    expect(idsOf(textOf(b, { ready: true }))).toEqual([4, 7, 11]);
    expect(textOf(b, { text: 'nothing like this' })).toContain('No cards match.');
  });

  it('gives a clear error for a cursor or a parent that does not exist', () => {
    expect(boardText(b, { path, cursor: '99' })).toEqual({
      ok: false,
      error: expect.stringContaining('without "cursor"') as string,
    });
    expect(boardText(b, { path, parent: 99 })).toEqual({
      ok: false,
      error: 'Card #99 does not exist.',
    });
  });
});

describe('description of the board', () => {
  const described = (description: string): Board => ({ ...b, description });

  it('is on the first page, behind "> "', () => {
    const lines = textOf(described('one\n#9 task todo')).split('\n');
    expect(lines.slice(1, 3)).toEqual(['> one', '> #9 task todo']);
    expect(lines[3]).toBe(cardLine(b, epic1));
    expect(textOf(described('one'), { cursor: '1' })).not.toContain('> one');
    expect(textOf(b)).not.toContain('>');
  });

  it('is cut after 500 characters and says the offset for the rest', () => {
    const board = described('a'.repeat(600));
    const lines = textOf(board).split('\n');
    expect(lines[1]).toBe(`> ${'a'.repeat(500)}`);
    expect(lines[2]).toBe(
      '100 characters of the description left out. Use "descriptionOffset": 500.',
    );
    const all = textOf(board, { descriptionOffset: 0 });
    expect(all.split('\n')[1]).toBe(`> ${'a'.repeat(600)}`);
    expect(all).toContain(cardLine(board, epic1));
    expect(all).not.toContain('of the description left out');
    const rest = textOf(board, { descriptionOffset: 500 });
    expect(rest.split('\n').slice(1)).toEqual([`> ${'a'.repeat(100)}`]);
    expect(textOf(board, { descriptionOffset: 900 })).toContain('has only 600 characters');
  });
});

describe('comments of a long tree', () => {
  /** 500 comments: a chain of replies under every 50th one. */
  function tree(text: (id: number) => string): BoardComment[] {
    const top: BoardComment[] = [];
    let last: BoardComment | undefined;
    for (let id = 1; id <= 500; id++) {
      const next = comment(id, { text: text(id) });
      (id % 50 === 1 || !last ? top : last.replies).push(next);
      last = next;
    }
    return top;
  }

  function readAll(comments: BoardComment[]): number[] {
    const board = withCard({ comments });
    const ids: number[] = [];
    let commentsBefore: number | undefined;
    let answers = 0;
    do {
      const text = cardsText(board, {
        path,
        ids: [2],
        ...(commentsBefore === undefined ? {} : { commentsBefore }),
      });
      expect(text.length).toBeLessThan(31_000);
      ids.push(...[...text.matchAll(/^ *\[(\d+)\]/gm)].map((m) => Number(m[1])));
      const next = /"commentsBefore": (\d+)/.exec(text)?.[1];
      // The default answer names "allComments": the agent can start at the oldest one shown.
      commentsBefore =
        next === undefined ? (answers === 0 ? Math.min(...ids) : undefined) : Number(next);
      answers++;
    } while (commentsBefore !== undefined && answers < 600);
    return ids.sort((a, b2) => a - b2);
  }

  const everyId = Array.from({ length: 500 }, (_, i) => i + 1);

  it('gives every one of 500 comments exactly once', () => {
    expect(readAll(tree((id) => `Comment ${id}`))).toEqual(everyId);
  });

  it('gives every comment once also when they are very long', () => {
    expect(readAll(tree(() => 'a'.repeat(10_000)))).toEqual(everyId);
    expect(readAll(tree(() => 'a\n'.repeat(5000)))).toEqual(everyId);
  });

  it('shows the 20 newest below "commentsBefore" and names the next value', () => {
    const board = withCard({ comments: tree((id) => `Comment ${id}`) });
    const text = cardsText(board, { path, ids: [2], commentsBefore: 33 });
    expect(text).toContain('12 older comments left out. Use "commentsBefore": 13.');
    expect(text).not.toContain('created:');
    expect(cardsText(board, { path, ids: [2], commentsBefore: 1 })).toContain(
      'No comments with an id below 1.',
    );
  });

  it('points to "commentsBefore" when all comments do not fit', () => {
    const board = withCard({ comments: tree(() => 'a'.repeat(5000)) });
    const text = cardsText(board, { path, ids: [2], allComments: true });
    expect(text).toContain('495 older comments left out. Use "commentsBefore": 496.');
    expect(cardsText(board, { path, ids: [2] })).toContain(
      '495 older comments left out. Use "allComments": true.',
    );
    // The 5 newest do not fit: the default answer names the next value too.
    const long = withCard({ comments: tree(() => 'a'.repeat(10_000)) });
    expect(cardsText(long, { path, ids: [2] })).toContain(
      '498 older comments left out. Use "commentsBefore": 499.',
    );
  });

  it('leaves out all comments of a card that fills the answer', () => {
    const description = 'a\n'.repeat(2000);
    const checklist = Array.from({ length: 50 }, () => ({ text: 'a'.repeat(300), done: false }));
    const comments = [1, 2].map((id) => comment(id, { text: 'a'.repeat(10_000) }));
    const board = withCard({ description, checklist, comments });
    const text = cardsText(board, { path, ids: [2] });
    expect(text).toContain('2 comments left out. Use "commentsBefore": 3.');
    expect(text).not.toMatch(/^\[\d+\]/m);
    expect(cardsText(board, { path, ids: [2], commentsBefore: 3 })).toMatch(/^\[2\] /m);
  });
});

describe('cardsText', () => {
  it('shows a card in full', () => {
    const text = cardsText(b, { path, ids: [2] });
    expect(text).toContain(cardLine(b, story2));
    expect(text).toContain(`parent: ${cardLine(b, epic1)}`);
    expect(text).toContain('created: 2026-12-22T09:00:00Z by Sam (user)');
    expect(text).toContain('1. [x] Item 1');
    expect(text).toContain('4. [ ] Item 4');
    expect(text).toContain(cardLine(b, bug5));
    expect(cardsText(b, { path, ids: [5] })).toContain('blocked by: #6 task in-progress');
  });

  it('puts every line of a text behind "> "', () => {
    const board = withCard({
      description: 'one\n#7 task todo\r\ntwo\u{2028}three',
      comments: [comment(1, { text: 'a\n[9] b' })],
    });
    const text = cardsText(board, { path, ids: [2] });
    expect(text).toContain('> one\n> #7 task todo\n> two\n> three');
    expect(text).toContain('> a\n  > [9] b');
  });

  it('cuts a description after 4,000 characters and says the next offset', () => {
    const board = withCard({ description: 'a'.repeat(5000) });
    expect(cardsText(board, { path, ids: [2] })).toContain('"descriptionOffset": 4000');
    const rest = cardsText(board, { path, ids: [2], descriptionOffset: 4000 });
    expect(rest).toContain(`> ${'a'.repeat(1000)}`);
    expect(rest).not.toContain('"descriptionOffset"');
    expect(rest).not.toContain('created:');
  });

  it('shows the last 5 of 8 comments and says how to get all', () => {
    const board = withCard({
      comments: [
        comment(1, { replies: [comment(4, { replies: [comment(8)] })] }),
        comment(2, { text: '', deleted: true, replies: [comment(5)] }),
        comment(3),
        comment(6),
        comment(7),
      ],
    });
    const text = cardsText(board, { path, ids: [2] });
    expect(text).toContain('3 older comments left out. Use "allComments": true.');
    expect([...text.matchAll(/^ *\[(\d+)\]/gm)].map((m) => m[1])).toEqual([
      '4',
      '8',
      '5',
      '6',
      '7',
    ]);
    expect(text).toMatch(/^\[4\] reply to 1 /m);
    expect(text).toMatch(/^ {2}\[8\] /m);
    const all = cardsText(board, { path, ids: [2], allComments: true });
    expect(all).toMatch(/^\[2\] deleted$/m);
    expect(all).not.toContain('left out');
  });

  it('answers the other cards if one id does not exist', () => {
    const text = cardsText(b, { path, ids: [99, 4] });
    expect(text).toContain('#99 does not exist.');
    expect(text).toContain(cardLine(b, task4));
  });

  it('stops after about 30,000 characters and names the ids that are left out', () => {
    const description = 'a'.repeat(4000);
    const board = boardOf(
      Array.from({ length: 10 }, (_, i) => card(i + 1, 'task', { description })),
    );
    const text = cardsText(board, { path, ids: board.cards.map((c) => c.id) });
    expect(text.length).toBeLessThan(31_000);
    expect(text).toContain('#8, #9, #10');
  });

  it('cuts one card that is too long for an answer', () => {
    const description = 'a\n'.repeat(2000);
    const checklist = Array.from({ length: 50 }, () => ({ text: 'a'.repeat(300), done: false }));
    const story = card(1, 'story', { description, checklist });
    const children = Array.from({ length: 50 }, (_, i) =>
      card(i + 2, 'task', { parent: 1, title: 'a'.repeat(200) }),
    );
    const text = cardsText(boardOf([story, ...children]), { path, ids: [1] });
    expect(text.length).toBeLessThan(31_000);
    expect(text).toContain('The rest of this card is cut');
  });

  it('cuts long checklist texts, so that all items and the children stay visible', () => {
    const checklist = Array.from({ length: 50 }, () => ({ text: 'a'.repeat(5000), done: false }));
    const story = card(1, 'story', { checklist });
    const board = boardOf([story, card(2, 'task', { parent: 1 })]);
    const text = cardsText(board, { path, ids: [1] });
    expect(text).toContain(`50. [ ] ${'a'.repeat(300)}...\n`);
    expect(text).toContain('do not send a cut text back');
    expect(text).toContain('#2 task todo');
    const short = cardsText(b, { path, ids: [2] });
    expect(short).not.toContain('cut text');
  });

  it('keeps a card with huge comments small', () => {
    const comments = Array.from({ length: 100 }, (_, i) =>
      comment(i + 1, { text: 'a'.repeat(5000) }),
    );
    const text = cardsText(withCard({ comments }), { path, ids: [2], allComments: true });
    expect(text.length).toBeLessThan(31_000);
    expect(text).toMatch(/^\[100\] /m);
    expect(text).toContain('older comments left out');
  });
});

describe('the size of an answer (fix round sizes)', () => {
  const blockedBoard = () =>
    boardOf(
      Array.from({ length: 1950 }, (_, i) =>
        card(i + 1, 'task', i < 50 ? { blockedBy: range(51, 1950) } : {}),
      ),
    );
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const sized = (board: Board) => {
    expect(boardProblem(board)).toBeUndefined();
    return board;
  };

  it('shows at most 10 blockers in a card line', () => {
    const board = sized(blockedBoard());
    const text = textOf(board);
    expect(text).toContain('blocked:51,52,53,54,55,56,57,58,59,60,+1890');
    expect(text.length).toBeLessThan(31_000);
  });

  it('cuts the description of the board by its quoted length', () => {
    const description = 'a\r\n\n'.repeat(5000);
    const board = sized({ ...b, description });
    let offset: number | undefined = 0;
    let read = '';
    let answers = 0;
    while (offset !== undefined && answers < 10) {
      const text = textOf(board, { descriptionOffset: offset });
      expect(text.length).toBeLessThan(31_000);
      read += text
        .split('\n')
        .filter((l) => l.startsWith('> '))
        .map((l) => l.slice(2))
        .join('\n');
      const next: string | undefined = /"descriptionOffset": (\d+)/.exec(text)?.[1];
      offset = next === undefined ? undefined : Number(next);
      answers++;
    }
    expect(answers).toBeGreaterThan(1);
    expect(read.replaceAll('\n', '').length).toBe(5000);
  });

  it('leaves boards out of a long list and says how many', () => {
    const board = sized({ ...b, title: 'a'.repeat(200) });
    const boards = range(1, 200).map((i) => ({ path: `/workspace/.aitools/${i}.ai-board`, board }));
    const text = boardListText(boards);
    expect(text.length).toBeLessThan(31_000);
    const shown = text.split('\n').length - 1;
    expect(text).toContain(`${200 - shown} more boards left out`);
  });

  it('uses the singular for one board that is left out', () => {
    const board = { ...b, title: 'a'.repeat(200) };
    const boards = range(1, 200).map((i) => ({ path: `/workspace/.aitools/${i}.ai-board`, board }));
    const shown = boardListText(boards).split('\n').length - 1;
    expect(boardListText(boards.slice(0, shown + 1))).toContain('\n1 more board left out,');
  });

  it('cuts a long name', () => {
    const createdBy = { kind: 'user', name: `${'a'.repeat(99)}😀${'b'.repeat(500)}` } as const;
    const text = cardsText(withCard({ createdBy, comments: [comment(1, { createdBy })] }), {
      path,
      ids: [2],
    });
    expect(text).toContain(` by ${'a'.repeat(99)} (user)`);
    expect(text).toContain(`[1] ${'a'.repeat(99)} (user)`);
  });

  it('keeps a card with a long checklist and a comment of many lines small', () => {
    const checklist = Array.from({ length: 50 }, () => ({ text: 'a'.repeat(500), done: false }));
    const comments = [comment(1, { text: 'a\n'.repeat(5000) })];
    const board = sized(withCard({ checklist, comments }));
    const text = cardsText(board, { path, ids: [2] });
    expect(text.length).toBeLessThan(31_000);
    expect(text).toContain('1 comment left out. Use "commentsBefore": 2.');
  });

  it('gives every card exactly once when a page ends early', () => {
    const cards = range(1, 120).map((id) => card(id, 'task', { title: '"'.repeat(200) }));
    const board = sized({ ...boardOf(cards), description: 'a'.repeat(20_000) });
    const ids: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const text = textOf(board, cursor === undefined ? { descriptionOffset: 0 } : { cursor });
      expect(text.length).toBeLessThan(31_000);
      if (pages === 0) {
        expect(idsOf(text).length).toBeLessThan(50);
      }
      ids.push(...idsOf(text));
      cursor = /"cursor": "(\d+)"/.exec(text)?.[1];
      pages++;
    } while (cursor !== undefined && pages < 10);
    expect(ids).toEqual(range(1, 120));
  });

  it('keeps the answer of a change small', () => {
    const changed = range(1, 2000);
    const text = updatedText(sized(boardOf(changed.map((id) => card(id, 'task')))), {
      ok: true,
      board: b,
      added: [{ ref: 's', id: 2000 }],
      changed: [...changed, ...range(1_000_000, 1_002_000)],
    });
    expect(text.length).toBeLessThan(31_000);
    expect(text).toContain('#2000 (ref "s") r:');
    expect(text).toMatch(/\d+ more changed cards left out/);
    expect(text).toContain('board r:');
  });
});

describe('other answers', () => {
  it('lists boards', () => {
    expect(boardListText([])).toContain('"create": true');
    expect(
      boardListText([
        { path, board: b },
        { path: '/workspace/.aitools/x.ai-board', board: undefined },
        { path: '/vscode-tabs/a1b2c3d4/x.ai-board', board: undefined, isTab: true },
      ]),
    ).toBe(
      [
        `${path} "Web shop" 11 cards: 4 todo, 3 in-progress, 2 in-review, 2 done`,
        '/workspace/.aitools/x.ai-board cannot be read',
        '/vscode-tabs/a1b2c3d4/x.ai-board cannot be read (open tab)',
      ].join('\n'),
    );
  });

  it('names new ids and revisions in one line', () => {
    const result = applyOperations(
      b,
      [
        { op: 'add', ref: 's', type: 'task', title: 'New' },
        { op: 'comment', id: 4, text: 'x' },
      ],
      { actor: { kind: 'agent', name: 'Agent' }, now: createdAt },
    );
    if (!result.ok) {
      throw new Error(result.error);
    }
    const text = updatedText(result.board, result);
    expect(text).not.toContain('\n');
    expect(text).toContain('#12 (ref "s") r:');
    expect(text).toContain('#4 r:');
    expect(text).toContain(`board r:${boardRevision(result.board)}`);
  });

  it('answers an old revision with the current line', () => {
    expect(refusedText(b, { ok: false, error: 'Card #4 has changed.', stale: 4 })).toContain(
      cardLine(b, task4),
    );
    expect(refusedText(b, { ok: false, error: 'Changed.', stale: 'board' })).toContain(
      `r:${boardRevision(b)}`,
    );
  });
});
