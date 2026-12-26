// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/boardUiVscode')>('./helpers/boardUiVscode')
  ).fakeVscode(),
);

import { BoardService } from '../src/boards/boardService';
import { emptyBoard, writeBoard } from '../src/boards/format';
import {
  boardFileName,
  createBoard,
  openBoard,
  openBoardAsJson,
} from '../src/commands/boardCommands';
import { TabInputCustom, resetUi, ui } from './helpers/boardUiVscode';
import { host, resetHost, uriOf } from './helpers/boardVscode';

let root: string;
let boards: string;
let service: BoardService;

async function environment(name: string): Promise<void> {
  await fs.mkdir(path.join(root, name, 'workspace', '.aitools'), { recursive: true });
  await fs.writeFile(path.join(root, name, 'docker-compose.yaml'), '');
  host.progress.folders.push({ uri: uriOf(root, name), name });
}

beforeEach(async () => {
  resetHost();
  resetUi();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-board-cmd-')));
  boards = path.join(root, 'env', 'workspace', '.aitools', 'boards');
  service = new BoardService();
});

afterEach(async () => {
  service.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('boardFileName', () => {
  it.each([
    ['Web shop!', 'web-shop'],
    ['  Über Café & Straße  ', 'uber-cafe-strasse'],
    ['Smørrebrød Łódź', 'smorrebrod-lodz'],
    ['../..', 'board'],
    ['日本', 'board'],
    ['con', 'con-board'],
    [`${'a'.repeat(59)} b`, 'a'.repeat(59)],
    ['x'.repeat(200), 'x'.repeat(60)],
  ])('%s becomes %s', (title, name) => {
    expect(boardFileName(title)).toBe(name);
  });
});

describe('createBoard', () => {
  it('writes into .aitools/boards, never over a file, and opens the board', async () => {
    await environment('env');
    ui.inputBox.mockResolvedValue('Web shop!');
    await createBoard(service);
    await createBoard(service);
    expect((await fs.readdir(boards)).sort()).toEqual(['web-shop-2.ai-board', 'web-shop.ai-board']);
    const board = JSON.parse(
      await fs.readFile(path.join(boards, 'web-shop.ai-board'), 'utf8'),
    ) as unknown;
    expect(board).toMatchObject({ title: 'Web shop!', agentAccess: true, cards: [] });
    expect(host.progress.executeCommand).toHaveBeenLastCalledWith(
      'vscode.openWith',
      uriOf(boards, 'web-shop-2.ai-board'),
      'aitoolbelt.board',
    );
    expect(ui.quickPick).not.toHaveBeenCalled();
    expect(ui.openDialog).not.toHaveBeenCalled();
  });

  it('asks for the environment when there is more than one', async () => {
    await environment('env');
    await environment('two');
    ui.quickPick.mockImplementation((items) => Promise.resolve((items as unknown[])[1]));
    ui.inputBox.mockResolvedValue('Plan');
    await createBoard(service);
    const folder = path.join(root, 'two', 'workspace', '.aitools', 'boards');
    expect(await fs.readdir(folder)).toEqual(['plan.ai-board']);
  });

  it('asks for a folder without an environment', async () => {
    ui.openDialog.mockResolvedValue([uriOf(root)]);
    ui.inputBox.mockResolvedValue('Plan');
    await createBoard(service);
    expect(await fs.readdir(root)).toEqual(['plan.ai-board']);
  });

  it('writes nothing when the user cancels', async () => {
    await environment('env');
    await createBoard(service);
    await expect(fs.readdir(boards)).rejects.toThrow();
    expect(host.progress.executeCommand).not.toHaveBeenCalled();
  });

  it('checks the title in the Input Box', async () => {
    await environment('env');
    await createBoard(service);
    const [options] = ui.inputBox.mock.calls[0] as [{ validateInput: (v: string) => unknown }];
    expect(options.validateInput('Plan')).toBeUndefined();
    for (const wrong of ['  ', 'a'.repeat(201), 'a\u{202e}b']) {
      expect(options.validateInput(wrong)).toEqual(expect.any(String));
    }
  });

  it('throws the reason when the board cannot be written', async () => {
    await environment('env');
    host.progress.trusted = false;
    ui.inputBox.mockResolvedValue('Plan');
    await expect(createBoard(service)).rejects.toThrow(
      'You did not trust this folder. Trust it to change the board.',
    );
  });
});

describe('openBoard', () => {
  it('offers to create a board when there is none', async () => {
    await environment('env');
    await openBoard(service);
    expect(host.progress.message).toHaveBeenCalledWith('info', expect.any(String), 'Create Board');
    expect(ui.quickPick).not.toHaveBeenCalled();

    host.progress.message.mockResolvedValue('Create Board');
    ui.inputBox.mockResolvedValue('Plan');
    await openBoard(service);
    expect(await fs.readdir(boards)).toEqual(['plan.ai-board']);
  });

  it('lists the boards of all environments with title and folder', async () => {
    await environment('env');
    await environment('two');
    await fs.mkdir(boards, { recursive: true });
    await fs.writeFile(path.join(boards, 'a.ai-board'), writeBoard(emptyBoard('Shop'), ''));
    const other = path.join(root, 'two', 'workspace', '.aitools', 'b.ai-board');
    await fs.writeFile(other, 'broken');
    ui.quickPick.mockImplementation(async (items) => (await (items as Promise<unknown[]>))[0]);
    await openBoard(service);
    const items = await (ui.quickPick.mock.calls[0]?.[0] as Promise<object[]>);
    expect(items).toMatchObject([
      { label: 'Shop', description: '/workspace/.aitools/boards', detail: 'env' },
      { label: 'b.ai-board', description: '/workspace/.aitools', detail: 'two' },
    ]);
    expect(host.progress.executeCommand).toHaveBeenCalledWith(
      'vscode.openWith',
      uriOf(boards, 'a.ai-board'),
      'aitoolbelt.board',
    );
  });
});

describe('openBoard with a file', () => {
  it('goes back from the JSON to the board without a list', async () => {
    const uri = uriOf(root, 'a.ai-board');
    await openBoard(service, uri);
    expect(host.progress.executeCommand.mock.calls).toEqual([
      ['vscode.openWith', uri, 'aitoolbelt.board', 1],
    ]);
    expect(ui.quickPick).not.toHaveBeenCalled();
    expect(host.progress.message).not.toHaveBeenCalled();
  });
});

describe('openBoardAsJson', () => {
  it('opens the board of the active tab in the text editor', async () => {
    const uri = uriOf(root, 'a.ai-board');
    host.progress.activeInput = new TabInputCustom(uri, 'aitoolbelt.board');
    await openBoardAsJson();
    expect(host.progress.executeCommand).toHaveBeenCalledWith('vscode.openWith', uri, 'default', 1);
  });

  it('warns for another file', async () => {
    await openBoardAsJson(uriOf(root, 'a.json'));
    expect(host.progress.message).toHaveBeenCalledWith('warning', expect.any(String));
    expect(host.progress.executeCommand).not.toHaveBeenCalled();
  });
});
