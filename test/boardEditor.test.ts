// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

const mocks = vi.hoisted(() => ({
  targets: [] as unknown[],
  pick: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  send: vi.fn<(...args: unknown[]) => Promise<void>>(),
  userName: vi.fn<(folder: string | undefined) => Promise<string>>(),
}));

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/tabsVscode')>('./helpers/tabsVscode')
  ).fakeVscode(),
);
vi.mock('../src/prompts/targets', () => ({
  findAgentTargets: () => mocks.targets,
  pickAgentTarget: mocks.pick,
  sendToTarget: mocks.send,
}));
vi.mock('../src/boards/author', () => ({ userName: mocks.userName }));

import { registerBoardEditor } from '../src/boards/boardEditor';
import { BoardService } from '../src/boards/boardService';
import { emptyBoard, writeBoard } from '../src/boards/format';
import { type BoardFromWebview, type BoardToWebview, sendText } from '../src/boards/protocol';
import type { Actor, Board, BoardOperation } from '../src/boards/types';
import { setSharedFiles, SharedFiles } from '../src/openTabs/sharedFiles';
import { TabInputCustom, TabInputText, ui } from './helpers/boardUiVscode';
import { type FakeDocument, host, openDocument, uriOf } from './helpers/boardVscode';
import type { FakeUri } from './helpers/fakeUri';
import { FakeEmitter } from './helpers/progressVscode';
import { changeSetting, closeTab, memento, openTab, resetTabs } from './helpers/tabsVscode';

const agent: Actor = { kind: 'agent', name: 'Claude Code' };
const add = (title: string): BoardOperation => ({ op: 'add', type: 'task', title });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

type BoardMessage = Extract<BoardToWebview, { type: 'board' }>;

let root: string;
let aitools: string;
let file: string;
let service: BoardService;
let stored: Map<string, unknown>;

interface View {
  posted: BoardToWebview[];
  document: FakeDocument;
  send: (message: BoardFromWebview | Record<string, unknown>) => void;
  dispose: () => void;
}

const disposers: (() => void)[] = [];

async function openView(boardFile: string | FakeUri = file, viewColumn = 1): Promise<View> {
  const document = await openDocument(typeof boardFile === 'string' ? uriOf(boardFile) : boardFile);
  const context = {
    subscriptions: [],
    extensionUri: uriOf(root, 'extension'),
    workspaceState: {
      get: (key: string) => stored.get(key),
      update: (key: string, value: unknown) => {
        stored.set(key, value);
        return Promise.resolve();
      },
    },
  };
  registerBoardEditor(context as unknown as vscode.ExtensionContext, service);
  const provider = host.progress.providers.get(
    'aitoolbelt.board',
  ) as vscode.CustomTextEditorProvider;
  const posted: BoardToWebview[] = [];
  const messages = new FakeEmitter();
  const closed = new FakeEmitter();
  const panel = {
    viewColumn,
    onDidDispose: closed.event,
    webview: {
      options: {},
      html: '',
      cspSource: 'source',
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: messages.event,
      postMessage: (message: BoardToWebview) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
  };
  await provider.resolveCustomTextEditor(
    document as unknown as vscode.TextDocument,
    panel as unknown as vscode.WebviewPanel,
    {} as vscode.CancellationToken,
  );
  const dispose = (): void => {
    closed.fire(undefined);
  };
  disposers.push(dispose);
  return {
    posted,
    document,
    dispose,
    send: (message) => {
      messages.fire(message);
    },
  };
}

const boards = (view: View): BoardMessage[] =>
  view.posted.filter((message) => message.type === 'board');
const last = <T extends BoardToWebview['type']>(
  view: View,
  type: T,
): Extract<BoardToWebview, { type: T }> | undefined =>
  view.posted.findLast((message) => message.type === type) as
    Extract<BoardToWebview, { type: T }> | undefined;
const answer = <T extends BoardToWebview['type']>(view: View, type: T) =>
  vi.waitFor(() => {
    const message = last(view, type);
    expect(message).toBeDefined();
    return message as Extract<BoardToWebview, { type: T }>;
  });
/** Long enough for the 50 ms of the view and the reads behind it. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));
const disk = (): Promise<string> => fs.readFile(file, 'utf8');
const inBoardTab = (view: View): void => {
  host.progress.activeInput = new TabInputCustom(view.document.uri, 'aitoolbelt.board');
};

async function ready(boardFile: string | FakeUri = file, viewColumn = 1): Promise<View> {
  const view = await openView(boardFile, viewColumn);
  view.send({ type: 'ready' });
  await vi.waitFor(() => {
    expect(view.posted.length).toBeGreaterThan(0);
  });
  return view;
}

beforeEach(async () => {
  resetTabs();
  mocks.targets = [{}];
  mocks.pick.mockReset().mockResolvedValue('target');
  mocks.send.mockReset().mockResolvedValue(undefined);
  mocks.userName.mockReset().mockResolvedValue('Sam');
  stored = new Map();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-board-editor-')));
  aitools = path.join(root, 'env', 'workspace', '.aitools', 'boards');
  await fs.mkdir(aitools, { recursive: true });
  await fs.writeFile(path.join(root, 'env', 'docker-compose.yaml'), '');
  host.progress.folders = [{ uri: uriOf(root, 'env'), name: 'env' }];
  file = path.join(aitools, 'shop.ai-board');
  await fs.writeFile(file, writeBoard(emptyBoard('Shop'), ''));
  service = new BoardService();
});

afterEach(async () => {
  disposers.splice(0).forEach((dispose) => {
    dispose();
  });
  service.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('the board view', () => {
  it('sends one board message with a revision for every card', async () => {
    await service.apply(uriOf(file) as unknown as vscode.Uri, [add('One'), add('Two')], agent);
    const view = await ready();
    await settle();
    expect(view.posted).toHaveLength(1);
    const [message] = boards(view);
    expect(Object.keys(message?.revisions ?? {})).toEqual(['1', '2']);
    expect(message).toMatchObject({
      uri: uriOf(file).toString(),
      access: 'on',
      canSend: true,
      view: {
        filter: { text: '', types: [], priorities: [], blocked: false },
        collapsed: [],
        withoutEpicCollapsed: false,
      },
    });
    expect(message?.boardRevision).toMatch(/^[0-9a-f]{6}$/);
    expect(message?.readOnly).toBeUndefined();
  });

  it('shows an empty file as an empty board and writes it with the first card', async () => {
    await fs.writeFile(file, '');
    const view = await ready();
    expect(boards(view)[0]?.board.cards).toEqual([]);
    expect(await disk()).toBe('');
    view.send({ type: 'apply', request: 1, operations: [add('One')] });
    expect(await answer(view, 'applied')).toMatchObject({ ok: true, added: [1] });
    expect(await disk()).toContain('"One"');
  });

  it('shows the error of a broken file and never changes it', async () => {
    await fs.writeFile(file, '<<<<<<< HEAD\n{}');
    const view = await ready();
    expect(last(view, 'error')).toMatchObject({ reason: 'broken' });
    view.send({ type: 'apply', request: 7, operations: [add('One')] });
    expect(await answer(view, 'applied')).toMatchObject({ request: 7, ok: false });
    expect(await disk()).toBe('<<<<<<< HEAD\n{}');
  });

  it('applies the changes of the view as the user and asks for the name once', async () => {
    const view = await ready();
    view.send({ type: 'apply', request: 4, operations: [add('One')] });
    expect(await answer(view, 'applied')).toEqual({
      type: 'applied',
      request: 4,
      ok: true,
      added: [1],
    });
    view.send({ type: 'apply', request: 5, operations: [add('Two')] });
    await vi.waitFor(() => {
      expect(last(view, 'applied')?.request).toBe(5);
    });
    expect(await disk()).toContain('"kind": "user",\n        "name": "Sam"');
    expect(mocks.userName).toHaveBeenCalledTimes(1);
    expect(mocks.userName).toHaveBeenCalledWith(uriOf(root, 'env').fsPath);
  });

  it('asks for the name without a folder outside of an environment', async () => {
    host.progress.folders = [{ uri: uriOf(root), name: 'root' }];
    await fs.rm(path.join(root, 'env', 'docker-compose.yaml'));
    const view = await ready();
    view.send({ type: 'apply', request: 1, operations: [add('One')] });
    await answer(view, 'applied');
    expect(mocks.userName).toHaveBeenCalledWith(undefined);
  });

  it('runs no Git in an untrusted window', async () => {
    host.progress.trusted = false;
    const view = await ready();
    view.send({ type: 'apply', request: 1, operations: [add('One')] });
    expect(await answer(view, 'applied')).toEqual({
      type: 'applied',
      request: 1,
      ok: false,
      error: 'You did not trust this folder. Trust it to change the board.',
    });
    expect(mocks.userName).not.toHaveBeenCalled();
  });

  it('sends the new board before the answer, also for two applies in a row', async () => {
    const view = await ready();
    for (const [request, title] of [
      [1, 'One'],
      [2, 'Two'],
    ] as const) {
      view.send({ type: 'apply', request, operations: [add(title)] });
      await vi.waitFor(() => {
        expect(last(view, 'applied')?.request).toBe(request);
      });
    }
    await settle();
    expect(
      view.posted.map((message) =>
        message.type === 'board' ? message.board.cards.length : message.type,
      ),
    ).toEqual([0, 1, 'applied', 2, 'applied']);
  });

  it('shows the card of each answer when two applies overlap', async () => {
    const view = await ready();
    view.send({ type: 'apply', request: 1, operations: [add('One')] });
    view.send({ type: 'apply', request: 2, operations: [add('Two')] });
    await vi.waitFor(() => {
      expect(view.posted.filter((message) => message.type === 'applied')).toHaveLength(2);
    });
    view.posted.forEach((message, index) => {
      if (message.type === 'applied' && message.ok) {
        const before = view.posted.slice(0, index).findLast((other) => other.type === 'board');
        expect(before?.board.cards.map((card) => card.id)).toContain(message.added[0]);
      }
    });
  });

  it('answers a refused change with the error', async () => {
    const view = await ready();
    view.send({ type: 'apply', request: 2, operations: [{ op: 'delete', id: 9 }] });
    expect(await answer(view, 'applied')).toMatchObject({ request: 2, ok: false });
  });

  it.each([
    ['mixed', true],
    ['unclear', true],
    ['stillUnsaved', true],
    ['notSaved', undefined],
  ] as const)('says that a change may be saved after "%s": %s', async (code, mayBeSaved) => {
    const view = await ready();
    vi.spyOn(service, 'apply').mockResolvedValue({ ok: false, code, error: 'Error.' });
    view.send({ type: 'apply', request: 3, operations: [add('One')] });
    const applied = await answer(view, 'applied');
    expect(applied).toMatchObject({ request: 3, ok: false });
    expect(applied).toHaveProperty('error');
    expect('mayBeSaved' in applied ? applied.mayBeSaved : undefined).toBe(mayBeSaved);
  });

  it('ignores messages that are not valid', async () => {
    const view = await ready();
    view.send({ type: 'apply', request: -1, operations: [add('One')] });
    await settle();
    expect(view.posted).toHaveLength(1);
  });

  it('sends the board again when the file changes on disk', async () => {
    const view = await ready();
    await fs.writeFile(file, writeBoard(emptyBoard('Other'), ''));
    host.progress.watcher.fire(uriOf(file));
    await vi.waitFor(() => {
      expect(last(view, 'board')?.board.title).toBe('Other');
    });
  });

  it('shows the last good board read-only while the user types', async () => {
    const view = await ready();
    view.document.type('{ "half');
    await vi.waitFor(() => {
      expect(last(view, 'board')?.readOnly).toContain('unsaved');
    });
    expect(last(view, 'board')?.board.title).toBe('Shop');
    expect(view.posted.some((message) => message.type === 'error')).toBe(false);
  });

  it('is read-only in an untrusted window', async () => {
    host.progress.trusted = false;
    const view = await ready();
    expect(boards(view)[0]?.readOnly).toContain('trust');
    expect(boards(view)[0]?.board.title).toBe('Shop');
  });

  it('is read-only when the file is gone', async () => {
    const view = await ready();
    await fs.rm(file);
    host.progress.watcher.fire(uriOf(file));
    await vi.waitFor(() => {
      expect(last(view, 'board')?.readOnly).toContain('does not exist');
    });
  });

  it('says that agents cannot use a board outside of .aitools', async () => {
    const outside = path.join(root, 'env', 'workspace', 'plan.ai-board');
    await fs.writeFile(outside, writeBoard(emptyBoard('Plan'), ''));
    const view = await ready(outside);
    expect(boards(view)[0]).toMatchObject({ access: 'outside', canSend: false });
    view.send({ type: 'sendToAgent', id: 1 });
    await settle();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('keeps the view state and checks it when it is read', async () => {
    const key = `aitoolbelt.boardView:${uriOf(file).toString()}`;
    stored.set(key, { filter: 'wrong' });
    const view = await ready();
    expect(boards(view)[0]?.view.collapsed).toEqual([]);
    const state = {
      filter: { text: 'x', types: [], priorities: [], blocked: true },
      collapsed: [3],
      withoutEpicCollapsed: true,
    };
    view.send({ type: 'view', view: state });
    view.send({ type: 'ready' });
    await vi.waitFor(() => {
      expect(last(view, 'board')?.view).toEqual(state);
    });
    expect(stored.get(key)).toEqual(state);
  });

  it('sends nothing after it is closed', async () => {
    const view = await ready();
    view.document.type(writeBoard(emptyBoard('Other'), ''));
    view.dispose();
    await settle();
    expect(view.posted).toHaveLength(1);
  });

  it('opens the file as JSON', async () => {
    const view = await ready();
    view.send({ type: 'openJson' });
    await vi.waitFor(() => {
      expect(host.progress.executeCommand).toHaveBeenCalledWith(
        'vscode.openWith',
        view.document.uri,
        'default',
        1,
      );
    });
  });
});

describe('undo and redo', () => {
  async function changed(actor: 'user' | Actor = 'user'): Promise<View> {
    const view = await ready();
    if (actor === 'user') {
      view.send({ type: 'apply', request: 1, operations: [add('One')] });
      await answer(view, 'applied');
    } else {
      await service.apply(view.document.uri as unknown as vscode.Uri, [add('One')], actor);
    }
    await settle();
    return view;
  }

  it('saves after an undo and a redo in the board tab', async () => {
    const view = await changed();
    inBoardTab(view);
    view.document.undo();
    await vi.waitFor(async () => {
      expect(await disk()).not.toContain('"One"');
    });
    expect(view.document.isDirty).toBe(false);
    view.document.redo();
    await vi.waitFor(async () => {
      expect(await disk()).toContain('"One"');
    });
    expect(host.progress.message).not.toHaveBeenCalled();
  });

  it('does not save its own changes again', async () => {
    const saveUndo = vi.spyOn(service, 'saveUndo');
    const view = await ready();
    inBoardTab(view);
    view.send({ type: 'apply', request: 1, operations: [add('One')] });
    await answer(view, 'applied');
    await settle();
    expect(saveUndo).not.toHaveBeenCalled();
    expect(host.progress.message).not.toHaveBeenCalled();
  });

  it('says that an undo took back a change of an agent', async () => {
    const view = await changed(agent);
    inBoardTab(view);
    view.document.undo();
    await vi.waitFor(() => {
      expect(host.progress.message).toHaveBeenCalledWith(
        'info',
        'Undid a change of Claude Code. Use Redo to bring it back.',
      );
    });
  });

  it.each(['undo', 'typing'])('does not save %s in the text editor', async (kind) => {
    const view = await changed(agent);
    host.progress.activeInput = new TabInputText(view.document.uri);
    const before = await disk();
    if (kind === 'undo') {
      view.document.undo();
    } else {
      view.document.type('{ "half');
    }
    await vi.waitFor(() => {
      expect(last(view, 'board')?.readOnly).toBeDefined();
    });
    await settle();
    expect(await disk()).toBe(before);
    expect(host.progress.message).not.toHaveBeenCalled();
  });
});

describe('typing and undo', () => {
  const titled = (title: string): string => writeBoard(emptyBoard(title), '');

  it('does not save typed text with an undo in the board tab', async () => {
    const view = await ready();
    await settle();
    view.document.type(titled('Half ty'));
    view.document.type(titled('Half typed title'));
    await settle();
    inBoardTab(view);
    const before = await disk();
    view.document.undo();
    await settle();
    expect(await disk()).toBe(before);
    expect(last(view, 'board')?.readOnly).toBeDefined();
    view.document.redo();
    await settle();
    expect(await disk()).toBe(before);
  });

  it('does not save it at once after the typing', async () => {
    const view = await ready();
    await settle();
    inBoardTab(view);
    const before = await disk();
    view.document.type(titled('Half ty'));
    view.document.type(titled('Half typed title'));
    view.document.undo();
    await settle();
    expect(await disk()).toBe(before);
  });

  it('does not save it in a tab that opens after the typing', async () => {
    const document = await openDocument(uriOf(file));
    document.type(titled('Half ty'));
    document.type(titled('Half typed title'));
    const view = await ready();
    inBoardTab(view);
    const before = await disk();
    view.document.undo();
    await settle();
    expect(await disk()).toBe(before);
  });

  it('saves an undo again after the user saved', async () => {
    const view = await ready();
    view.document.type(titled('Typed'));
    await settle();
    await view.document.save();
    await settle();
    view.send({ type: 'apply', request: 1, operations: [add('One')] });
    await answer(view, 'applied');
    inBoardTab(view);
    view.document.undo();
    await vi.waitFor(async () => {
      expect(await disk()).not.toContain('"One"');
    });
    expect(await disk()).toContain('Typed');
  });

  it('saves the undo of a change right after it', async () => {
    const view = await ready();
    await settle();
    inBoardTab(view);
    await service.apply(view.document.uri as unknown as vscode.Uri, [add('One')], agent);
    view.document.undo();
    await vi.waitFor(async () => {
      expect(await disk()).not.toContain('"One"');
    });
  });

  it('saves an undo after VS Code loaded the file again', async () => {
    const view = await ready();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fs.writeFile(file, titled('From outside'));
    await view.document.reload();
    await settle();
    await service.apply(view.document.uri as unknown as vscode.Uri, [add('One')], agent);
    await settle();
    inBoardTab(view);
    view.document.undo();
    await vi.waitFor(async () => {
      expect(await disk()).not.toContain('"One"');
    });
  });
});

describe('undo and redo by the step', () => {
  const titled = (title: string): string => writeBoard(emptyBoard(title), '');
  const title = async (): Promise<string | undefined> => (JSON.parse(await disk()) as Board).title;
  const uri = (view: View): vscode.Uri => view.document.uri as unknown as vscode.Uri;

  async function inTab(): Promise<View> {
    const view = await ready();
    await settle();
    inBoardTab(view);
    return view;
  }

  async function step(view: View, kind: 'undo' | 'redo', times = 1): Promise<void> {
    for (let i = 0; i < times; i++) {
      view.document[kind]();
    }
    await settle();
  }

  const asksToSave = (view: View): void => {
    expect(last(view, 'board')?.readOnly).toContain('Save the file');
  };

  it('does not save a typed step with a redo', async () => {
    const view = await inTab();
    view.document.type(titled('Half ty'));
    await settle();
    await step(view, 'undo');
    await step(view, 'redo');
    expect(await title()).toBe('Shop');
    asksToSave(view);
  });

  it('does not save one of two typed steps with a redo', async () => {
    const view = await inTab();
    view.document.type(titled('H'));
    view.document.type(titled('Half'));
    await settle();
    await step(view, 'undo', 2);
    await step(view, 'redo');
    expect(await title()).toBe('Shop');
    asksToSave(view);
  });

  it('does not save a text that the user never saved', async () => {
    const view = await inTab();
    view.document.type(titled('H'));
    view.document.type(titled('Half typed'));
    await view.document.save();
    await settle();
    await step(view, 'undo');
    expect(await title()).toBe('Half typed');
    asksToSave(view);
  });

  it('saves the undo of a board change at once after typing and a save', async () => {
    const view = await inTab();
    view.document.type(titled('Typed'));
    await view.document.save();
    await service.apply(uri(view), [add('One')], agent);
    await step(view, 'undo');
    expect(await disk()).not.toContain('"One"');
    expect(view.document.isDirty).toBe(false);
  });

  it('saves the redo of a change of an agent, without a message about an undo', async () => {
    const view = await inTab();
    await service.apply(uri(view), [add('One')], agent);
    await step(view, 'undo');
    expect(host.progress.message).toHaveBeenCalledTimes(1);
    await step(view, 'redo');
    expect(await disk()).toContain('"One"');
    expect(view.document.isDirty).toBe(false);
    expect(host.progress.message).toHaveBeenCalledTimes(1);
  });
});

describe('undo while the text changes again', () => {
  const titled = (title: string): string => writeBoard(emptyBoard(title), '');
  const board = async (): Promise<Board> => JSON.parse(await disk()) as Board;
  const uri = (view: View): vscode.Uri => view.document.uri as unknown as vscode.Uri;

  async function inTab(): Promise<View> {
    const view = await ready();
    await settle();
    inBoardTab(view);
    return view;
  }

  it('does not save a typed step with two quick undos', async () => {
    const view = await inTab();
    view.document.type(titled('H'));
    view.document.type(titled('Half typed'));
    await view.document.save();
    await service.apply(uri(view), [add('One')], agent);
    await settle();
    const before = await disk();
    view.document.undo();
    view.document.undo();
    await settle();
    expect((await board()).title).toBe('Half typed');
    expect(await disk()).toBe(before);
    expect(host.progress.message).not.toHaveBeenCalled();
  });

  it('does not save text that is typed right after an undo', async () => {
    const view = await inTab();
    await service.apply(uri(view), [add('One')], agent);
    await settle();
    const before = await disk();
    view.document.undo();
    view.document.type(titled('Half typed'));
    await settle();
    expect(await disk()).toBe(before);
    expect(host.progress.message).not.toHaveBeenCalled();
  });

  it('saves two quick undos of two changes', async () => {
    const view = await inTab();
    const before = await disk();
    await service.apply(uri(view), [add('One')], agent);
    await service.apply(uri(view), [add('Two')], agent);
    await settle();
    view.document.undo();
    view.document.undo();
    await settle();
    expect(await disk()).toBe(before);
    expect(view.document.isDirty).toBe(false);
  });
});

describe('undo with a formatter that runs in each save', () => {
  const SAVE_AS_IT_IS = 'workbench.action.files.saveWithoutFormatting';
  const titles = async (): Promise<string[]> =>
    (JSON.parse(await disk()) as Board).cards.map((card) => card.title);

  /** VS Code gives the change of a formatter an undo step of its own. */
  function formatWith(format: (text: string) => string): void {
    host.save.mockImplementation((document) => {
      const text = format(document.getText());
      if (text !== document.getText()) {
        document.type(text);
      }
      return Promise.resolve(true);
    });
  }

  async function inTab(): Promise<View> {
    const view = await ready();
    await settle();
    inBoardTab(view);
    host.progress.executeCommand.mockImplementation(async (command: unknown) => {
      if (command === 'undo' && view.document.undoCount > 0) {
        view.document.undo();
      }
      if (command === 'redo') {
        view.document.redo();
      }
      if (command === SAVE_AS_IT_IS) {
        host.save.mockResolvedValueOnce(true);
        await view.document.save();
      }
    });
    return view;
  }

  const change = async (view: View, title: string): Promise<void> => {
    const { uri } = view.document;
    const result = await service.apply(uri as unknown as vscode.Uri, [add(title)], agent);
    expect(result.ok).toBe(true);
    await settle();
  };

  async function step(view: View, kind: 'undo' | 'redo', wanted: string[]): Promise<void> {
    view.document[kind]();
    await settle();
    expect(await titles()).toEqual(wanted);
    expect(view.document.getText()).toBe(await disk());
    expect(view.document.isDirty).toBe(false);
    expect(last(view, 'board')?.readOnly).toBeUndefined();
    expect(last(view, 'board')?.board.cards.map((card) => card.title)).toEqual(wanted);
  }

  it('undoes and redoes several changes when each save gives another layout', async () => {
    // Another layout than JSON.stringify, for example of Prettier.
    formatWith((text) =>
      text.replace(/\{\s+("kind": "\w+"),\s+("name": "[^"]*")\s+\}/g, '{ $1, $2 }'),
    );
    const view = await inTab();
    await change(view, 'One');
    await change(view, 'Two');
    await change(view, 'Three');
    expect(await disk()).toContain('{ "kind": "agent", "name": "Claude Code" }');
    for (let round = 0; round < 2; round++) {
      await step(view, 'undo', ['One', 'Two']);
      await step(view, 'undo', ['One']);
      await step(view, 'undo', []);
      await step(view, 'redo', ['One']);
      await step(view, 'redo', ['One', 'Two']);
      await step(view, 'redo', ['One', 'Two', 'Three']);
    }
    expect(host.progress.message.mock.calls.filter(([kind]) => kind !== 'info')).toEqual([]);
    // One message for each undo.
    expect(host.progress.message).toHaveBeenCalledTimes(6);
  });

  it('undoes the first change of a file that the formatter did not see before', async () => {
    formatWith((text) => (text.endsWith('\n') ? text : text + '\n'));
    const original = (await disk()).trimEnd();
    await fs.writeFile(file, original);
    const view = await inTab();
    await change(view, 'One');
    await change(view, 'Two');
    for (let round = 0; round < 2; round++) {
      await step(view, 'undo', ['One']);
      await step(view, 'undo', []);
      // The formatter must not run here: its step would end the redo.
      expect(await disk()).toBe(original);
      await step(view, 'redo', ['One']);
      await step(view, 'redo', ['One', 'Two']);
    }
    await step(view, 'undo', ['One']);
    await change(view, 'Three');
    expect(await titles()).toEqual(['One', 'Three']);
  });

  it('saves the document itself when another tab is active by then', async () => {
    formatWith((text) => (text.endsWith('\n') ? text : text + '\n'));
    await fs.writeFile(file, (await disk()).trimEnd());
    const view = await inTab();
    await change(view, 'One');
    host.progress.executeCommand.mockImplementation((command: unknown) => {
      if (command === 'undo') {
        view.document.undo();
        host.progress.activeInput = new TabInputText(uriOf(root, 'other.txt'));
      }
      return Promise.resolve(undefined);
    });
    await step(view, 'undo', []);
    // The command would save the other file.
    expect(host.progress.executeCommand.mock.calls).toEqual([['undo']]);
  });

  /** The board itself writes each list on lines of its own, so only the old text has another layout. */
  const listOnOneLine =
    '{\n  "version": 1,\n  "title": "Shop",\n  "nextId": 1,\n  "x": [1, 2],\n  "cards": []\n}\n';
  const standard = (text: string): string => JSON.stringify(JSON.parse(text), null, 2) + '\n';

  it.each([[['One']], [['One', 'Two']]])(
    'redoes %j of a file that only the formatter would change',
    async (names) => {
      formatWith(standard);
      await fs.writeFile(file, listOnOneLine);
      const view = await inTab();
      for (const name of names) {
        await change(view, name);
      }
      for (let round = 0; round < 2; round++) {
        for (let count = names.length - 1; count >= 0; count--) {
          await step(view, 'undo', names.slice(0, count));
        }
        expect(await disk()).toBe(listOnOneLine);
        for (let count = 1; count <= names.length; count++) {
          await step(view, 'redo', names.slice(0, count));
        }
      }
    },
  );

  it('saves the board also when the tab changes at the moment of the command', async () => {
    formatWith(standard);
    await fs.writeFile(file, listOnOneLine);
    const view = await inTab();
    await change(view, 'One');
    host.progress.executeCommand.mockImplementation((command: unknown) => {
      if (command === SAVE_AS_IT_IS) {
        // VS Code saves the other file.
        host.progress.activeInput = new TabInputText(uriOf(root, 'other.txt'));
      }
      return Promise.resolve(undefined);
    });
    await step(view, 'undo', []);
    expect(host.progress.executeCommand.mock.calls).toEqual([[SAVE_AS_IT_IS]]);
    expect(host.progress.message.mock.calls.filter(([kind]) => kind !== 'info')).toEqual([]);
  });

  it('does not run the formatter for an undo that comes during the save', async () => {
    formatWith(standard);
    await fs.writeFile(file, listOnOneLine);
    const view = await inTab();
    await change(view, 'One');
    await change(view, 'Two');
    host.duringWrite = (document) => {
      document.undo();
    };
    await step(view, 'undo', []);
    expect(await disk()).toBe(listOnOneLine);
    await step(view, 'redo', ['One']);
    await step(view, 'redo', ['One', 'Two']);
  });

  it('redoes one change when the formatter is off by then', async () => {
    formatWith((text) => (text.endsWith('\n') ? text : text + '\n'));
    await fs.writeFile(file, (await disk()).trimEnd());
    const view = await inTab();
    const uri = view.document.uri as unknown as vscode.Uri;
    // Twice the same text: this operation writes no time.
    const hide = async (): Promise<void> => {
      const user = { kind: 'user', name: 'Sam' } as const;
      expect(await service.apply(uri, [{ op: 'access', value: false }], user)).toMatchObject({
        ok: true,
      });
      await settle();
    };
    await hide();
    view.document.undo();
    await settle();
    host.save.mockReset().mockResolvedValue(true);
    await hide();
    const user = { kind: 'user', name: 'Sam' } as const;
    expect(await service.apply(uri, [add('One')], user)).toMatchObject({ ok: true });
    await settle();
    await step(view, 'undo', []);
    await step(view, 'undo', []);
    await step(view, 'redo', []);
    expect(JSON.parse(await disk())).toMatchObject({ agentAccess: false });
    await step(view, 'redo', ['One']);
  });

  it('still does not save a text that the user typed and never saved', async () => {
    formatWith((text) => (text.endsWith('\n') ? text : text + '\n'));
    const view = await inTab();
    view.document.type(writeBoard(emptyBoard('H'), '').trimEnd());
    view.document.type(writeBoard(emptyBoard('Half typed'), '').trimEnd());
    await view.document.save();
    await settle();
    const before = await disk();
    for (let count = 0; count < 2; count++) {
      view.document.undo();
      await settle();
      expect(await disk()).toBe(before);
      expect(last(view, 'board')?.readOnly).toContain('Save the file');
    }
    expect(host.progress.executeCommand).not.toHaveBeenCalled();
  });
});

describe('two groups, saves and other events', () => {
  async function agentChange(view: View): Promise<void> {
    await service.apply(view.document.uri as unknown as vscode.Uri, [add('One')], agent);
    await settle();
  }

  it('gives one message for an undo with the board in two groups', async () => {
    const first = await ready(file, 1);
    await ready(file, 2);
    await agentChange(first);
    const saveUndo = vi.spyOn(service, 'saveUndo');
    inBoardTab(first);
    first.document.undo();
    await settle();
    expect(saveUndo).toHaveBeenCalledTimes(1);
    expect(host.progress.message).toHaveBeenCalledTimes(1);
  });

  it('does not say that an undo worked when its save fails', async () => {
    const view = await ready();
    await agentChange(view);
    inBoardTab(view);
    host.save.mockResolvedValue(false);
    view.document.undo();
    await settle();
    expect(host.progress.message.mock.calls.map(([kind]) => kind)).toEqual(['warning']);
  });

  it('shows the error of a change when the tab is closed meanwhile', async () => {
    const view = await ready();
    view.send({ type: 'apply', request: 1, operations: [{ op: 'delete', id: 9 }] });
    view.dispose();
    await vi.waitFor(() => {
      expect(host.progress.message).toHaveBeenCalledWith(
        'error',
        'AI ToolBelt: Card #9 does not exist any more. Load the board again.',
      );
    });
  });

  it('is read-only for a board that is not on a disk', async () => {
    const view = await ready(uriOf(file).with({ scheme: 'git' }));
    expect(boards(view)[0]?.readOnly).toContain('disk');
    expect(boards(view)[0]?.canSend).toBe(false);
  });

  it('removes all listeners when the tab is closed', async () => {
    const counts = (): number[] =>
      [host.progress.changeDocument, host.saved, host.progress.watcher, ui.trust, ui.folders].map(
        (emitter) => emitter.count,
      );
    const before = counts();
    const view = await ready();
    expect(counts()).not.toEqual(before);
    view.dispose();
    expect(counts()).toEqual(before);
  });

  it.each(['trust', 'folders'] as const)('becomes editable after the %s event', async (event) => {
    host.progress.trusted = false;
    const view = await ready();
    expect(boards(view)[0]?.readOnly).toBeDefined();
    host.progress.trusted = true;
    ui[event].fire(undefined);
    await vi.waitFor(() => {
      expect(boards(view).length).toBeGreaterThan(1);
    });
    expect(last(view, 'board')?.readOnly).toBeUndefined();
  });

  it('becomes editable after a save', async () => {
    const view = await ready();
    view.document.type(writeBoard(emptyBoard('Typed'), ''));
    await vi.waitFor(() => {
      expect(last(view, 'board')?.readOnly).toBeDefined();
    });
    await view.document.save();
    await vi.waitFor(() => {
      expect(last(view, 'board')?.readOnly).toBeUndefined();
    });
  });
});

describe('texts for the user', () => {
  it('has a finished text for a refused change', async () => {
    const view = await ready();
    view.send({ type: 'apply', request: 1, operations: [{ op: 'delete', id: 9 }] });
    expect(await answer(view, 'applied')).toMatchObject({
      error: 'Card #9 does not exist any more. Load the board again.',
    });
  });

  it('has a text and the technical detail for a broken file', async () => {
    await fs.writeFile(file, '{');
    const view = await ready();
    expect(last(view, 'error')?.detail).toBe(
      'This file is not a valid board. Open it as JSON and repair it.\nThe file is not valid JSON.',
    );
  });
});

describe('send to agent', () => {
  async function withCard(): Promise<View> {
    await service.apply(uriOf(file) as unknown as vscode.Uri, [add('One')], agent);
    return ready();
  }

  it('sends one line after the pick, and only after a click', async () => {
    const view = await withCard();
    await settle();
    expect(mocks.send).not.toHaveBeenCalled();
    view.send({ type: 'sendToAgent', id: 1 });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(mocks.send).toHaveBeenCalledWith(
      'target',
      sendText('/workspace/.aitools/boards/shop.ai-board', 1),
      true,
    );
  });

  it('says when no agent is open', async () => {
    mocks.targets = [];
    const view = await withCard();
    view.send({ type: 'sendToAgent', id: 1 });
    await vi.waitFor(() => {
      expect(host.progress.message).toHaveBeenCalledWith('info', expect.stringContaining('agent'));
    });
    expect(mocks.pick).not.toHaveBeenCalled();
  });
});

describe('a board that is shared as a tab', () => {
  let shared: SharedFiles;
  let outside: vscode.Uri;

  beforeEach(async () => {
    shared = new SharedFiles(memento(), () => []);
    setSharedFiles(shared);
    outside = uriOf(root, 'outside', 'plan.ai-board') as unknown as vscode.Uri;
    await openBoard(outside);
  });

  afterEach(() => {
    shared.dispose();
    setSharedFiles(undefined);
  });

  async function openBoard(uri: vscode.Uri): Promise<void> {
    await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
    await fs.writeFile(uri.fsPath, writeBoard(emptyBoard('Plan'), ''));
    await service.apply(uri, [add('One')], { kind: 'user', name: 'Sam' });
    openTab(uri, { viewType: 'aitoolbelt.board' });
  }

  async function addEnvironment(name: string): Promise<{ uri: FakeUri; name: string }> {
    await fs.mkdir(path.join(root, name, 'workspace', '.aitools'), { recursive: true });
    await fs.writeFile(path.join(root, name, 'docker-compose.yaml'), '');
    const folder = { uri: uriOf(root, name), name };
    host.progress.folders.push(folder);
    return folder;
  }

  it('has the switch for agents and can send its cards', async () => {
    const view = await ready(outside.fsPath);
    expect(boards(view)[0]).toMatchObject({ access: 'on', canSend: true });
    await service.apply(outside, [{ op: 'access', value: false }], { kind: 'user', name: 'Sam' });
    await vi.waitFor(() => {
      expect(last(view, 'board')).toMatchObject({ access: 'off', canSend: false });
    });
  });

  it('changes the switch when the user turns sharing off or on', async () => {
    const view = await ready(outside.fsPath);
    changeSetting('aitoolbelt.openTabs.share', false);
    await vi.waitFor(() => {
      expect(last(view, 'board')).toMatchObject({ access: 'outside', canSend: false });
    });
    changeSetting('aitoolbelt.openTabs.share', true);
    await vi.waitFor(() => {
      expect(last(view, 'board')).toMatchObject({ access: 'on', canSend: true });
    });
  });

  it('is outside when the window has no environment', async () => {
    host.progress.folders = [];
    const view = await ready(outside.fsPath);
    expect(boards(view)[0]).toMatchObject({ access: 'outside', canSend: false });
  });

  it('sends the address of the tab', async () => {
    const view = await ready(outside.fsPath);
    view.send({ type: 'sendToAgent', id: 1 });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    const environment = uriOf(root, 'env') as unknown as vscode.Uri;
    const address = (await shared.addressOf(environment, outside)) ?? '';
    expect(address).toMatch(/^[/]vscode-tabs[/][0-9a-f]{8}[/]plan[.]ai-board$/);
    expect(mocks.send).toHaveBeenCalledWith('target', sendText(address, 1), true);
  });

  it('sends the path that the environment of the picked agent uses', async () => {
    const other = await addEnvironment('other');
    const plan = uriOf(root, 'other', 'workspace', 'docs', 'plan.ai-board');
    await openBoard(plan as unknown as vscode.Uri);
    const target = { folder: other };
    mocks.pick.mockResolvedValue(target);
    const view = await ready(plan);
    view.send({ type: 'sendToAgent', id: 1 });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(mocks.pick.mock.calls[0]?.[0]).toEqual(host.progress.folders);
    expect(mocks.send).toHaveBeenCalledWith(
      target,
      sendText('/workspace/docs/plan.ai-board', 1),
      true,
    );
  });

  it('sends nothing after the tab closed', async () => {
    const view = await ready(outside.fsPath);
    closeTab(outside);
    view.send({ type: 'sendToAgent', id: 1 });
    await settle();
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe('links, images and files', () => {
  it.each(['command:x', 'file:///etc/passwd', 'vscode://a/b'])(
    'shows a hint for %s and opens nothing',
    async (href) => {
      const view = await ready();
      view.send({ type: 'openLink', href });
      await vi.waitFor(() => {
        expect(host.progress.message).toHaveBeenCalledWith('info', expect.any(String));
      });
      expect(host.progress.openExternal).not.toHaveBeenCalled();
      expect(host.progress.executeCommand).not.toHaveBeenCalled();
    },
  );

  it.each(['https://a.b/x', 'mailto:a@b.c'])('opens %s in the browser', async (href) => {
    const view = await ready();
    view.send({ type: 'openLink', href });
    await vi.waitFor(() => {
      expect(host.progress.openExternal).toHaveBeenCalledWith(href);
    });
  });

  it('opens a file and shows a folder in the Explorer', async () => {
    await fs.writeFile(path.join(aitools, 'note.md'), 'x');
    await fs.mkdir(path.join(aitools, 'docs'));
    const view = await ready();
    view.send({ type: 'openLink', href: 'note.md' });
    view.send({ type: 'openLink', href: 'docs' });
    await vi.waitFor(() => {
      expect(host.progress.executeCommand).toHaveBeenCalledTimes(2);
    });
    expect(host.progress.executeCommand).toHaveBeenCalledWith(
      'vscode.open',
      uriOf(aitools, 'note.md'),
    );
    expect(host.progress.executeCommand).toHaveBeenCalledWith(
      'revealInExplorer',
      uriOf(aitools, 'docs'),
    );
  });

  it('warns about a file that is not there', async () => {
    const view = await ready();
    view.send({ type: 'openLink', href: 'none.md' });
    await vi.waitFor(() => {
      expect(host.progress.message).toHaveBeenCalledWith('warning', expect.any(String));
    });
  });

  it('sends a local image as data address', async () => {
    await fs.writeFile(path.join(aitools, 'a.png'), PNG);
    const view = await ready();
    view.send({ type: 'image', src: 'a.png' });
    expect(await answer(view, 'image')).toEqual({
      type: 'image',
      src: 'a.png',
      file: 1,
      data: `data:image/png;base64,${PNG.toString('base64')}`,
    });
  });

  it('sends an image again to a new page, but only once to the same one', async () => {
    await fs.writeFile(path.join(aitools, 'a.png'), PNG);
    const view = await ready();
    const images = () => view.posted.filter((message) => message.type === 'image');
    const ask = async (src: string, count: number): Promise<void> => {
      view.send({ type: 'image', src });
      await vi.waitFor(() => {
        expect(images()).toHaveLength(count);
      });
    };
    await ask('a.png', 1);
    await ask('./a.png', 2);
    expect(images()[1]).toEqual({ type: 'image', src: './a.png', file: 1 });
    // VS Code makes a new page when a hidden tab is shown again.
    view.send({ type: 'ready' });
    await ask('./a.png', 3);
    expect(images()[2]).toHaveProperty('data');
  });

  it('links a file of the folder without a question', async () => {
    const source = path.join(root, 'env', 'workspace', 'my [1].txt');
    await fs.writeFile(source, 'x');
    ui.openDialog.mockResolvedValue([uriOf(source)]);
    const view = await ready();
    view.send({ type: 'attachFile', request: 3 });
    expect(await answer(view, 'attached')).toEqual({
      type: 'attached',
      request: 3,
      markdown: '[my \\[1\\].txt](../../my%20%5B1%5D.txt)',
    });
    expect(host.progress.message).not.toHaveBeenCalled();
  });

  it('asks before it copies a file from outside, and copies nothing on Cancel', async () => {
    const source = path.join(root, 'secret.png');
    await fs.writeFile(source, PNG);
    ui.openDialog.mockResolvedValue([uriOf(source)]);
    const view = await ready();
    view.send({ type: 'attachFile', request: 1 });
    expect(await answer(view, 'attached')).toEqual({ type: 'attached', request: 1 });
    expect(host.progress.message).toHaveBeenCalledWith(
      'warning',
      expect.stringContaining('secret.png'),
      { modal: true },
      'Copy',
    );
    expect(await fs.readdir(aitools)).toEqual(['shop.ai-board']);

    host.progress.message.mockResolvedValue('Copy');
    view.send({ type: 'attachFile', request: 2 });
    await vi.waitFor(() => {
      expect(last(view, 'attached')).toEqual({
        type: 'attached',
        request: 2,
        markdown: '![secret.png](shop.files/secret.png)',
      });
    });
    expect(await fs.readFile(path.join(aitools, 'shop.files', 'secret.png'))).toEqual(PNG);
  });

  it('copies a file from outside only up to 20 MB', async () => {
    const limit = 20 * 1024 * 1024;
    const source = path.join(root, 'big.bin');
    await fs.writeFile(source, '');
    await fs.truncate(source, limit + 1);
    ui.openDialog.mockResolvedValue([uriOf(source)]);
    host.progress.message.mockResolvedValue('Copy');
    const view = await ready();
    view.send({ type: 'attachFile', request: 1 });
    expect(await answer(view, 'attached')).toEqual({ type: 'attached', request: 1 });
    expect(host.progress.message.mock.calls).toEqual([
      ['warning', expect.stringContaining('20 MB')],
    ]);
    expect(await fs.readdir(aitools)).toEqual(['shop.ai-board']);

    await fs.truncate(source, limit);
    view.send({ type: 'attachFile', request: 2 });
    await vi.waitFor(() => {
      expect(last(view, 'attached')).toEqual({
        type: 'attached',
        request: 2,
        markdown: '[big.bin](shop.files/big.bin)',
      });
    });
  });

  it('links a large file of the folder, because it is not copied', async () => {
    const source = path.join(root, 'env', 'workspace', 'big.bin');
    await fs.writeFile(source, '');
    await fs.truncate(source, 20 * 1024 * 1024 + 1);
    ui.openDialog.mockResolvedValue([uriOf(source)]);
    const view = await ready();
    view.send({ type: 'attachFile', request: 1 });
    expect(await answer(view, 'attached')).toEqual({
      type: 'attached',
      request: 1,
      markdown: '[big.bin](../../big.bin)',
    });
    expect(host.progress.message).not.toHaveBeenCalled();
  });

  it('answers when the dialog is closed', async () => {
    const view = await ready();
    view.send({ type: 'attachFile', request: 1 });
    expect(await answer(view, 'attached')).toEqual({ type: 'attached', request: 1 });
  });

  it('copies a pasted image with a name from its type', async () => {
    const view = await ready();
    view.send({ type: 'pasteImage', request: 6, data: PNG.toString('base64') });
    expect(await answer(view, 'attached')).toEqual({
      type: 'attached',
      request: 6,
      markdown: '![image.png](shop.files/image.png)',
    });
  });

  it('refuses a pasted file that is no image', async () => {
    const view = await ready();
    view.send({ type: 'pasteImage', request: 1, data: Buffer.from('<svg/>').toString('base64') });
    expect(await answer(view, 'attached')).toEqual({ type: 'attached', request: 1 });
    expect(await fs.readdir(aitools)).toEqual(['shop.ai-board']);
    expect(host.progress.message).toHaveBeenCalledWith('warning', expect.stringContaining('PNG'));
  });
});
