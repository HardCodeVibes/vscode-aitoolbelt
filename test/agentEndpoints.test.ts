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
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode(),
);

import { endpointsTool } from '../src/api/agentEndpoints';
import { draftFiles, openedFiles, rememberOpenedFile, setDraft } from '../src/api/apiState';
import { workflowsPathOf } from '../src/api/agentApiFiles';
import { type EndpointsArgs, parseEndpointsArgs } from '../src/workflows/agent/toolArgs';
import { host, resetHost, uriOf } from './helpers/boardVscode';

let root: string;
let environment: vscode.Uri;
let state: vscode.Memento;

const at = (...parts: string[]): string => path.join(root, 'env', 'workspace', ...parts);
const api = (title: string, more = ''): string =>
  'openapi: 3.1.0\ninfo: { title: ' +
  title +
  ', version: 1.10 }\npaths:\n  /a: { get: {} }\n' +
  more;

async function put(text: string, ...parts: string[]): Promise<void> {
  await fs.mkdir(path.dirname(at(...parts)), { recursive: true });
  await fs.writeFile(at(...parts), text);
}
const UNTIL_CHANGED = 'Do not call this tool with this path again until the file has changed.';
const openInClient = (file: string) =>
  setDraft(state, uriOf(file).toString(), { text: 'private draft' });
const call = (args: Partial<EndpointsArgs> = {}) =>
  endpointsTool(state, environment, { page: 1, ...args });

beforeEach(async () => {
  resetHost();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-endpoints-')));
  environment = uriOf(root, 'env') as unknown as vscode.Uri;
  await fs.mkdir(at('.aitools', 'api'), { recursive: true });
  const stored = new Map<string, unknown>();
  state = {
    get: (key: string) => stored.get(key),
    update: (key: string, value: unknown) => {
      stored.set(key, value);
      return Promise.resolve();
    },
  } as unknown as vscode.Memento;
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('the list of OpenAPI files', () => {
  it('has the files in .aitools and the ones of the client, each once', async () => {
    await put(api('Shop'), '.aitools', 'api', 'shop.yaml');
    await put('{}', '.aitools', 'api', 'shop.http-workflows');
    await put('{"name": "no API"}', '.aitools', 'other.json');
    await put(api('Users'), 'docs', 'users.yml');
    await put(api('Unknown'), 'docs', 'unknown.yml');
    await openInClient(at('docs', 'users.yml'));
    await openInClient(at('.aitools', 'api', 'shop.yaml'));
    await openInClient(at('docs', 'deleted.yml'));
    const { isError, text } = await call();
    expect(isError).toBe(false);
    expect(text.split('\n')).toEqual([
      '/workspace/.aitools/api/shop.yaml "Shop" 1.10, 1 endpoint, workflows: /workspace/.aitools/api/shop.http-workflows',
      '/workspace/docs/users.yml "Users" 1.10, 1 endpoint, workflows: /workspace/.aitools/api/users.http-workflows (missing)',
    ]);
  });

  it('has no file outside of /workspace, also not through a link', async () => {
    const outside = path.join(root, 'outside.yaml');
    await fs.writeFile(outside, api('Outside'));
    await openInClient(outside);
    if (process.platform !== 'win32') {
      await fs.symlink(outside, at('link.yaml'));
      await openInClient(at('link.yaml'));
    }
    const { text } = await call();
    expect(text).toContain('No OpenAPI file is known');
    expect(text).not.toContain('Outside');
    expect(text).not.toContain('link.yaml');
  });

  it('names a broken file with its line', async () => {
    await put('openapi: 3.1.0\ninfo: [\n', '.aitools', 'api', 'broken.yaml');
    const { text } = await call();
    expect(text).toMatch(/^\/workspace\/\.aitools\/api\/broken\.yaml cannot be read: .+line \d/);
    expect(text).toContain(UNTIL_CHANGED);
    expect(text).not.toContain(root);
  });

  it('has a file that was only opened in the client', async () => {
    await put(api('Users'), 'docs', 'users.yml');
    await rememberOpenedFile(state, uriOf(at('docs', 'users.yml')).toString());
    expect((await call()).text).toMatch(/^\/workspace\/docs\/users\.yml "Users"/);
    expect(draftFiles(state)).toEqual([]);
  });

  it('remembers the last 50 opened files, the newest first', async () => {
    for (let index = 0; index < 60; index++) {
      await rememberOpenedFile(state, 'file:///' + String(index));
    }
    await rememberOpenedFile(state, 'file:///30');
    const files = openedFiles(state);
    expect(files).toHaveLength(50);
    expect(files.slice(0, 3)).toEqual(['file:///30', 'file:///59', 'file:///58']);
    expect(new Set(files).size).toBe(50);
  });

  it('says to stop when there are more files', async () => {
    for (let index = 0; index < 51; index++) {
      await put(api('Api'), '.aitools', 'api', String(index) + '.yaml');
    }
    const { text } = await call();
    expect(text.split('\n')).toHaveLength(51);
    expect(text).toMatch(/There are more files\..+ then stop\.$/);
  });

  it('says to stop when no file is known', async () => {
    expect((await call()).text).toMatch(/Else stop\.$/);
  });

  it('knows the files of the drafts', async () => {
    expect(draftFiles(state)).toEqual([]);
    await openInClient(at('a.yaml'));
    expect(draftFiles(state)).toEqual([uriOf(at('a.yaml')).toString()]);
  });
});

describe('one OpenAPI file', () => {
  it('shows lines, or details of the endpoints', async () => {
    await put(api('Shop'), 'docs', 'shop.yaml');
    const file = '/workspace/docs/shop.yaml';
    expect((await call({ path: file })).text).toBe(
      '"Shop" 1.10, 1 endpoint, workflows: /workspace/.aitools/api/shop.http-workflows (missing)\nGET /a\nPage 1 of 1.',
    );
    expect(await call({ path: file, endpoints: ['GET /a'] })).toEqual({
      isError: false,
      text: 'GET /a\nlogin: none',
    });
    expect((await call({ path: file, endpoints: ['GET /b'] })).isError).toBe(true);
  });

  it('reads references below /workspace, and none outside of it', async () => {
    const endpoint = (name: string, ref: string) =>
      '  /' +
      name +
      ': { get: { responses: { 200: { content: { application/json: { schema: { $ref: "' +
      ref +
      '" } } } } } } }\n';
    await fs.writeFile(
      path.join(root, 'env', 'outside.yaml'),
      'properties: { private: { type: string } }',
    );
    await put('properties: { public: { type: string } }', 'parts', 'item.yaml');
    const more = endpoint('inner', '../parts/item.yaml') + endpoint('outer', '../../outside.yaml');
    await put(api('Shop', more), 'docs', 'shop.yaml');
    const { text } = await call({
      path: '/workspace/docs/shop.yaml',
      endpoints: ['GET /inner', 'GET /outer'],
    });
    expect(text).toContain('{public?: string}');
    expect(text).toContain('This file cannot be read: ../../outside.yaml');
    expect(text).not.toContain('private');
    expect(text).not.toContain(root);
  });

  it.each([
    ['/workspace/none.yaml', 'does not exist'],
    ['/workspace/folder.yaml', 'does not exist'],
    ['/workspace/other.json', 'This is no OpenAPI file.'],
  ])('refuses %s', async (file, reason) => {
    await fs.mkdir(at('folder.yaml'));
    await put('{"password": "x"}', 'other.json');
    const { isError, text } = await call({ path: file });
    expect(isError).toBe(true);
    expect(text).toContain(file);
    expect(text).toContain(reason);
    expect(text).toContain(UNTIL_CHANGED);
    expect(text).not.toContain(root);
  });

  it.skipIf(process.platform === 'win32')('refuses a link out of /workspace', async () => {
    await fs.writeFile(path.join(root, 'outside.yaml'), api('Outside'));
    await fs.symlink(path.join(root, 'outside.yaml'), at('link.yaml'));
    expect(await call({ path: '/workspace/link.yaml' })).toEqual({
      isError: true,
      text: '/workspace/link.yaml points to a file outside /workspace. ' + UNTIL_CHANGED,
    });
  });

  it.skipIf(process.platform === 'win32')('shows no host path when a file moves away', async () => {
    await put(api('Shop'), 'shop.yaml');
    host.beforeRead = async () => {
      await fs.rename(at('shop.yaml'), at('moved.yaml'));
      await fs.symlink(at('moved.yaml'), at('shop.yaml'));
    };
    const { isError, text } = await call({ path: '/workspace/shop.yaml' });
    expect(isError).toBe(true);
    expect(text).not.toContain(root);
  });
});

describe('the path for the workflows', () => {
  const API = '/workspace/.aitools/api/';
  const pathOf = (containerPath: string) => workflowsPathOf(state, environment, containerPath);
  const link = (openapi: string, name: string) =>
    put(JSON.stringify({ version: 1, openapi, workflows: [] }), '.aitools', 'api', name);

  beforeEach(async () => {
    await put(api('Shop'), 'shop', 'openapi.yaml');
    await put(api('Users'), 'users', 'openapi.yaml');
  });

  it('has the name of the folder when two known files give the same path', async () => {
    await openInClient(at('shop', 'openapi.yaml'));
    await openInClient(at('users', 'openapi.yaml'));
    const { text } = await call();
    expect(text).toContain('workflows: ' + API + 'shop-openapi.http-workflows (missing)');
    expect(text).toContain('workflows: ' + API + 'users-openapi.http-workflows (missing)');
    const alone = (await call({ path: '/workspace/shop/openapi.yaml' })).text;
    expect(alone).toContain('workflows: ' + API + 'shop-openapi.http-workflows (missing)');
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(API + 'shop-openapi.http-workflows');
  });

  it('stays the same when another file becomes known later', async () => {
    const first = await pathOf('/workspace/shop/openapi.yaml');
    expect(first).toBe(API + 'openapi.http-workflows');
    // Nobody opened it in the client.
    expect(await pathOf('/workspace/users/openapi.yaml')).toBe(
      API + 'users-openapi.http-workflows',
    );
    await openInClient(at('users', 'openapi.yaml'));
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(first);
  });

  it('is not the file that links to another OpenAPI file', async () => {
    await link('../../users/openapi.yaml', 'openapi.http-workflows');
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(API + 'shop-openapi.http-workflows');
    expect(await pathOf('/workspace/users/openapi.yaml')).toBe(API + 'openapi.http-workflows');
  });

  it('changes when its place is taken before the first workflow', async () => {
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(API + 'openapi.http-workflows');
    await link('../../users/openapi.yaml', 'openapi.http-workflows');
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(API + 'shop-openapi.http-workflows');
  });

  it('is always the file that already links to this OpenAPI file', async () => {
    await pathOf('/workspace/shop/openapi.yaml');
    await link('../../shop/openapi.yaml', 'my-tests.http-workflows');
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(API + 'my-tests.http-workflows');
    expect((await call({ path: '/workspace/shop/openapi.yaml' })).text).toContain(
      'workflows: ' + API + 'my-tests.http-workflows\n',
    );
  });

  it('uses more folders when the names of the folders are the same too', async () => {
    for (const folder of ['a', 'b']) {
      await put(api('Shop'), folder, 'shop', 'openapi.yaml');
      await openInClient(at(folder, 'shop', 'openapi.yaml'));
    }
    expect(await pathOf('/workspace/a/shop/openapi.yaml')).toBe(
      API + 'a-shop-openapi.http-workflows',
    );
    expect(await pathOf('/workspace/b/shop/openapi.yaml')).toBe(
      API + 'b-shop-openapi.http-workflows',
    );
  });

  it('keeps the place beside a file in .aitools', async () => {
    await put(api('Inside'), '.aitools', 'api', 'openapi.yaml');
    await openInClient(at('shop', 'openapi.yaml'));
    expect(await pathOf('/workspace/.aitools/api/openapi.yaml')).toBe(
      API + 'openapi.http-workflows',
    );
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(API + 'shop-openapi.http-workflows');
  });

  it('is another one for each file when agents ask at the same time', async () => {
    const paths = await Promise.all([
      pathOf('/workspace/shop/openapi.yaml'),
      pathOf('/workspace/users/openapi.yaml'),
    ]);
    expect(new Set(paths).size).toBe(2);
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(paths[0]);
    expect(await pathOf('/workspace/users/openapi.yaml')).toBe(paths[1]);
  });

  it('is still found when another call at the same time fails', async () => {
    await put(api('Billing'), 'billing', 'openapi.yaml');
    vi.spyOn(state, 'update').mockRejectedValueOnce(new Error('disk full'));
    const results = await Promise.allSettled(
      ['shop', 'users', 'billing'].map((folder) =>
        pathOf('/workspace/' + folder + '/openapi.yaml'),
      ),
    );
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    const paths = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    expect(new Set(paths).size).toBe(2);
  });

  it('changes when an OpenAPI file in .aitools gets the same place later', async () => {
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(API + 'openapi.http-workflows');
    await put(api('Inside'), '.aitools', 'api', 'openapi.yaml');
    const inside = '/workspace/.aitools/api/openapi.yaml';
    expect(await pathOf(inside)).toBe(API + 'openapi.http-workflows');
    const changed = API + 'shop-openapi.http-workflows';
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(changed);
    // The new one is remembered.
    await fs.rm(at('.aitools', 'api', 'openapi.yaml'));
    expect(await pathOf('/workspace/shop/openapi.yaml')).toBe(changed);
  });

  it('has the name of the workspace for a file directly in it', async () => {
    await put(api('Root'), 'openapi.yaml');
    await openInClient(at('shop', 'openapi.yaml'));
    expect(await pathOf('/workspace/openapi.yaml')).toBe(API + 'workspace-openapi.http-workflows');
  });
});

describe('parseEndpointsArgs', () => {
  it('reads all arguments', () => {
    expect(parseEndpointsArgs({})).toEqual({ ok: true, value: { page: 1 } });
    const filters = { tag: 'T', text: 'x', page: 2 };
    expect(
      parseEndpointsArgs({ path: '/workspace/a/../b.YAML', method: 'post', ...filters }),
    ).toEqual({ ok: true, value: { path: '/workspace/b.YAML', method: 'POST', ...filters } });
    expect(
      parseEndpointsArgs({ path: '/workspace/b.json', endpoints: ['GET /a', 'GET /a'] }),
    ).toEqual({ ok: true, value: { path: '/workspace/b.json', page: 1, endpoints: ['GET /a'] } });
  });

  it.each([
    [{ file: 'x' }, 'unknown field: file'],
    [{ path: 'b.json' }, 'path'],
    [{ path: '/etc/b.json' }, 'path'],
    [{ path: '/workspace/../b.json' }, 'path'],
    [{ path: '/workspace/b.txt' }, 'path'],
    [{ path: '/workspace/a\nb.json' }, 'path'],
    [{ tag: 'T' }, 'path is missing'],
    [{ page: 2 }, 'path is missing'],
    [{ path: '/workspace/b.json', page: 0 }, 'page'],
    [{ path: '/workspace/b.json', method: 'GET /a' }, 'method'],
    [{ path: '/workspace/b.json', endpoints: [] }, 'endpoints'],
    [{ path: '/workspace/b.json', endpoints: ['1', '2', '3', '4', '5', '6'] }, 'endpoints'],
    [{ path: '/workspace/b.json', endpoints: ['GET /a'], tag: 'T' }, 'endpoints'],
  ])('refuses %j', (args, reason) => {
    const parsed = parseEndpointsArgs(args);
    expect(parsed.ok ? '' : parsed.error).toContain(reason);
  });
});
