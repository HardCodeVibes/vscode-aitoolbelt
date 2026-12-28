// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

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

const files = vi.hoisted(() => ({ isOutside: false }));
vi.mock('../src/api/realFiles', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/api/realFiles')>();
  return {
    ...original,
    readInside: (...args: Parameters<typeof original.readInside>) =>
      files.isOutside
        ? Promise.resolve({ status: 'outside' as const })
        : original.readInside(...args),
  };
});

import { workflowsPathOf } from '../src/api/agentApiFiles';
import { endpointsTool } from '../src/api/agentEndpoints';
import { rememberOpenedFile } from '../src/api/apiState';
import { closedTabText, setSharedFiles, SharedFiles } from '../src/openTabs/sharedFiles';
import {
  type EndpointsArgs,
  parseEndpointsArgs,
  parseSubmitWorkflowArgs,
} from '../src/workflows/agent/toolArgs';
import { host, uriOf } from './helpers/boardVscode';
import { closeTab, memento, openTab, resetTabs, settings, storedUri } from './helpers/tabsVscode';

const API = '/workspace/.aitools/api/';
const ITEM = 'properties: { size: { type: string } }';
const noLinks = process.platform === 'win32';

let root: string;
let environment: vscode.Uri;
let state: vscode.Memento;
let shared: SharedFiles;
let outside: vscode.Uri;
/** Of the file outside. */
let address: string;

const at = (...parts: string[]): vscode.Uri => storedUri(root, ...parts);
const inWorkspace = (file: string): vscode.Uri => at('env', 'workspace', ...file.split('/'));
const api = (title: string, more = ''): string =>
  `openapi: 3.1.0\ninfo: { title: ${title}, version: 1.10 }\npaths:\n  /a: { get: {} }\n${more}`;
const withRef = (name: string, ref: string): string =>
  `  /${name}: { get: { responses: { 200: { content: { application/json: { schema: { $ref: "${ref}" } } } } } } }\n`;

async function put(uri: vscode.Uri, text: string): Promise<void> {
  await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
  await fs.writeFile(uri.fsPath, text);
}

const call = async (args: Partial<EndpointsArgs> = {}) => {
  const answer = await endpointsTool(state, environment, { page: 1, ...args });
  expect(answer.text.toLowerCase()).not.toContain(root.toLowerCase());
  return answer;
};
const list = async (): Promise<string> => (await call()).text;
const pathOf = (file: string): Promise<string> => workflowsPathOf(state, environment, file);

beforeEach(async () => {
  resetTabs();
  // The temp folder of macOS is behind a link.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-tab-apis-')));
  environment = at('env');
  await fs.mkdir(inWorkspace('.aitools/api').fsPath, { recursive: true });
  await fs.writeFile(at('env', 'docker-compose.yaml').fsPath, '');
  host.progress.folders.push({ uri: uriOf(root, 'env'), name: 'env' });
  outside = at('project', 'docs', 'shop.yaml');
  await put(outside, api('Shop'));
  await put(inWorkspace('docs/shop.yaml'), api('Inside'));
  state = memento();
  shared = new SharedFiles(state, () => []);
  setSharedFiles(shared);
  openTab(outside, { viewType: 'aitoolbelt.apiClient' });
  address = (await shared.addressOf(environment, outside)) ?? '';
  expect(address).toMatch(/^[/]vscode-tabs[/][0-9a-f]{8}[/]shop[.]yaml$/);
});

afterEach(async () => {
  shared.dispose();
  setSharedFiles(undefined);
  await fs.rm(root, { recursive: true, force: true });
});

describe('the list of OpenAPI files', () => {
  it('lists an OpenAPI file of an open tab with the path of its workflows', async () => {
    const line = (await list()).split('\n').find((text) => text.startsWith('/vscode-tabs/')) ?? '';
    const folder = line.slice(0, line.indexOf('/shop.yaml'));
    expect(line).toContain(', workflows: ' + folder + '/shop.http-workflows (missing)');
    expect(line.endsWith(' (open tab)')).toBe(true);
    await put(at('project', 'docs', 'shop.http-workflows'), '{}');
    expect(await list()).toContain(`, workflows: ${folder}/shop.http-workflows (open tab)`);
  });

  it('has the files of open tabs last, and each file once', async () => {
    await put(inWorkspace('.aitools/api/users.yaml'), api('Users'));
    await put(inWorkspace('docs/opened.yaml'), api('Opened'));
    await rememberOpenedFile(state, inWorkspace('docs/opened.yaml').toString());
    for (const file of ['.aitools/api/users.yaml', 'docs/opened.yaml', 'docs/shop.yaml']) {
      openTab(inWorkspace(file));
    }
    const lines = (await list()).split('\n');
    expect(lines.map((line) => [line.split(' ')[0], line.endsWith(' (open tab)')])).toEqual([
      [API + 'users.yaml', false],
      ['/workspace/docs/opened.yaml', false],
      [address, true],
      ['/workspace/docs/shop.yaml', true],
    ]);
  });

  it('leaves out a file whose tab closes during the read', async () => {
    host.beforeRead = () => {
      closeTab(outside);
    };
    const text = await list();
    expect(text).toContain('No OpenAPI file is known');
    expect(text).toContain('The user can open one as a tab in VS Code.');
    expect(text.endsWith('Else stop.')).toBe(true);
  });

  it('says that open tabs can be missing in a long list', async () => {
    for (let index = 0; index < 50; index++) {
      await put(inWorkspace('.aitools/api/a' + String(index) + '.yaml'), api('A'));
    }
    const last = (await list()).split('\n').at(-1) ?? '';
    expect(last).toContain('open tabs can be missing');
    expect(last).toContain('the user can name it');
    expect(last.endsWith('then stop.')).toBe(true);
  });

  it('has no open tabs when sharing is off', async () => {
    settings.set('aitoolbelt.openTabs.share', false);
    const text = await list();
    expect(text).toContain('No OpenAPI file is known');
    expect(text).not.toContain('tab');
    expect(text.endsWith('Else stop.')).toBe(true);
  });

  it('does not tell the agent to open a tab when the window is not trusted', async () => {
    host.progress.trusted = false;
    const text = await list();
    expect(text).toContain('No OpenAPI file is known');
    expect(text).not.toContain('tab');
  });
});

describe('an OpenAPI file of an open tab', () => {
  it('shows its endpoints and their details', async () => {
    const workflows = address.replace('.yaml', '.http-workflows');
    expect(await call({ path: address })).toEqual({
      isError: false,
      text: `"Shop" 1.10, 1 endpoint, workflows: ${workflows} (missing)\nGET /a\nPage 1 of 1.`,
    });
    expect(await call({ path: address, endpoints: ['GET /a'] })).toEqual({
      isError: false,
      text: 'GET /a\nlogin: none',
    });
  });

  it('reads a $ref in its folder, and none outside of it', async () => {
    await put(at('project', 'docs', 'item.yaml'), ITEM);
    await put(at('project', 'item.yaml'), ITEM.replace('size', 'private'));
    await put(
      outside,
      api('Shop', withRef('beside', './item.yaml') + withRef('above', '../item.yaml')),
    );
    const { text } = await call({ path: address, endpoints: ['GET /beside', 'GET /above'] });
    expect(text).toContain('{size?: string}');
    expect(text).toContain('This file cannot be read: ../item.yaml');
    expect(text).not.toContain('private');
  });

  it.skipIf(noLinks)('reads no $ref that is a link out of its folder', async () => {
    await put(at('project', 'item.yaml'), ITEM);
    await fs.symlink(at('project', 'item.yaml').fsPath, at('project', 'docs', 'link.yaml').fsPath);
    await put(outside, api('Shop', withRef('link', './link.yaml')));
    const { text } = await call({ path: address, endpoints: ['GET /link'] });
    expect(text).toContain('This file cannot be read: link.yaml');
    expect(text).not.toContain('size');
  });

  it('reads a $ref in the folder of the window that has the file', async () => {
    host.progress.folders.push({ uri: uriOf(root, 'project'), name: 'project' });
    await put(at('project', 'item.yaml'), ITEM);
    await put(outside, api('Shop', withRef('above', '../item.yaml')));
    const { text } = await call({ path: address, endpoints: ['GET /above'] });
    expect(text).toContain('{size?: string}');
  });

  it('reads no $ref out of the workspace folder of an environment without .aitools', async () => {
    // An agent there can delete .aitools.
    await put(at('second', 'docker-compose.yaml'), '');
    await put(at('second', 'private.yaml'), ITEM);
    await put(at('second', 'workspace', 'item.yaml'), ITEM);
    const file = at('second', 'workspace', 'docs', 'second.yaml');
    const refs = withRef('inside', '../item.yaml') + withRef('above', '../../private.yaml');
    await put(file, api('Second', refs));
    host.progress.folders.push({ uri: uriOf(root, 'second'), name: 'second' });
    openTab(file);
    const { text } = await call({
      path: (await shared.addressOf(environment, file)) ?? '',
      endpoints: ['GET /inside', 'GET /above'],
    });
    expect(text).toContain('{size?: string}');
    expect(text).toContain('This file cannot be read: ../../private.yaml');
  });

  it('reads a $ref in the environment folder when the file is there, not in workspace', async () => {
    await put(at('env', 'item.yaml'), ITEM);
    await put(at('item.yaml'), ITEM);
    const file = at('env', 'docs', 'notes.yaml');
    const refs = withRef('inside', '../item.yaml') + withRef('above', '../../item.yaml');
    await put(file, api('Notes', refs));
    openTab(file);
    const { text } = await call({
      path: (await shared.addressOf(environment, file)) ?? '',
      endpoints: ['GET /inside', 'GET /above'],
    });
    expect(text).toContain('{size?: string}');
    expect(text).toContain('This file cannot be read: ../../item.yaml');
  });

  it('says that its tab is closed, also when it closes during the read', async () => {
    const closed = { isError: true, text: closedTabText(address) };
    host.beforeRead = () => {
      closeTab(outside);
    };
    expect(await call({ path: address })).toEqual(closed);
    expect(await call({ path: address })).toEqual(closed);
    expect(await call({ path: address, endpoints: ['GET /a'] })).toEqual(closed);
  });

  it('does not speak of /workspace when a link leads out of its folder', async () => {
    // Only for a moment: the check of the tab would see a link that stays.
    files.isOutside = true;
    try {
      const { isError, text } = await call({ path: address });
      expect(isError).toBe(true);
      expect(text).toContain(address + ' leads to another place, for example through a link.');
      expect(text).not.toContain('/workspace');
    } finally {
      files.isOutside = false;
    }
  });

  it.skipIf(noLinks)('is not read when a link takes its place', async () => {
    await put(at('project', 'secret.yaml'), api('Secret'));
    host.beforeRead = async () => {
      await fs.rm(outside.fsPath);
      await fs.symlink(at('project', 'secret.yaml').fsPath, outside.fsPath);
    };
    for (let count = 0; count < 2; count++) {
      const { isError, text } = await call({ path: address });
      expect(isError).toBe(true);
      expect(text).not.toContain('Secret');
    }
  });

  it('does not exist with an unknown id, another name, or when sharing is off', async () => {
    const missing = async (file: string) => {
      const { isError, text } = await call({ path: file });
      expect(isError).toBe(true);
      expect(text).toContain(`${file} does not exist. Do not call this tool`);
    };
    await missing('/vscode-tabs/00000000/shop.yaml');
    await missing(address.replace('shop', 'other'));
    settings.set('aitoolbelt.openTabs.share', false);
    await missing(address);
  });
});

it('reads a file below /workspace without a tab', async () => {
  const { isError, text } = await call({ path: '/workspace/docs/shop.yaml' });
  expect(isError).toBe(false);
  expect(text).toContain('"Inside" 1.10');
});

describe('the path for the workflows of a file below /workspace', () => {
  const FILE = '/workspace/docs/shop.yaml';
  const BESIDE = '/workspace/docs/shop.http-workflows';

  it('is the one beside it, also after the tab closes', async () => {
    await put(inWorkspace('docs/shop.http-workflows'), '{}');
    openTab(inWorkspace('docs/shop.yaml'));
    expect(await pathOf(FILE)).toBe(BESIDE);
    closeTab(inWorkspace('docs/shop.yaml'));
    expect(await pathOf(FILE)).toBe(BESIDE);
  });

  it('is in .aitools when the file beside it is missing or not shared', async () => {
    openTab(inWorkspace('docs/shop.yaml'));
    expect(await pathOf(FILE)).toBe(API + 'shop.http-workflows');
    await put(inWorkspace('other/users.yaml'), api('Users'));
    await put(inWorkspace('other/users.http-workflows'), '{}');
    expect(await pathOf('/workspace/other/users.yaml')).toBe(API + 'users.http-workflows');
  });

  it('stays the one that an agent already got', async () => {
    expect(await pathOf(FILE)).toBe(API + 'shop.http-workflows');
    await put(inWorkspace('docs/shop.http-workflows'), '{}');
    openTab(inWorkspace('docs/shop.yaml'));
    expect(await pathOf(FILE)).toBe(API + 'shop.http-workflows');
  });

  it('is the file in .aitools that links to it, not the one beside it', async () => {
    const link = JSON.stringify({ version: 1, openapi: '../../docs/shop.yaml', workflows: [] });
    await put(inWorkspace('.aitools/api/tests.http-workflows'), link);
    await put(inWorkspace('docs/shop.http-workflows'), '{}');
    openTab(inWorkspace('docs/shop.yaml'));
    expect(await pathOf(FILE)).toBe(API + 'tests.http-workflows');
  });

  it('has the same name when a file outside with this name is open', async () => {
    // The name would be "docs-shop" when the file outside counted.
    expect(await list()).toContain(address);
    expect(await pathOf(FILE)).toBe(API + 'shop.http-workflows');
  });
});

describe('the arguments of the tools', () => {
  it('accept a tab address as it is', () => {
    const tab = '/vscode-tabs/a1b2c3d4/shop.yaml';
    expect(parseEndpointsArgs({ path: tab })).toEqual({ ok: true, value: { path: tab, page: 1 } });
    const file = '/vscode-tabs/a1b2c3d4/shop.http-workflows';
    expect(parseSubmitWorkflowArgs({ path: file, workflow: {}, openapi: tab })).toEqual({
      ok: true,
      value: { path: file, workflow: {}, openapi: tab },
    });
  });

  it.each([
    '/vscode-tabs/a1b2c3d4/shop.http-workflows',
    '/vscode-tabs/wrong/shop.yaml',
    '/vscode-tabs/a1b2c3d4/../shop.yaml',
  ])('refuse %s as an OpenAPI file', (file) => {
    const parsed = parseEndpointsArgs({ path: file });
    expect(parsed.ok ? '' : parsed.error).toContain('path must be');
  });
});
