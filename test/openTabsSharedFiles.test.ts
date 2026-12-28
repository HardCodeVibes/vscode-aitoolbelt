// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/tabsVscode')>('./helpers/tabsVscode')
  ).fakeVscode(),
);

import {
  closedTabText,
  setSharedFiles,
  SharedFiles,
  sharedFiles,
  uriOfAgentPath,
} from '../src/openTabs/sharedFiles';
import { MAX_TAB_IDS } from '../src/openTabs/tabIds';
import { neighborOf } from '../src/workflows/workflowService';
import { host, openDocument, uriOf } from './helpers/boardVscode';
import {
  closeTab,
  memento,
  openInput,
  openTab,
  resetTabs,
  settings,
  storedUri,
  tabEvents,
  TabInputTextDiff,
} from './helpers/tabsVscode';

const noLinks = process.platform === 'win32';
const OPEN_API = 'openapi: 3.1.0\n';

let root: string;
let environment: vscode.Uri;
let state: vscode.Memento;
let used: string[];
let shared: SharedFiles;

const at = (...parts: string[]): vscode.Uri => storedUri(root, ...parts);
const outside = (...parts: string[]): vscode.Uri => at('outside', ...parts);
const inWorkspace = (...parts: string[]): vscode.Uri => at('env', 'workspace', ...parts);

async function put(uri: vscode.Uri, text = ''): Promise<void> {
  await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
  await fs.writeFile(uri.fsPath, text);
}

async function addEnvironment(name: string): Promise<vscode.Uri> {
  await put(at(name, 'docker-compose.yaml'));
  await fs.mkdir(at(name, 'workspace', '.aitools').fsPath, { recursive: true });
  host.progress.folders.push({ uri: uriOf(root, name), name });
  return at(name);
}

async function addressOf(uri: vscode.Uri): Promise<string> {
  const address = await shared.addressOf(environment, uri);
  expect(address).toBeDefined();
  return address ?? '';
}

/** The names of all shared files. */
const names = async (): Promise<string[]> =>
  (await shared.files()).map(({ uri }) => path.basename(uri.fsPath));

/** In one event, like VS Code: it comes after all files are moved. */
async function renameAll(...files: [oldUri: vscode.Uri, newUri: vscode.Uri][]): Promise<void> {
  for (const [oldUri, newUri] of files) {
    await fs.mkdir(path.dirname(newUri.fsPath), { recursive: true });
    await fs.rename(oldUri.fsPath, newUri.fsPath);
  }
  tabEvents.renamed.fire({ files: files.map(([oldUri, newUri]) => ({ oldUri, newUri })) });
}
const rename = (oldUri: vscode.Uri, newUri: vscode.Uri): Promise<void> =>
  renameAll([oldUri, newUri]);

beforeEach(async () => {
  resetTabs();
  // The temp folder of macOS is behind a link.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-open-tabs-')));
  environment = await addEnvironment('env');
  await put(outside('shop.ai-board'));
  await put(outside('shop.yaml'), OPEN_API);
  state = memento();
  used = [];
  shared = new SharedFiles(state, () => used);
});

afterEach(async () => {
  shared.dispose();
  setSharedFiles(undefined);
  await fs.rm(root, { recursive: true, force: true });
});

describe('the files of the tabs', () => {
  it('counts tabs in the background, preview tabs and custom editors, each file once', async () => {
    await put(outside('b.ai-board'));
    openTab(outside('shop.ai-board'), { viewType: 'aitoolbelt.board' });
    openTab(outside('b.ai-board'), { column: 2, isPreview: true });
    openTab(outside('shop.ai-board'), { column: 2 });

    expect(await shared.files()).toEqual([
      { uri: outside('shop.ai-board'), kind: 'board', isNeighbor: false },
      { uri: outside('b.ai-board'), kind: 'board', isNeighbor: false },
    ]);
  });

  it('does not count a diff tab, a new file without a place, or another kind of file', async () => {
    const board = outside('shop.ai-board');
    openInput(new TabInputTextDiff(board, board));
    openTab(board.with({ scheme: 'untitled' }));
    openTab(outside('notes.md'));

    expect(await shared.files()).toEqual([]);
    expect(await shared.isShared(board)).toBe(false);
  });

  it('gives only the files of one kind', async () => {
    openTab(outside('shop.ai-board'));
    openTab(outside('shop.yaml'));

    const kinds = async (kind: 'board' | 'api' | 'workflows'): Promise<string[]> =>
      (await shared.files(kind)).map((file) => file.kind);
    expect(await kinds('board')).toEqual(['board']);
    expect(await kinds('api')).toEqual(['api']);
    expect(await kinds('workflows')).toEqual(['workflows']);
  });

  it('does not count a JSON file that is no OpenAPI file, until it is one', async () => {
    const file = outside('data.json');
    await put(file, '{"name": "shop"}');
    openTab(file);
    expect(await names()).toEqual([]);

    await put(file, '{"openapi": "3.1.0"}');
    await fs.utimes(file.fsPath, new Date(), new Date(Date.now() + 5000));
    expect(await names()).toEqual(['data.json', 'data.http-workflows']);
  });

  it('does not read a named pipe, because that never ends', async () => {
    openTab(outside('shop.yaml'));
    const { FileType, workspace } = await import('vscode');
    const stat = workspace.fs.stat.bind(workspace.fs);
    const statSpy = vi.spyOn(workspace.fs, 'stat').mockImplementation(async (uri) => {
      const found = await stat(uri);
      // VS Code has the type "Unknown" for a pipe.
      return uri.path.endsWith('.yaml') ? { ...found, type: FileType.Unknown } : found;
    });
    const readSpy = vi.spyOn(workspace.fs, 'readFile');
    try {
      expect(await names()).toEqual([]);
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      statSpy.mockRestore();
      readSpy.mockRestore();
    }
  });

  it('looks at the text in the editor before the one on the disk', async () => {
    openTab(outside('shop.yaml'));
    const document = await openDocument(uriOf(root, 'outside', 'shop.yaml'));
    document.type('name: shop\n');

    expect(await names()).toEqual([]);
  });

  it('shares nothing when the setting is off or the window is not trusted', async () => {
    openTab(outside('shop.ai-board'));
    const address = await addressOf(outside('shop.ai-board'));

    settings.set('aitoolbelt.openTabs.share', false);
    expect(await shared.files()).toEqual([]);
    // As without this feature: the caller uses its own error.
    expect(await shared.resolve(environment, address, 'board', true)).toBeUndefined();

    settings.clear();
    host.progress.trusted = false;
    expect(await shared.files()).toEqual([]);
  });
});

describe('a file outside', () => {
  it('shares a board outside, and finds it again by its address', async () => {
    openTab(outside('shop.ai-board'));
    const address = (await shared.addressOf(environment, outside('shop.ai-board'))) ?? '';
    expect(address).toMatch(/^[/]vscode-tabs[/][0-9a-f]{8}[/]shop[.]ai-board$/);
    expect(await shared.resolve(environment, address, 'board', true)).toMatchObject({ ok: true });

    closeTab(outside('shop.ai-board'));
    const closed = await shared.resolve(environment, address, 'board', true);
    expect(closed).toEqual({ ok: false, error: closedTabText(address) });
    expect(JSON.stringify(closed).toLowerCase()).not.toContain(root.toLowerCase());
    expect(await shared.resolve(environment, address, 'board', false)).toMatchObject({ ok: true });
  });

  it('gives no address for a file that is not open', async () => {
    expect(await shared.addressOf(environment, outside('shop.ai-board'))).toBeUndefined();
  });

  it('refuses an unknown id, another name and another kind with the same text', async () => {
    openTab(outside('shop.ai-board'));
    const address = await addressOf(outside('shop.ai-board'));
    const folder = path.posix.dirname(address);

    for (const [wrong, kind] of [
      ['/vscode-tabs/00000000/shop.ai-board', 'board'],
      [folder + '/other.ai-board', 'board'],
      [address, 'workflows'],
    ] as const) {
      for (const mustBeOpen of [true, false]) {
        expect(await shared.resolve(environment, wrong, kind, mustBeOpen)).toEqual({
          ok: false,
          error: wrong + ' does not exist.',
        });
      }
    }
  });

  it('shares the missing workflow file beside an open OpenAPI file, with the same id', async () => {
    const workflows = outside('shop.http-workflows');
    openTab(outside('shop.yaml'));
    expect(await shared.files('workflows')).toEqual([
      { uri: workflows, kind: 'workflows', isNeighbor: true },
    ]);
    expect(workflows.toString()).toBe(neighborOf(outside('shop.yaml')).toString());
    expect(path.posix.dirname(await addressOf(workflows))).toBe(
      path.posix.dirname(await addressOf(outside('shop.yaml'))),
    );

    openTab(workflows);
    expect(await shared.files('workflows')).toEqual([
      { uri: workflows, kind: 'workflows', isNeighbor: false },
    ]);
  });

  it('does not share the OpenAPI file beside an open workflow file', async () => {
    openTab(outside('shop.http-workflows'));

    expect(await names()).toEqual(['shop.http-workflows']);
    const api = (await addressOf(outside('shop.http-workflows'))).replace(
      '.http-workflows',
      '.yaml',
    );
    expect(await shared.resolve(environment, api, 'api', true)).toEqual({
      ok: false,
      error: closedTabText(api),
    });
  });

  it('finds a name in NFD with the address in NFC', async () => {
    const file = outside('Übersicht #1.ai-board'.normalize('NFD'));
    await put(file);
    openTab(file);

    const address = await addressOf(file);
    expect(address).toBe(address.normalize('NFC'));
    for (const text of [address, address.normalize('NFD')]) {
      const found = await shared.resolve(environment, text, 'board', true);
      expect(found?.ok === true && found.value.toString()).toBe(file.toString());
    }
    expect(shared.uriOf(address)?.toString()).toBe(file.toString());
  });
});

describe.skipIf(noLinks)('a file outside behind a link', () => {
  /** The address that an agent got while the path had no link. */
  async function addressBeforeLink(file: vscode.Uri): Promise<string> {
    await put(file);
    openTab(file);
    const address = await addressOf(file);
    await fs.rm(path.dirname(file.fsPath), { recursive: true });
    return address;
  }

  async function expectNotShared(file: vscode.Uri, address: string): Promise<void> {
    expect(await shared.isShared(file)).toBe(false);
    expect(await shared.addressOf(environment, file)).toBeUndefined();
    expect(await shared.resolve(environment, address, 'board', true)).toEqual({
      ok: false,
      error: closedTabText(address),
    });
    expect(await shared.resolve(environment, address, 'board', false)).toEqual({
      ok: false,
      error: address + ' does not exist.',
    });
  }

  it('is not shared when an agent changes the folder that the link leads to', async () => {
    const file = at('mine', 'shop.ai-board');
    const address = await addressBeforeLink(file);
    await put(inWorkspace('proj', 'shop.ai-board'));
    await put(at('secret', 'shop.ai-board'));
    await fs.symlink(inWorkspace('proj').fsPath, at('mine').fsPath);
    await expectNotShared(file, address);

    await fs.rm(inWorkspace('proj').fsPath, { recursive: true });
    await fs.symlink(at('secret').fsPath, inWorkspace('proj').fsPath);
    await expectNotShared(file, address);
  });

  it('is not shared when an agent changes the file that the link leads to', async () => {
    const file = at('mine', 'one.ai-board');
    const address = await addressBeforeLink(file);
    const target = inWorkspace('one.ai-board');
    await put(target);
    await fs.mkdir(at('mine').fsPath);
    await fs.symlink(target.fsPath, file.fsPath);
    await expectNotShared(file, address);

    await fs.rm(target.fsPath);
    await fs.symlink(outside('shop.ai-board').fsPath, target.fsPath);
    await expectNotShared(file, address);
  });

  it('is not shared when the link leads to another place outside', async () => {
    await fs.symlink(outside().fsPath, at('linked').fsPath);
    openTab(at('linked', 'shop.ai-board'));
    openTab(outside('shop.ai-board'));

    expect((await shared.files()).map(({ uri }) => uri.fsPath)).toEqual([
      outside('shop.ai-board').fsPath,
    ]);
  });

  it('is shared when only a folder in the root of the disk is a link', async () => {
    openTab(outside('shop.ai-board'));
    const { FileType, workspace } = await import('vscode');
    const stat = workspace.fs.stat.bind(workspace.fs);
    // Like /var on macOS.
    const top = '/' + (outside().path.split('/')[1] ?? '');
    const spy = vi.spyOn(workspace.fs, 'stat').mockImplementation(async (uri) => {
      const found = await stat(uri);
      return uri.path === top ? { ...found, type: found.type | FileType.SymbolicLink } : found;
    });
    try {
      expect(await shared.isShared(outside('shop.ai-board'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a file below workspace', () => {
  it('has its container path', async () => {
    const file = inWorkspace('docs', 'shop.ai-board');
    const address = '/workspace/docs/shop.ai-board';
    await put(file);
    const closed = { ok: false, error: closedTabText(address) };
    expect(await shared.resolve(environment, address, 'board', true)).toEqual(closed);

    openTab(file);
    expect(await addressOf(file)).toBe(address);
    expect(await shared.resolve(environment, address, 'board', true)).toEqual({
      ok: true,
      value: file,
    });
  });

  it('does not tell if a closed file exists', async () => {
    const missing = '/workspace/docs/missing.ai-board';

    expect(await shared.resolve(environment, missing, 'board', true)).toEqual({
      ok: false,
      error: closedTabText(missing),
    });
  });

  it('is found by the NFC path when its name is in NFD', async () => {
    const file = inWorkspace('Übersicht.ai-board'.normalize('NFD'));
    await put(file);
    openTab(file);

    const address = '/workspace/' + 'Übersicht.ai-board'.normalize('NFC');
    expect(await shared.resolve(environment, address, 'board', true)).toEqual({
      ok: true,
      value: file,
    });
  });

  it.each([
    ['/workspace/.aitools/boards/shop.ai-board', 'board'],
    ['/workspace/docs/shop.txt', 'board'],
    ['/workspace/docs/shop.yaml', 'api'],
    ['/workspace/../shop.ai-board', 'board'],
    ['/etc/shop.ai-board', 'board'],
    ['docs/shop.ai-board', 'board'],
    ['/workspace/a\nb.ai-board', 'board'],
  ] as const)('leaves %j to the caller', async (address, kind) => {
    expect(await shared.resolve(environment, address, kind, true)).toBeUndefined();
    expect(await shared.resolve(environment, address, kind, false)).toBeUndefined();
  });

  it('is not shared from a folder that is not for agents', async () => {
    for (const folder of ['.aitools/bridge', 'app/node_modules', '.git']) {
      const file = inWorkspace(...folder.split('/'), 'shop.ai-board');
      await put(file);
      openTab(file);
    }

    expect(await names()).toEqual([]);
  });

  it.skipIf(noLinks)('is not shared any more when an agent makes it a link', async () => {
    const file = inWorkspace('docs', 'shop.ai-board');
    const address = '/workspace/docs/shop.ai-board';
    await put(file);
    openTab(file);
    expect(await shared.isShared(file)).toBe(true);

    await fs.rm(file.fsPath);
    await fs.symlink(outside('shop.ai-board').fsPath, file.fsPath);
    // Without .aitools the folder is no coding environment, but its agent still runs.
    for (const isEnvironment of [true, false]) {
      if (!isEnvironment) {
        await fs.rm(inWorkspace('.aitools').fsPath, { recursive: true });
      }
      expect(await shared.isShared(file)).toBe(false);
      expect(await shared.addressOf(environment, file)).toBeUndefined();
      for (const mustBeOpen of [true, false]) {
        const result = await shared.resolve(environment, address, 'board', mustBeOpen);
        expect(result?.ok).toBe(false);
        expect(result?.ok === false && result.error.toLowerCase()).not.toContain(
          root.toLowerCase(),
        );
      }
    }
  });

  it.skipIf(noLinks)('does not share a workflow file that is a link', async () => {
    await put(inWorkspace('shop.yaml'), OPEN_API);
    await fs.symlink(
      outside('shop.http-workflows').fsPath,
      inWorkspace('shop.http-workflows').fsPath,
    );
    await put(outside('shop.http-workflows'));
    openTab(inWorkspace('shop.yaml'));

    expect(await names()).toEqual(['shop.yaml']);
  });

  it.skipIf(noLinks)('does not share a link without a target', async () => {
    await put(inWorkspace('shop.yaml'), OPEN_API);
    const workflows = inWorkspace('shop.http-workflows');
    await fs.symlink(outside('missing.http-workflows').fsPath, workflows.fsPath);
    openTab(inWorkspace('shop.yaml'));

    expect(await names()).toEqual(['shop.yaml']);
    const address = '/workspace/shop.http-workflows';
    expect(await shared.resolve(environment, address, 'workflows', false)).toEqual({
      ok: false,
      error: address + ' does not exist.',
    });
  });

  it('has a tab address for the agents of another environment', async () => {
    const other = await addEnvironment('other');
    const file = at('other', 'workspace', 'shop.ai-board');
    await put(file);
    openTab(file);

    expect(await shared.addressOf(other, file)).toBe('/workspace/shop.ai-board');
    expect(await addressOf(file)).toMatch(/^[/]vscode-tabs[/]/);
  });
});

describe('ids', () => {
  it('stay the same in a new window', async () => {
    openTab(outside('shop.ai-board'));
    const address = await addressOf(outside('shop.ai-board'));

    shared.dispose();
    shared = new SharedFiles(state, () => used);
    expect(await addressOf(outside('shop.ai-board'))).toBe(address);
  });

  it('are different for calls at the same time', async () => {
    await put(outside('b.ai-board'));
    openTab(outside('shop.ai-board'));
    openTab(outside('b.ai-board'));

    const [one = '', two = ''] = await Promise.all([
      shared.addressOf(environment, outside('shop.ai-board')),
      shared.addressOf(environment, outside('b.ai-board')),
    ]);
    expect(shared.uriOf(one)?.fsPath).toBe(outside('shop.ai-board').fsPath);
    expect(shared.uriOf(two)?.fsPath).toBe(outside('b.ai-board').fsPath);
  });

  it('stay the same after a rename of the file and of its folder', async () => {
    await fs.rm(outside('shop.yaml').fsPath);
    openTab(outside('shop.ai-board'));
    const folder = path.posix.dirname(await addressOf(outside('shop.ai-board')));

    await rename(outside('shop.ai-board'), outside('store.v2.ai-board'));
    openTab(outside('store.v2.ai-board'));
    expect(await addressOf(outside('store.v2.ai-board'))).toBe(folder + '/store.v2.ai-board');

    await rename(outside(), at('my.project'));
    const moved = at('my.project', 'store.v2.ai-board');
    openTab(moved);
    expect(await addressOf(moved)).toBe(folder + '/store.v2.ai-board');
  });

  it('do not move with another file or folder of the same name', async () => {
    openTab(outside('shop.ai-board'));
    const address = await addressOf(outside('shop.ai-board'));
    await put(outside('shop.md'));
    await put(outside('shop', 'x.txt'));

    await rename(outside('shop.md'), outside('notes.md'));
    await rename(outside('shop'), outside('old'));
    expect(await addressOf(outside('shop.ai-board'))).toBe(address);
  });

  it.each(['.json', '.yml', '.JSON', '.http-workflows', '.ai-board'])(
    'stay with shop.yaml when only the %s file beside it moves',
    async (ending) => {
      const moved = outside('shop' + ending);
      await put(moved, '{"openapi": "3.1.0"}');
      openTab(outside('shop.yaml'));
      const address = await addressOf(outside('shop.yaml'));

      const target = at('b', 'shop' + ending);
      await rename(moved, target);
      openTab(target);
      const newAddress = await addressOf(target);
      expect(path.posix.dirname(newAddress)).not.toBe(path.posix.dirname(address));
      expect(shared.uriOf(newAddress)?.fsPath).toBe(target.fsPath);
      expect(await addressOf(outside('shop.yaml'))).toBe(address);
      expect(await shared.resolve(environment, address, 'api', true)).toEqual({
        ok: true,
        value: outside('shop.yaml'),
      });
    },
  );

  it('stay when VS Code did not move the workflow file', async () => {
    await put(outside('shop.http-workflows'));
    openTab(outside('shop.yaml'));
    const address = (await addressOf(outside('shop.yaml'))).replace('.yaml', '.http-workflows');

    await rename(outside('shop.yaml'), at('b', 'shop.yaml'));
    expect(await shared.resolve(environment, address, 'workflows', false)).toEqual({
      ok: true,
      value: outside('shop.http-workflows'),
    });
  });

  it.each([true, false])('move with all files of the name (in one event: %s)', async (isOne) => {
    await put(outside('shop.http-workflows'));
    await fs.rm(outside('shop.ai-board').fsPath);
    openTab(outside('shop.yaml'));
    const address = await addressOf(outside('shop.yaml'));
    const moves = ['shop.yaml', 'shop.http-workflows'].map((name): [vscode.Uri, vscode.Uri] => [
      outside(name),
      at('b', name),
    ]);

    if (isOne) {
      await renameAll(...moves);
    } else {
      for (const move of moves) {
        await renameAll(move);
      }
    }
    closeTab(outside('shop.yaml'));
    openTab(at('b', 'shop.yaml'));
    expect(await shared.resolve(environment, address, 'api', true)).toEqual({
      ok: true,
      value: at('b', 'shop.yaml'),
    });
    const workflows = address.replace('.yaml', '.http-workflows');
    expect(await shared.resolve(environment, workflows, 'workflows', true)).toEqual({
      ok: true,
      value: at('b', 'shop.http-workflows'),
    });
  });

  it('move with a file of this name that is not shared any more', async () => {
    await fs.rm(outside('shop.ai-board').fsPath);
    await put(outside('shop.md'));
    await fs.mkdir(outside('shop.json').fsPath);
    openTab(outside('shop.yaml'));
    const address = await addressOf(outside('shop.yaml'));

    await rename(outside('shop.yaml'), at('b', 'shop.yaml'));
    openTab(at('b', 'shop.yaml'));
    expect(await addressOf(at('b', 'shop.yaml'))).toBe(address);
  });

  it('are right for calls that come while the files are checked', async () => {
    await fs.rm(outside('shop.ai-board').fsPath);
    openTab(outside('shop.yaml'));
    const address = await addressOf(outside('shop.yaml'));
    let goOn = (): void => undefined;
    const waiting = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    const { workspace } = await import('vscode');
    const stat = workspace.fs.stat.bind(workspace.fs);
    const target = at('b', 'shop.yaml');
    let isFirst = true;
    const spy = vi.spyOn(workspace.fs, 'stat').mockImplementation(async (uri) => {
      if (isFirst && uri.toString() === target.toString()) {
        isFirst = false;
        await waiting;
      }
      return stat(uri);
    });
    try {
      await rename(outside('shop.yaml'), target);
      closeTab(outside('shop.yaml'));
      openTab(target);
      const answers = Promise.all([
        shared.resolve(environment, address, 'api', true),
        shared.addressOf(environment, target),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      goOn();
      expect(await answers).toEqual([{ ok: true, value: target }, address]);
    } finally {
      spy.mockRestore();
    }
  });

  it('are written only when they are new or their time is older than a minute', async () => {
    const update = vi.spyOn(state, 'update');
    const now = vi.spyOn(Date, 'now');
    try {
      openTab(outside('shop.ai-board'));
      for (const [seconds, writes] of [
        [0, 1],
        [1, 1],
        [59, 1],
        [61, 2],
        [62, 2],
      ] as const) {
        now.mockReturnValue(1_000_000 + seconds * 1000);
        await addressOf(outside('shop.ai-board'));
        expect(update).toHaveBeenCalledTimes(writes);
      }
    } finally {
      now.mockRestore();
    }
  });

  it('are not the first to go when they were used in the last minute', async () => {
    const now = vi.spyOn(Date, 'now');
    try {
      const addressAt = async (time: number, name: string): Promise<string> => {
        now.mockReturnValue(1_000_000 + time);
        const file = outside(name);
        openTab(file);
        const address = await addressOf(file);
        closeTab(file);
        return address;
      };
      const first = await addressAt(0, 'shop.ai-board');
      const second = await addressAt(1, '1.ai-board');
      for (let i = 2; i < MAX_TAB_IDS; i++) {
        await addressAt(i, `${String(i)}.ai-board`);
      }
      // No write: the stored time is younger than a minute.
      expect(await addressAt(1000, 'shop.ai-board')).toBe(first);

      await addressAt(1001, 'new.ai-board');
      expect(shared.uriOf(first)?.fsPath).toBe(outside('shop.ai-board').fsPath);
      expect(shared.uriOf(second)).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it('are kept over the limit while a suggestion uses them', async () => {
    openTab(outside('shop.ai-board'));
    const address = await addressOf(outside('shop.ai-board'));
    used = [address];

    for (let i = 0; i <= MAX_TAB_IDS; i++) {
      const file = outside(`${String(i)}.ai-board`);
      openTab(file);
      await addressOf(file);
      closeTab(file);
    }
    expect(shared.uriOf(address)?.fsPath).toBe(outside('shop.ai-board').fsPath);
  });
});

describe('closedTabText', () => {
  const text = (file: string): string =>
    `${file}: The tab of this file is closed in VS Code. Do not call this tool again for it. Tell the user to open the file.`;

  it('says only below /workspace where a new file goes', () => {
    const inside = '/workspace/docs/shop.ai-board';
    const tab = '/vscode-tabs/a1b2c3d4/shop.ai-board';
    expect(closedTabText(inside)).toBe(
      text(inside) + ' A new file goes below /workspace/.aitools.',
    );
    expect(closedTabText(tab)).toBe(text(tab));
  });
});

describe('uriOfAgentPath', () => {
  it('knows both kinds of paths, and nothing outside of them', async () => {
    openTab(outside('shop.ai-board'));
    const address = await addressOf(outside('shop.ai-board'));
    expect(uriOfAgentPath(environment, address)).toBeUndefined();

    setSharedFiles(shared);
    expect(sharedFiles()).toBe(shared);
    expect(uriOfAgentPath(environment, address)?.fsPath).toBe(outside('shop.ai-board').fsPath);
    expect(uriOfAgentPath(environment, '/workspace/docs/shop.yaml')?.fsPath).toBe(
      inWorkspace('docs', 'shop.yaml').fsPath,
    );
    expect(uriOfAgentPath(environment, '/vscode-tabs/00000000/shop.ai-board')).toBeUndefined();
    expect(uriOfAgentPath(environment, '/workspace/../../outside/shop.yaml')).toBeUndefined();
  });
});
