// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Which workflow files of .aitools/api belong to an OpenAPI file. The files are real.

import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/tabsVscode')>('./helpers/tabsVscode')
  ).fakeVscode(),
);

import { setSharedFiles, SharedFiles } from '../src/openTabs/sharedFiles';
import { LinkedFileList, linkedFiles } from '../src/workflows/linkedFiles';
import { isWorkflowsMessage } from '../src/workflows/protocol';
import { host, uriOf } from './helpers/boardVscode';
import { makeFolders, type PromptFolders } from './helpers/promptVscode';
import { closeTab, memento, openTab, resetTabs } from './helpers/tabsVscode';

const noLinks = process.platform === 'win32';

let folders: PromptFolders;
let aitools: string;
/** <env>/workspace/prompts/api.yaml */
let openApi: vscode.Uri;

const uri = (...parts: [string, ...string[]]): vscode.Uri => uriOf(...parts) as never;

/** A workflow file below .aitools. */
function put(name: string, openapi: string | undefined, ...titles: string[]): void {
  const file = path.join(aitools, name);
  mkdirSync(path.dirname(file), { recursive: true });
  const workflows = titles.map((title, index) => ({
    id: 'w' + String(index),
    title,
    steps: [],
  }));
  writeFileSync(file, JSON.stringify({ version: 1, openapi, workflows }));
}

const listed = async (file = openApi): Promise<{ name: string; titles: string[] }[]> =>
  (await linkedFiles(uri(folders.env), file)).map(({ name, titles }) => ({ name, titles }));
const names = async (file = openApi): Promise<string[]> =>
  (await listed(file)).map(({ name }) => name);

beforeEach(() => {
  resetTabs();
  folders = makeFolders();
  aitools = path.join(folders.env, 'workspace', '.aitools');
  writeFileSync(path.join(folders.prompts, 'api.yaml'), 'openapi: 3.1.0\n');
  openApi = uri(folders.prompts, 'api.yaml');
});

afterEach(() => {
  rmSync(folders.root, { recursive: true, force: true });
});

describe('linkedFiles', () => {
  it('has the files whose link leads to the OpenAPI file, with their titles', async () => {
    put('api/shop.http-workflows', '../../prompts/api.yaml', 'Buy', 'Cancel');
    put('api/team/more.http-workflows', '../../../prompts/api.yaml');
    put('api/other.http-workflows', '../../prompts/other.yaml', 'Other');
    put('api/api.http-workflows', undefined, 'Only the same name');
    writeFileSync(path.join(aitools, 'api', 'broken.http-workflows'), '{');
    expect(await listed()).toEqual([
      { name: 'shop.http-workflows', titles: ['Buy', 'Cancel'] },
      { name: 'team/more.http-workflows', titles: [] },
    ]);
    const [first] = await linkedFiles(uri(folders.env), openApi);
    expect(first?.uri.fsPath).toBe(uri(aitools, 'api', 'shop.http-workflows').fsPath);
  });

  it('looks only in .aitools/api, also for the limit', async () => {
    for (let index = 0; index < 200; index++) {
      put(`a${String(index)}.http-workflows`, '../prompts/api.yaml', 'Outside');
    }
    put('boards/shop.http-workflows', '../../prompts/api.yaml', 'Outside');
    put('api/shop.http-workflows', '../../prompts/api.yaml', 'Buy');
    expect(await names()).toEqual(['shop.http-workflows']);
  });

  it('does not list the neighbor file, because the client shows it already', async () => {
    mkdirSync(path.join(aitools, 'api'));
    writeFileSync(path.join(aitools, 'api', 'shop.yaml'), 'openapi: 3.1.0\n');
    put('api/shop.http-workflows', './shop.yaml', 'Buy');
    put('api/second.http-workflows', './shop.yaml', 'Cancel');
    expect(await names(uri(aitools, 'api', 'shop.yaml'))).toEqual(['second.http-workflows']);
  });

  it.skipIf(noLinks)('does not follow symbolic links', async () => {
    mkdirSync(path.join(aitools, 'api'));
    const outside = path.join(folders.outside, 'x.http-workflows');
    writeFileSync(
      outside,
      JSON.stringify({ version: 1, openapi: '../../prompts/api.yaml', workflows: [] }),
    );
    symlinkSync(outside, path.join(aitools, 'api', 'x.http-workflows'));
    expect(await names()).toEqual([]);
  });

  it('cuts a long title', async () => {
    put('api/shop.http-workflows', '../../prompts/api.yaml', 'x'.repeat(201), 'y'.repeat(200));
    expect((await listed())[0]?.titles).toEqual(['x'.repeat(200) + '...', 'y'.repeat(200)]);
  });

  it('has only the first titles, and the number of the others', async () => {
    put('api/five.http-workflows', '../../prompts/api.yaml', '1', '2', '3', '4', '5');
    put('api/seven.http-workflows', '../../prompts/api.yaml', '1', '2', '3', '4', '5', '6', '7');
    const files = await linkedFiles(uri(folders.env), openApi);
    expect(files).toMatchObject([
      { titles: ['1', '2', '3', '4', '5'], more: 0 },
      { titles: ['1', '2', '3', '4', '5'], more: 2 },
    ]);
  });

  it('is empty without .aitools/api', async () => {
    expect(await names()).toEqual([]);
  });
});

it('says that agents can use the workflows of a file outside of .aitools while it is open', async () => {
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  const shared = new SharedFiles(memento(), () => []);
  setSharedFiles(shared);
  const post = vi.fn();
  const list = new LinkedFileList(openApi, post);
  try {
    openTab(openApi, { viewType: 'aitoolbelt.apiClient' });
    await list.start();
    expect(post).toHaveBeenLastCalledWith({ type: 'linked', files: [], isVisibleToAgents: true });
    closeTab(openApi);
    await list.start();
    expect(post).toHaveBeenLastCalledWith({ type: 'linked', files: [], isVisibleToAgents: false });
  } finally {
    list.dispose();
    shared.dispose();
    setSharedFiles(undefined);
  }
});

it('checks the place and the name of the file in the message', () => {
  expect(isWorkflowsMessage({ type: 'openLinked', index: 0, name: 'a' })).toBe(true);
  for (const index of [-1, 0.5, '0', undefined]) {
    expect(isWorkflowsMessage({ type: 'openLinked', index, name: 'a' })).toBe(false);
  }
  for (const name of ['', 1, undefined]) {
    expect(isWorkflowsMessage({ type: 'openLinked', index: 0, name })).toBe(false);
  }
});
