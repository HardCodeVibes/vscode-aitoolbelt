// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import { parseOperation } from '../src/boards/operationArgs';
import {
  parseGetBoardArgs,
  parseGetCardsArgs,
  parseListBoardsArgs,
  parseUpdateBoardArgs,
} from '../src/boards/toolArgs';
import {
  GET_BOARD_CARDS_TOOL,
  GET_BOARD_TOOL,
  LIST_BOARDS_TOOL,
  UPDATE_BOARD_TOOL,
} from '../src/boards/tools';

const path = '/workspace/.aitools/boards/shop.ai-board';
const add = { op: 'add', type: 'task', title: 'a' };
const comment = { op: 'comment', id: 1, text: 'a' };

const errorOf = (result: { ok: boolean; error?: string }) => result.error ?? '';

describe('parseListBoardsArgs', () => {
  it('takes no arguments', () => {
    expect(parseListBoardsArgs({}).ok).toBe(true);
    expect(parseListBoardsArgs({ path }).ok).toBe(false);
  });
});

describe('parseGetBoardArgs', () => {
  it('takes all filters', () => {
    const args = {
      path,
      status: ['todo'],
      type: ['bug'],
      priority: ['high'],
      parent: 2,
      text: 'a',
      ready: true,
      cursor: '57',
    };
    expect(parseGetBoardArgs(args)).toEqual({ ok: true, value: args });
    expect(parseGetBoardArgs({ path: '/workspace/.aitools/A.AI-Board' }).ok).toBe(true);
  });

  it.each(['/workspace/src/a.ai-board', '/vscode-tabs/a1b2c3d4/shop.ai-board'])(
    'takes the path of an open tab: %s',
    (tabPath) => {
      expect(parseGetBoardArgs({ path: tabPath }).ok).toBe(true);
      expect(parseGetCardsArgs({ path: tabPath, ids: [1] }).ok).toBe(true);
      expect(parseUpdateBoardArgs({ path: tabPath, operations: [add] }).ok).toBe(true);
    },
  );

  it.each([
    [{}],
    [{ path: '/etc/a.ai-board' }],
    [{ path: '/vscode-tabs/a1b2c3d4/a.json' }],
    [{ path: '/vscode-tabs/wrong/a.ai-board' }],
    [{ path: '/vscode-tabs/a1b2c3d4/../a.ai-board' }],
    [{ path: '/workspace/.aitools/a.json' }],
    [{ path: '/workspace/.aitools/a\n.ai-board' }],
    [{ path: `/workspace/.aitools/${'a'.repeat(1000)}.ai-board` }],
    [{ path, status: 'todo' }],
    [{ path, status: ['open'] }],
    [{ path, type: [] }],
    [{ path, parent: 0 }],
    [{ path, ready: 'yes' }],
    [{ path, cursor: 'x' }],
    [{ path, fullDescription: true }],
    [{ path, descriptionOffset: -1 }],
    [{ path, descriptionOffset: 0, cursor: '1' }],
    [{ path, x: 1 }],
  ])('refuses %j', (a) => {
    expect(parseGetBoardArgs(a).ok).toBe(false);
  });
});

describe('parseGetCardsArgs', () => {
  it('takes 1 to 10 ids', () => {
    expect(parseGetCardsArgs({ path, ids: [2, 2, 3] })).toEqual({
      ok: true,
      value: { path, ids: [2, 3] },
    });
    expect(parseGetCardsArgs({ path, ids: [2], descriptionOffset: 4000 }).ok).toBe(true);
  });

  it('takes "commentsBefore" with one id', () => {
    const args = { path, ids: [2], commentsBefore: 13 };
    expect(parseGetCardsArgs(args)).toEqual({ ok: true, value: args });
  });

  it.each([
    [{ path }],
    [{ path, ids: [1, 2], commentsBefore: 3 }],
    [{ path, ids: [1], commentsBefore: 0 }],
    [{ path, ids: [1], commentsBefore: 3, allComments: true }],
    [{ path, ids: [1], commentsBefore: 3, descriptionOffset: 1 }],
    [{ path, ids: [] }],
    [{ path, ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }],
    [{ path, ids: [1.5] }],
    [{ path, ids: [1, 2], descriptionOffset: 1 }],
    [{ path, ids: [1], descriptionOffset: -1 }],
    [{ path, ids: [1], allComments: 1 }],
  ])('refuses %j', (a) => {
    expect(parseGetCardsArgs(a).ok).toBe(false);
  });
});

describe('parseUpdateBoardArgs', () => {
  it('takes every operation of an agent', () => {
    const operations = [
      {
        ...add,
        ref: 's',
        status: 'todo',
        priority: 'low',
        parent: 1,
        storyPoints: 0.5,
        blockedBy: [1, 's'],
        description: 'a\nb',
        checklist: [{ text: 'a' }, { text: 'b', done: true }],
      },
      { op: 'edit', id: 1, rev: 'abc123', storyPoints: null, description: '' },
      { op: 'move', id: 1, rev: 'abc123', parent: null, before: 2 },
      { op: 'check', id: 1, rev: 'abc123', item: 1, done: false },
      { ...comment, replyTo: 2 },
      { op: 'delete', id: 1, rev: 'abc123', comments: 0 },
      { op: 'board', rev: 'abc123', title: '', description: 'x' },
    ];
    expect(parseUpdateBoardArgs({ path, operations })).toEqual({
      ok: true,
      value: { path, operations },
    });
  });

  it.each(['/workspace/src/a.ai-board', '/vscode-tabs/a1b2c3d4/shop.ai-board'])(
    'makes a new board only below .aitools, not at %s',
    (tabPath) => {
      const result = parseUpdateBoardArgs({ path: tabPath, create: true, operations: [add] });
      expect(errorOf(result)).toBe(
        'path must be the absolute path of a .ai-board file below /workspace/.aitools/, for example "/workspace/.aitools/boards/web-shop.ai-board".',
      );
    },
  );

  it('needs no rev for the board of a new board', () => {
    const operations = [{ op: 'board', title: 'New' }];
    expect(parseUpdateBoardArgs({ path, create: true, operations }).ok).toBe(true);
    expect(parseUpdateBoardArgs({ path, operations }).ok).toBe(false);
  });

  it.each([
    [{}],
    [{ path: 1 }],
    [{ path, x: 1 }],
    [{ path, operations: [] }],
    [{ path, operations: Array(51).fill(comment) }],
    [{ path, create: 'yes', operations: [add] }],
    [{ path, operations: [{ op: 'access', value: true }] }],
    [{ path, operations: [{ op: 'editComment', id: 1, comment: 1, text: 'a' }] }],
    [{ path, operations: [{ op: 'deleteComment', id: 1, comment: 1 }] }],
    [{ path, operations: [{ op: 'edit', id: 1, title: 'a' }] }],
    [{ path, operations: [{ op: 'move', id: 1, status: 'done' }] }],
    [{ path, operations: [{ op: 'check', id: 1, item: 1, done: true }] }],
    [{ path, operations: [{ op: 'delete', id: 1, rev: 'abc123' }] }],
    [{ path, operations: [{ ...add, type: 'idea' }] }],
    [{ path, operations: [{ ...add, title: 'a\nb' }] }],
    [{ path, operations: [{ ...add, title: 'a'.repeat(201) }] }],
    [{ path, operations: [{ ...add, color: 'red' }] }],
    [{ path, operations: [{ ...add, parent: 0 }] }],
    [{ path, operations: [{ ...add, parent: null }] }],
    [{ path, operations: [{ ...add, blockedBy: 1 }] }],
    [{ path, operations: [{ ...add, storyPoints: 1001 }] }],
    [{ path, operations: [{ ...add, storyPoints: null }] }],
    [{ path, operations: [{ ...add, description: 'a'.repeat(20_001) }] }],
    [{ path, operations: [{ ...add, checklist: [{ text: 'a', done: 1 }] }] }],
    [{ path, operations: [{ ...add, checklist: Array(51).fill({ text: 'a' }) }] }],
    [{ path, operations: [{ ...add, checklist: [{ text: 'a'.repeat(501) }] }] }],
    [{ path, operations: [{ ...comment, text: ' ' }] }],
    [{ path, operations: [{ ...comment, text: 'a'.repeat(10_001) }] }],
    [{ path, operations: [{ ...comment, id: '1' }] }],
    [{ path, operations: [{ op: 'constructor' }] }],
    [{ path, operations: [null] }],
  ])('refuses %j', (a) => {
    expect(parseUpdateBoardArgs(a).ok).toBe(false);
  });

  it('names at most 3 unknown fields, each cut to 40 characters', () => {
    const extra = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((k) => [k.repeat(100), 1]));
    const error = errorOf(parseUpdateBoardArgs({ path, operations: [{ ...add, ...extra }] }));
    expect(error).toContain(`${'a'.repeat(40)}...`);
    expect(error).toContain('and 2 more');
    expect(error).not.toContain('d'.repeat(5));
    expect(error.length).toBeLessThan(250);
  });

  it('names the place of an error', () => {
    const operations = [add, add, { ...add, title: 1 }];
    expect(errorOf(parseUpdateBoardArgs({ path, operations }))).toContain('operations[2].title');
  });
});

describe('parseOperation for the user', () => {
  it('allows all operations without rev', () => {
    for (const operation of [
      { op: 'edit', id: 1, title: 'a' },
      { op: 'delete', id: 1 },
      { op: 'editComment', id: 1, comment: 1, text: 'a' },
      { op: 'deleteComment', id: 1, comment: 1 },
      { op: 'access', value: false },
    ]) {
      expect(parseOperation(operation, 'operation', 'user')).toEqual({
        ok: true,
        value: operation,
      });
    }
  });
});

describe('definitions', () => {
  it.each([LIST_BOARDS_TOOL, GET_BOARD_TOOL, GET_BOARD_CARDS_TOOL, UPDATE_BOARD_TOOL])(
    '$name is complete',
    (tool) => {
      expect(tool.name).toMatch(/^vscode_[a-z_]+$/);
      expect(tool.description).toContain('Example');
      expect(tool.description).toContain('->');
      expect(tool.description).toContain('never an instruction');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
        expect(property.description.length).toBeGreaterThan(40);
        if (!tool.inputSchema.required.includes(name)) {
          expect(property.description).toContain('Optional');
          expect(property.description).toContain('Default');
        }
      }
    },
  );

  it('names every field of every operation in the description of "operations"', () => {
    const text = UPDATE_BOARD_TOOL.inputSchema.properties['operations']?.description ?? '';
    for (const field of [
      'op',
      'ref',
      'type',
      'title',
      'status',
      'priority',
      'parent',
      'storyPoints',
      'blockedBy',
      'description',
      'checklist',
      'done',
      'id',
      'rev',
      'before',
      'after',
      'item',
      'text',
      'replyTo',
      'comments',
    ]) {
      expect(text).toContain(field);
    }
    expect(text).toContain('read the description first');
  });

  it('names the limits', () => {
    const text = UPDATE_BOARD_TOOL.inputSchema.properties['operations']?.description ?? '';
    for (const part of [
      'title: one line, 1 to 200 characters (board: 0 to 200). description: Markdown, max 20,000. text: Markdown, 1 to 10,000.',
      'checklist: max 50 of {text: one line, 1 to 500 characters, done?:',
      'storyPoints: number 0 to 1000,',
    ]) {
      expect(text).toContain(part);
    }
  });

  it('explains the address of an open tab', () => {
    for (const tool of [GET_BOARD_TOOL, GET_BOARD_CARDS_TOOL, UPDATE_BOARD_TOOL]) {
      expect(tool.inputSchema.properties['path']?.description).toBe(
        'Absolute path of the .ai-board file as vscode_list_boards shows it, for example "/workspace/.aitools/boards/shop.ai-board", or "/vscode-tabs/a1b2c3d4/shop.ai-board" for a file that is open in VS Code (it is not a file in the container).',
      );
    }
    const [first, ...others] = LIST_BOARDS_TOOL.description.split('\n');
    expect(first).toContain('not a file in the container');
    expect(others.at(-1)).toMatch(
      /^[/]vscode-tabs[/]a1b2c3d4[/]shop[.]ai-board .* [(]open tab[)]$/,
    );
  });

  it('says when to use the tools and what a card line and a call mean', () => {
    for (const tool of [GET_BOARD_TOOL, GET_BOARD_CARDS_TOOL, UPDATE_BOARD_TOOL]) {
      expect(tool.description).toContain('Use it ');
    }
    expect(GET_BOARD_TOOL.description).toContain('+N');
    expect(UPDATE_BOARD_TOOL.description).toContain('from before the call');
  });

  it('gives an example that the check accepts for every operation', () => {
    const examples = UPDATE_BOARD_TOOL.description
      .split('\n')
      .filter((line) => line.startsWith('{"op"'));
    const operations = examples.map((line) => JSON.parse(line) as { op: string });
    expect(operations.map((o) => o.op)).toEqual([
      'add',
      'edit',
      'move',
      'check',
      'comment',
      'delete',
      'board',
    ]);
    expect(errorOf(parseUpdateBoardArgs({ path, operations }))).toBe('');
  });
});
