// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/tabsVscode')>('./helpers/tabsVscode')
  ).fakeVscode(),
);

import { agentPlacesOfBoard } from '../src/boards/boardFiles';
import { BoardService } from '../src/boards/boardService';
import { type BoardToolName, boardTool } from '../src/boards/boardTools';
import { emptyBoard, writeBoard } from '../src/boards/format';
import { LIMIT_TEXT, SAME_ANSWER_TEXT } from '../src/boards/toolTexts';
import { ToolCallLimits } from '../src/bridge/callLimits';
import type { CallResponse } from '../src/bridge/protocol';
import { closedTabText, setSharedFiles, SharedFiles } from '../src/openTabs/sharedFiles';
import { host, uriOf } from './helpers/boardVscode';
import { closeTab, memento, openTab, resetTabs, settings, storedUri } from './helpers/tabsVscode';

const WEB = '/workspace/.aitools/boards/web.ai-board';
const noLinks = process.platform === 'win32';

let root: string;
let environment: vscode.Uri;
let outsideBoard: vscode.Uri;
let outsideFile: string;
/** Of the board outside. */
let address: string;
let service: BoardService;
let limits: ToolCallLimits;
let shared: SharedFiles;

const at = (...parts: string[]): vscode.Uri => storedUri(root, ...parts);
const inWorkspace = (...parts: string[]): vscode.Uri => at('env', 'workspace', ...parts);

async function putBoard(uri: vscode.Uri, title: string, agentAccess = true): Promise<void> {
  await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
  const board = { ...emptyBoard(title), ...(agentAccess ? {} : { agentAccess }) };
  await fs.writeFile(uri.fsPath, writeBoard(board, ''));
}

async function addEnvironment(name: string): Promise<vscode.Uri> {
  await fs.mkdir(at(name, 'workspace', '.aitools').fsPath, { recursive: true });
  await fs.writeFile(at(name, 'docker-compose.yaml').fsPath, '');
  host.progress.folders.push({ uri: uriOf(root, name), name });
  return at(name);
}

async function addressOf(uri: vscode.Uri): Promise<string> {
  const found = await shared.addressOf(environment, uri);
  expect(found).toBeDefined();
  return found ?? '';
}

const call = async (
  tool: BoardToolName,
  args: Record<string, unknown>,
  from = environment,
): Promise<CallResponse> => {
  const answer = await boardTool(service, limits, from, tool, args, 'claude-code');
  expect(answer.text.toLowerCase()).not.toContain(root.toLowerCase());
  return answer;
};
const add = (title: string) => ({ op: 'add', type: 'task', title });

beforeEach(async () => {
  resetTabs();
  // The temp folder of macOS is behind a link.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-tab-boards-')));
  environment = await addEnvironment('env');
  await putBoard(inWorkspace('.aitools', 'boards', 'web.ai-board'), 'Web shop');
  outsideBoard = at('outside', 'shop.ai-board');
  outsideFile = outsideBoard.fsPath;
  await putBoard(outsideBoard, 'Shop');
  shared = new SharedFiles(memento(), () => []);
  setSharedFiles(shared);
  openTab(outsideBoard, { viewType: 'aitoolbelt.board' });
  address = await addressOf(outsideBoard);
  service = new BoardService();
  limits = new ToolCallLimits();
});

afterEach(async () => {
  service.dispose();
  shared.dispose();
  setSharedFiles(undefined);
  await fs.rm(root, { recursive: true, force: true });
});

describe('the list of the boards', () => {
  it('lists a board of an open tab after the ones of .aitools', async () => {
    expect((await call('list', {})).text.split('\n')).toEqual([
      expect.stringMatching(/^[/]workspace[/][.]aitools[/]boards[/]web[.]ai-board "Web shop" /),
      expect.stringMatching(
        /^[/]vscode-tabs[/][0-9a-f]{8}[/]shop[.]ai-board "Shop" .* [(]open tab[)]$/,
      ),
    ]);
  });

  it('lists a board below workspace with its real path', async () => {
    const plan = inWorkspace('docs', 'plan.ai-board');
    await putBoard(plan, 'Plan');
    openTab(plan);
    expect((await call('list', {})).text).toContain(
      '\n/workspace/docs/plan.ai-board "Plan" 0 cards (open tab)',
    );
  });

  it('lists a board of .aitools that is also open once and without the mark', async () => {
    openTab(inWorkspace('.aitools', 'boards', 'web.ai-board'));
    closeTab(outsideBoard);
    expect((await call('list', {})).text).toBe(`${WEB} "Web shop" 0 cards`);
  });

  it('has no board that is not for agents, and a read says that it does not exist', async () => {
    await putBoard(outsideBoard, 'Secret', false);
    expect((await call('list', {})).text).toBe(`${WEB} "Web shop" 0 cards`);
    const missing = { isError: true, text: `${address} does not exist.` };
    expect(await call('get', { path: address })).toEqual(missing);
    expect(await call('update', { path: address, operations: [add('One')] })).toEqual(missing);
  });

  it('leaves out a board whose tab closes during the read', async () => {
    await fs.rm(inWorkspace('.aitools', 'boards', 'web.ai-board').fsPath);
    host.beforeRead = () => {
      closeTab(outsideBoard);
    };
    expect((await call('list', {})).text).toContain('There are no boards');
  });

  it('has only the boards of .aitools when sharing is off', async () => {
    settings.set('aitoolbelt.openTabs.share', false);
    expect((await call('list', {})).text).toBe(`${WEB} "Web shop" 0 cards`);
    const read = await call('get', { path: address });
    expect(read.isError).toBe(true);
    expect(read.text).not.toContain('tab of this file');
  });
});

describe('a board of an open tab', () => {
  it('reads the board and its cards', async () => {
    await call('update', { path: address, operations: [add('One')] });
    expect((await call('get', { path: address })).text).toContain('"One"');
    expect((await call('cards', { path: address, ids: [1] })).text).toContain('created: ');
  });

  it('changes a board outside in its own place', async () => {
    const operations = [add('Write tests')];
    expect((await call('update', { path: address, operations })).isError).toBe(false);
    expect(readFileSync(outsideFile, 'utf8')).toContain('Write tests');
  });

  it('writes nothing after the tab closed', async () => {
    const before = readFileSync(outsideFile, 'utf8');
    closeTab(outsideBoard);
    expect(await call('update', { path: address, operations: [add('Late')] })).toEqual({
      isError: true,
      text: closedTabText(address),
    });
    expect(readFileSync(outsideFile, 'utf8')).toBe(before);
  });

  it('writes nothing when the tab closes while the change waits', async () => {
    let release = (): void => undefined;
    let saving = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (saving = resolve));
    host.save.mockImplementationOnce(async () => {
      saving();
      await gate;
      return true;
    });
    const first = call('update', { path: address, operations: [add('First')] });
    await started;
    const apply = vi.spyOn(service, 'apply');
    const late = call('update', { path: address, operations: [add('Late')] });
    await vi.waitFor(() => {
      expect(apply).toHaveBeenCalled();
    });
    closeTab(outsideBoard);
    release();
    await first;
    expect(await late).toEqual({ isError: true, text: closedTabText(address) });
    expect(readFileSync(outsideFile, 'utf8')).toContain('First');
    expect(readFileSync(outsideFile, 'utf8')).not.toContain('Late');
  });

  it.each([
    ['get', {}],
    ['cards', { ids: [1] }],
  ] as const)('gives no content when the tab closes during the read: %s', async (tool, args) => {
    host.beforeRead = () => {
      closeTab(outsideBoard);
    };
    expect(await call(tool, { path: address, ...args })).toEqual({
      isError: true,
      text: closedTabText(address),
    });
  });

  it('gives no current line of a card when the tab closes after a refused change', async () => {
    await call('update', { path: address, operations: [add('Private title')] });
    const read = service.read.bind(service);
    vi.spyOn(service, 'read').mockImplementationOnce(async (...args) => {
      const state = await read(...args);
      closeTab(outsideBoard);
      return state;
    });
    const operations = [{ op: 'edit', id: 1, rev: 'old', title: 'New' }];
    expect(await call('update', { path: address, operations })).toEqual({
      isError: true,
      text: closedTabText(address),
    });
  });

  it('says after the tab closed that a part of an uncertain change may be in the file', async () => {
    vi.spyOn(service, 'apply').mockImplementationOnce(() => {
      closeTab(outsideBoard);
      return Promise.resolve({ ok: false, code: 'mixed', error: 'Only a part.' });
    });
    expect(await call('update', { path: address, operations: [add('One')] })).toEqual({
      isError: true,
      text: closedTabText(address) + ' The file may have a part of this change.',
    });
  });

  it('below workspace cannot be used when it was never open', async () => {
    const plan = inWorkspace('docs', 'plan.ai-board');
    await putBoard(plan, 'Plan');
    const before = readFileSync(plan.fsPath, 'utf8');
    const planPath = '/workspace/docs/plan.ai-board';
    const closed = { isError: true, text: closedTabText(planPath) };
    expect(await call('get', { path: planPath })).toEqual(closed);
    expect(await call('update', { path: planPath, operations: [add('One')] })).toEqual(closed);
    expect((await call('list', {})).text).not.toContain('plan.ai-board');
    expect(readFileSync(plan.fsPath, 'utf8')).toBe(before);
  });

  it('is not made with "create"', async () => {
    for (const newPath of [address, '/workspace/docs/new.ai-board']) {
      const answer = await call('update', {
        path: newPath,
        create: true,
        operations: [add('One')],
      });
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('below /workspace/.aitools/');
    }
    expect(readFileSync(outsideFile, 'utf8')).not.toContain('One');
  });

  it.skipIf(noLinks)('is not used after an agent put a link in its place', async () => {
    const plan = inWorkspace('docs', 'plan.ai-board');
    await putBoard(plan, 'Plan');
    openTab(plan);
    const secret = at('secret', 'secret.ai-board');
    await putBoard(secret, 'Private board');
    const before = readFileSync(secret.fsPath, 'utf8');
    const planPath = '/workspace/docs/plan.ai-board';
    const closed = { isError: true, text: closedTabText(planPath) };

    host.beforeRead = async () => {
      await fs.rm(plan.fsPath);
      await fs.symlink(secret.fsPath, plan.fsPath);
    };
    expect(await call('get', { path: planPath })).toEqual(closed);
    expect(await call('update', { path: planPath, operations: [add('One')] })).toEqual(closed);
    expect(readFileSync(secret.fsPath, 'utf8')).toBe(before);
    expect((await call('list', {})).text).not.toContain('Private board');
  });

  it('counts for the limits of the calls', async () => {
    const texts: string[] = [];
    for (let i = 0; i < 4; i++) {
      texts.push((await call('get', { path: address })).text);
    }
    expect(texts[2]).toContain('"Shop"');
    expect(texts[3]).toBe(SAME_ANSWER_TEXT);

    closeTab(outsideBoard);
    for (let i = 0; i < 300; i++) {
      await call('update', { path: address, operations: [add('One')] });
    }
    expect(await call('update', { path: address, operations: [add('One')] })).toEqual({
      isError: true,
      text: LIMIT_TEXT,
    });
  });
});

describe('agentPlacesOfBoard', () => {
  const placesOf = async (uri: vscode.Uri): Promise<string[][]> =>
    (await agentPlacesOfBoard(uri)).map((place) => [place.folder.name, place.path]);

  it('gives only its own environment for a board of .aitools, also when it is open', async () => {
    await addEnvironment('other');
    const web = inWorkspace('.aitools', 'boards', 'web.ai-board');
    openTab(web);
    expect(await placesOf(web)).toEqual([['env', WEB]]);
  });

  it('gives all environments for a shared board, each with its own path', async () => {
    await addEnvironment('other');
    const plan = inWorkspace('docs', 'plan.ai-board');
    await putBoard(plan, 'Plan');
    openTab(plan);
    expect(await placesOf(outsideBoard)).toEqual([
      ['env', address],
      ['other', address],
    ]);
    expect(await placesOf(plan)).toEqual([
      ['env', '/workspace/docs/plan.ai-board'],
      ['other', expect.stringMatching(/^[/]vscode-tabs[/][0-9a-f]{8}[/]plan[.]ai-board$/)],
    ]);
  });

  it('gives none after the tab closed', async () => {
    closeTab(outsideBoard);
    expect(await placesOf(outsideBoard)).toEqual([]);
  });
});
