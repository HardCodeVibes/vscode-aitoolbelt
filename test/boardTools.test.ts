// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

const mocks = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode(),
);
vi.mock('../src/prompts/targets', () => ({ sendToTarget: mocks.send }));

import { BoardService } from '../src/boards/boardService';
import { type BoardToolName, boardTool } from '../src/boards/boardTools';
import { BoardCallLimits } from '../src/boards/callLimits';
import { emptyBoard, writeBoard } from '../src/boards/format';
import { boardRevision, cardRevision } from '../src/boards/revision';
import { LIMIT_TEXT, SAME_ANSWER_TEXT } from '../src/boards/toolTexts';
import type { Board } from '../src/boards/types';
import type { CallResponse } from '../src/bridge/protocol';
import { host, openDocument, resetHost, uriOf } from './helpers/boardVscode';

const SHOP = '/workspace/.aitools/boards/shop.ai-board';
const HIDDEN = '/workspace/.aitools/boards/secret.ai-board';
const MISSING = '/workspace/.aitools/boards/none.ai-board';

let root: string;
let folder: string;
let environment: vscode.Uri;
let service: BoardService;
let limits: BoardCallLimits;

const fileOf = (containerPath: string): string =>
  path.join(folder, containerPath.slice('/workspace/.aitools/'.length));
const disk = (containerPath = SHOP): Promise<string> => fs.readFile(fileOf(containerPath), 'utf8');
const boardOf = async (containerPath = SHOP): Promise<Board> =>
  JSON.parse(await disk(containerPath)) as Board;

const call = (
  tool: BoardToolName,
  args: Record<string, unknown>,
  client: string | undefined = 'claude-code',
): Promise<CallResponse> => boardTool(service, limits, environment, tool, args, client);
const update = (operations: unknown[], extra: Record<string, unknown> = {}) =>
  call('update', { path: SHOP, operations, ...extra });
const add = (title: string) => ({ op: 'add', type: 'task', title });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  resetHost();
  mocks.send.mockReset();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-tools-')));
  folder = path.join(root, 'env', 'workspace', '.aitools');
  await fs.mkdir(path.join(folder, 'boards'), { recursive: true });
  await fs.writeFile(path.join(root, 'env', 'docker-compose.yaml'), '');
  host.progress.folders = [{ uri: uriOf(root, 'env'), name: 'env' }];
  environment = uriOf(root, 'env') as unknown as vscode.Uri;
  await fs.writeFile(fileOf(SHOP), writeBoard(emptyBoard('Shop'), ''));
  await fs.writeFile(
    fileOf(HIDDEN),
    writeBoard({ ...emptyBoard('Secret'), agentAccess: false }, ''),
  );
  service = new BoardService();
  limits = new BoardCallLimits();
});

afterEach(async () => {
  expect(mocks.send).not.toHaveBeenCalled();
  expect(host.progress.executeCommand).not.toHaveBeenCalled();
  service.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('a board that is not for agents', () => {
  const calls: [BoardToolName, Record<string, unknown>][] = [
    ['get', {}],
    ['get', { parent: 9 }],
    ['cards', { ids: [1] }],
    ['update', { operations: [add('One')] }],
    ['update', { operations: [{ op: 'board', rev: 'wrong', title: 'x' }] }],
    ['update', { operations: [{ op: 'delete', id: 7, rev: 'x', comments: 0 }] }],
    ['update', { operations: [{ op: 'nothing' }] }],
  ];
  const both = async (tool: BoardToolName, args: Record<string, unknown>) => {
    const hidden = await call(tool, { path: HIDDEN, ...args });
    const missing = await call(tool, { path: MISSING, ...args });
    expect(hidden.isError).toBe(true);
    expect({ ...hidden, text: hidden.text.replace(HIDDEN, MISSING) }).toEqual(missing);
  };

  it.each(calls)('looks like a missing file: %s %j', async (tool, args) => {
    const before = await disk(HIDDEN);
    await both(tool, args);
    expect(await disk(HIDDEN)).toBe(before);
  });

  it.each(calls)('also with unsaved typing: %s %j', async (tool, args) => {
    const document = await openDocument(uriOf(fileOf(HIDDEN)));
    document.type(document.getText() + ' {');
    await both(tool, args);
  });

  it('also when the file breaks a rule', async () => {
    await fs.writeFile(fileOf(HIDDEN), '{"version":1,"agentAccess":false,"cards":5}');
    await both('get', {});
    expect((await call('list', {})).text).not.toContain('secret');
  });

  it('is missing in the list', async () => {
    const { text } = await call('list', {});
    expect(text).toContain(SHOP);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('Secret');
  });

  it('counts like a missing file', async () => {
    for (const board of [HIDDEN, MISSING]) {
      const texts: string[] = [];
      for (let i = 0; i < 4; i++) {
        texts.push((await call('get', { path: board })).text);
      }
      expect(texts.at(-1)).toBe(SAME_ANSWER_TEXT);
    }
  });

  it('refuses create with the text for any file that exists', async () => {
    const operations = [add('One')];
    const hidden = await call('update', { path: HIDDEN, create: true, operations });
    const visible = await call('update', { path: SHOP, create: true, operations });
    expect(hidden).toEqual(visible);
    expect(hidden.isError).toBe(true);
    expect((await boardOf(HIDDEN)).cards).toEqual([]);
  });

  it('refuses an update when the user turns the switch off while it waits', async () => {
    const uri = uriOf(fileOf(SHOP)) as unknown as vscode.Uri;
    // The switch is in the queue of the file before the update of the agent.
    const off = service.apply(uri, [{ op: 'access', value: false }], { kind: 'user', name: 'Sam' });
    const result = await update([add('One')]);
    expect((await off).ok).toBe(true);
    expect(result).toEqual({ isError: true, text: `${SHOP} does not exist.` });
    expect((await boardOf()).cards).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('a link that is made while a read waits', () => {
  const OTHER = 'Board of another environment';
  let other: string;

  beforeEach(async () => {
    other = path.join(root, 'b', 'workspace', '.aitools', 'boards', 'shop.ai-board');
    await fs.mkdir(path.dirname(other), { recursive: true });
    await fs.writeFile(path.join(root, 'b', 'docker-compose.yaml'), '');
    await fs.writeFile(other, writeBoard(emptyBoard(OTHER), ''));
    host.progress.folders.push({ uri: uriOf(root, 'b'), name: 'b' });
  });

  const swap = async (): Promise<void> => {
    await fs.rm(fileOf(SHOP));
    await fs.symlink(other, fileOf(SHOP));
  };
  const reads = [
    ['get', { path: SHOP }],
    ['cards', { path: SHOP, ids: [1] }],
    ['list', {}],
  ] as const;
  const check = (result: CallResponse, tool: BoardToolName): void => {
    expect(result.text).not.toContain(OTHER);
    if (tool !== 'list') {
      expect(result).toEqual({ isError: true, text: `${SHOP} does not exist.` });
    }
  };

  it.each(reads)('in the queue, behind a slow save: %s', async (tool, args) => {
    let release = (): void => undefined;
    let saving = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (saving = resolve));
    host.save.mockImplementationOnce(async () => {
      saving();
      await gate;
      return true;
    });
    const first = update([add('One')]);
    await started;
    const read = call(tool, args);
    await sleep(100);
    await swap();
    release();
    await first;
    check(await read, tool);
  });

  it.each(reads)('between the check and the read: %s', async (tool, args) => {
    host.beforeRead = async () => {
      // The list also reads the other board: swap when it is the turn of this one.
      await swap();
    };
    if (tool === 'list') {
      await fs.rm(fileOf(HIDDEN));
    }
    check(await call(tool, args), tool);
  });
});

describe('a file that cannot be read', () => {
  it('names no key of the file, only the line', async () => {
    await fs.writeFile(fileOf(SHOP), '{"version":1,\n"private words":1,"private words":2}');
    for (const result of [await call('get', { path: SHOP }), await update([add('One')])]) {
      expect(result.isError).toBe(true);
      expect(result.text).toContain('Line 2: a key is there twice in one object.');
      expect(result.text).not.toContain('private');
    }
    const uri = uriOf(fileOf(SHOP)) as unknown as vscode.Uri;
    const forUser = await service.read(uri);
    expect(JSON.stringify(forUser)).toContain('private words');
  });
});

describe('the count of the reads', () => {
  it('reads no file after the limit', async () => {
    for (let i = 0; i < 600; i++) {
      await call('get', { path: MISSING });
    }
    const read = vi.spyOn(service, 'read');
    expect(await call('list', {})).toEqual({ isError: true, text: LIMIT_TEXT });
    expect(read).not.toHaveBeenCalled();
  });

  it('counts a read that fails', async () => {
    vi.spyOn(service, 'read').mockRejectedValue(new Error('broken'));
    for (let i = 0; i < 600; i++) {
      await call('get', { path: SHOP });
    }
    expect(await call('get', { path: SHOP })).toEqual({ isError: true, text: LIMIT_TEXT });
  });

  it('counts wrong arguments each on their own', async () => {
    for (let i = 0; i < 5; i++) {
      const result = await call('get', { path: `/wrong/${i}.ai-board` });
      expect(result.isError).toBe(true);
      expect(result.text).not.toBe(SAME_ANSWER_TEXT);
    }
    const texts: string[] = [];
    for (let i = 0; i < 4; i++) {
      texts.push((await call('get', { wrong: true })).text);
    }
    expect(texts.at(-1)).toBe(SAME_ANSWER_TEXT);
  });

  it('uses one key for arguments that have no JSON text', async () => {
    const texts: string[] = [];
    for (let i = 0; i < 4; i++) {
      // A BigInt: JSON.stringify fails, like for a very deep value.
      texts.push((await call('get', { wrong: BigInt(i) })).text);
    }
    expect(texts.at(-1)).toBe(SAME_ANSWER_TEXT);
  });

  it('is not reset by an update that changes nothing', async () => {
    for (let i = 0; i < 3; i++) {
      await call('get', { path: SHOP });
    }
    const rev = boardRevision(await boardOf());
    expect((await update([{ op: 'board', rev, title: 'Shop' }])).isError).toBe(false);
    expect((await call('get', { path: SHOP })).text).toBe(SAME_ANSWER_TEXT);
  });
});

describe('update', () => {
  it.each([
    ['claude-code', 'Claude Code'],
    ['evil\n"name', 'Agent'],
    [undefined, 'Agent'],
  ])('names the agent of the client %j', async (client, name) => {
    await update([add('One')]);
    const [card] = (await boardOf()).cards;
    const move = { op: 'move', id: 1, rev: card && cardRevision(card), status: 'done' };
    await boardTool(
      service,
      limits,
      environment,
      'update',
      { path: SHOP, operations: [move] },
      client,
    );
    expect((await boardOf()).cards[0]?.updatedBy).toEqual({ kind: 'agent', name });
  });

  it('answers with the new ids and revisions', async () => {
    const result = await update([add('One')]);
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/^Saved\. Added: #1 r:[0-9a-f]{6}\. Now: board r:/);
  });

  it('refuses the second change of a card, with the current line', async () => {
    await update([add('One')]);
    const [card] = (await boardOf()).cards;
    const rev = card && cardRevision(card);
    const uri = uriOf(fileOf(SHOP)) as unknown as vscode.Uri;
    await service.apply(uri, [{ op: 'edit', id: 1, title: 'By the user' }], {
      kind: 'user',
      name: 'Sam',
    });
    const result = await update([{ op: 'edit', id: 1, rev, title: 'By the agent' }]);
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Nothing was changed. Card #1 has changed.');
    expect(result.text).toContain('Now: #1 task todo');
    expect(result.text).toContain('"By the user"');
  });

  it('gives the current head for an old rev of the board', async () => {
    const result = await update([{ op: 'board', rev: 'old', title: 'New' }]);
    expect(result.text).toContain(`Now: "Shop" r:${boardRevision(await boardOf())}`);
  });

  it('gives the text of the service for unsaved typing', async () => {
    const document = await openDocument(uriOf(fileOf(SHOP)));
    document.type(document.getText() + ' {');
    const result = await update([add('One')]);
    expect(result.isError).toBe(true);
    expect(result.text).toContain('unsaved changes');
    expect(result.text).toContain('Nothing was written.');
  });

  it('refuses in an untrusted window, also for a hidden board', async () => {
    host.progress.trusted = false;
    const results = await Promise.all([
      call('list', {}),
      call('get', { path: SHOP }),
      call('cards', { path: HIDDEN, ids: [1] }),
      call('update', { path: MISSING, operations: [add('One')] }),
    ]);
    for (const result of results) {
      expect(result).toEqual({
        isError: true,
        text: 'The user did not trust this folder in VS Code.',
      });
    }
  });
});

describe('create', () => {
  const NEW = '/workspace/.aitools/boards/sub/new.ai-board';

  it('makes a board with title, description and cards in one call', async () => {
    const result = await call('update', {
      path: NEW,
      create: true,
      operations: [
        { op: 'board', title: 'New shop', description: 'All about it.' },
        { op: 'add', ref: 's', type: 'story', title: 'Pay' },
        { op: 'add', type: 'task', title: 'Button', parent: 's' },
      ],
    });
    expect(result).toMatchObject({ isError: false });
    const board = await boardOf(NEW);
    expect(board).toMatchObject({ title: 'New shop', description: 'All about it.' });
    expect(board.cards.map((card) => card.title)).toEqual(['Pay', 'Button']);
    expect(result.text).toContain(`Now: board r:${boardRevision(board)}`);
  });

  it('keeps the rule for the rev without create', async () => {
    const result = await update([{ op: 'board', title: 'x' }]);
    expect(result.text).toContain('operations[0].rev is missing.');
  });

  it.each([
    '/workspace/new.ai-board',
    '/workspace/.aitools/../new.ai-board',
    '/workspace/.aitools/bridge/new.ai-board',
  ])('refuses the path %s', async (containerPath) => {
    const result = await call('update', {
      path: containerPath,
      create: true,
      operations: [add('One')],
    });
    expect(result.isError).toBe(true);
    await expect(fs.stat(path.join(root, 'env', 'workspace', 'new.ai-board'))).rejects.toThrow();
  });

  it('does not replace a board', async () => {
    const before = await disk();
    const result = await call('update', { path: SHOP, create: true, operations: [add('One')] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('already exists');
    expect(await disk()).toBe(before);
  });
});

describe('read', () => {
  it('reads the board and its cards', async () => {
    await update([add('One')]);
    expect((await call('get', { path: SHOP })).text).toContain('"One"');
    expect((await call('cards', { path: SHOP, ids: [1] })).text).toContain('created: ');
    expect((await call('list', {})).text).toContain(`${SHOP} "Shop" 1 card`);
  });

  it('names a broken board in the list, without its content', async () => {
    await fs.writeFile(fileOf(SHOP), '<<<<<<< private words');
    const { text } = await call('list', {});
    expect(text).toBe(`${SHOP} cannot be read`);
    const read = await call('get', { path: SHOP });
    expect(read.isError).toBe(true);
    expect(read.text).not.toContain(root);
  });

  it.each([
    ['list', {}],
    ['get', { path: SHOP }],
    ['cards', { path: SHOP, ids: [1] }],
    ['get', { wrong: true }],
  ] as const)('gives the same answer of %s only 3 times', async (tool, args) => {
    const first = await call(tool, args);
    await call(tool, args);
    await call(tool, args);
    expect(await call(tool, args)).toEqual({ isError: false, text: SAME_ANSWER_TEXT });
    // A change of the board gives an answer again.
    await update([add('One')]);
    expect((await call(tool, args)).text).not.toBe(SAME_ANSWER_TEXT);
    expect(first.text).not.toBe(SAME_ANSWER_TEXT);
  });

  it('stops after 600 reads', async () => {
    for (let i = 0; i < 600; i++) {
      await call('get', { path: MISSING });
    }
    expect(await call('list', {})).toEqual({ isError: true, text: LIMIT_TEXT });
  });

  it('stops after 300 updates, also refused ones', async () => {
    for (let i = 0; i < 300; i++) {
      await update([]);
    }
    expect(await update([add('One')])).toEqual({ isError: true, text: LIMIT_TEXT });
    expect((await boardOf()).cards).toEqual([]);
    expect(LIMIT_TEXT).toContain('Stop');
    expect(LIMIT_TEXT).toContain('tell the user');
  });
});
