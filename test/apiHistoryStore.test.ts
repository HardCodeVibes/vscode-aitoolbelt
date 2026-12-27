// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/progressVscode')>('./helpers/progressVscode')
  ).fakeVscode(),
);

import * as fakeVscode from 'vscode';

import { buildRequest } from '../src/api/build';
import { type HistoryEntry, HistoryStore } from '../src/api/historyStore';
import { maskResponse, maskText } from '../src/api/mask';
import type { ApiResponse } from '../src/api/types';
import { uriOf } from './helpers/progressVscode';

const FILE = 'file:///w/shop-api.yaml';
const OTHER = 'file:///w/other.yaml';
const NOW = 1_800_000_000_000;
const MB = 1024 * 1024;
const HOUR = 3_600_000;

type NewEntry = Omit<HistoryEntry, 'id'>;

let root: string;
let store: HistoryStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'api-history-'));
  store = open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const open = () => new HistoryStore(uriOf(root, 'api-history') as unknown as vscode.Uri);
const folderOf = (fileKey: string) =>
  path.join(root, 'api-history', createHash('sha256').update(fileKey).digest('hex'));
const filesOf = async (fileKey: string) => (await fs.readdir(folderOf(fileKey))).sort();

const response = (body: Uint8Array, more: Partial<ApiResponse> = {}): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [
    ['Set-Cookie', 'a=1'],
    ['set-cookie', 'b=2'],
  ],
  body,
  durationMs: 12,
  url: 'https://a.test/x',
  redirects: 1,
  ...more,
});

const entry = (more: Partial<NewEntry> = {}): NewEntry => ({
  at: NOW,
  method: 'POST',
  url: 'https://a.test/x',
  text: 'POST /x\n\nä',
  values: { a: '1', __proto__x: 'ü' },
  server: 'https://a.test',
  response: response(Uint8Array.of(0, 1, 0xff, 0xe4, 10, 13)),
  ...more,
});

describe('add, read and list', () => {
  it('writes an entry and reads it again with the same bytes', async () => {
    const id = await store.add(FILE, entry());
    const read = await open().read(FILE, id);
    expect(read).toEqual({
      id,
      ...entry(),
      response: { ...entry().response, body: read?.response?.body },
    });
    expect([...(read?.response?.body ?? [])]).toEqual([0, 1, 0xff, 0xe4, 10, 13]);
    expect(await filesOf(FILE)).toEqual([`${id}.body`, `${id}.json`]);
  });

  it('keeps an entry without a response, and one with an empty body', async () => {
    const error = { id: 'timeout' as const, message: 'a.test:443: No data' };
    const rest = entry({ error });
    delete rest.response;
    delete rest.server;
    const failed = await store.add(FILE, rest);
    expect(await store.read(FILE, failed)).toEqual({ id: failed, ...rest });
    const empty = await store.add(FILE, entry({ response: response(new Uint8Array()) }));
    expect((await store.read(FILE, empty))?.response?.body).toHaveLength(0);
    expect((await store.list(FILE)).map(({ size }) => size)).toEqual([0, 0]);
  });

  it('lists the newest first, without text, values and response', async () => {
    const old = await store.add(FILE, entry({ at: NOW - 5 }));
    const middle = await store.add(FILE, entry());
    const error = { id: 'network' as const, message: 'x' };
    const failed = entry({ at: NOW + 5, error });
    delete failed.response;
    const newest = await store.add(FILE, failed);
    const line = { method: 'POST', url: 'https://a.test/x', server: 'https://a.test' };
    expect(await store.list(FILE)).toEqual([
      { id: newest, at: NOW + 5, ...line, error, size: 0 },
      { id: middle, at: NOW, ...line, status: 200, durationMs: 12, size: 6 },
      { id: old, at: NOW - 5, ...line, status: 200, durationMs: 12, size: 6 },
    ]);
  });

  it('has nothing for a file without a history', async () => {
    expect(await store.list(FILE)).toEqual([]);
    expect(await store.read(FILE, `${NOW}-00000000-0000-4000-8000-000000000000`)).toBeUndefined();
    await store.delete(FILE);
  });

  it('keeps the files apart', async () => {
    const id = await store.add(FILE, entry());
    expect(await store.list(OTHER)).toEqual([]);
    expect(await store.read(OTHER, id)).toBeUndefined();
    await store.add(OTHER, entry());
    await store.delete(OTHER);
    expect(await store.list(FILE)).toHaveLength(1);
  });

  it('stores only the known parts of an entry', async () => {
    const secretTexts = ['T0KEN-abcdef'];
    const more = {
      ...entry(),
      secretTexts,
      response: { ...response(new Uint8Array()), secretTexts },
    };
    const id = await store.add(FILE, more);
    expect(await fs.readFile(path.join(folderOf(FILE), `${id}.json`), 'utf8')).not.toContain(
      'T0KEN',
    );
  });

  it('gives the error of the disk, and leaves nothing behind', async () => {
    const rename = vi
      .spyOn(fakeVscode.workspace.fs, 'rename')
      .mockRejectedValue(new Error('disk full'));
    await expect(store.add(FILE, entry())).rejects.toThrow('disk full');
    expect(rename).toHaveBeenCalledOnce();
    expect(await filesOf(FILE)).toEqual([]);
  });
});

describe('several windows', () => {
  it('two stores on one folder that add at the same time keep both entries', async () => {
    const other = open();
    const ids = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        (index % 2 === 0 ? store : other).add(
          FILE,
          entry({ at: NOW + index, text: String(index) }),
        ),
      ),
    );
    const lines = await store.list(FILE);
    expect(lines.map(({ id }) => id).sort()).toEqual(ids.sort());
    const texts = await Promise.all(lines.map(({ id }) => store.read(FILE, id)));
    expect(new Set(texts.map((item) => item?.text)).size).toBe(20);
  });

  it('lists the history when another window makes the folder at the same time', async () => {
    const readDirectory = vi.spyOn(fakeVscode.workspace.fs, 'readDirectory');
    readDirectory.mockImplementationOnce(async () => {
      await open().add(FILE, entry());
      throw new Error('FileNotFound');
    });
    expect(await store.list(FILE)).toHaveLength(1);
    readDirectory.mockRejectedValue(new Error('no access'));
    await expect(store.list(FILE)).rejects.toThrow('no access');
  });

  it('stays at the limit when two stores clean up at the same time', async () => {
    const other = open();
    for (let index = 0; index < 95; index++) {
      await store.add(FILE, entry({ at: NOW + index }));
    }
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        (index % 2 === 0 ? store : other).add(FILE, entry({ at: NOW + 100 + index })),
      ),
    );
    // Files of an add that ran at the same time can stay until the next one.
    await store.add(FILE, entry({ at: NOW + 200 }));
    const lines = await store.list(FILE);
    expect(lines).toHaveLength(100);
    expect(lines[0]?.at).toBe(NOW + 200);
    expect(lines.at(-1)?.at).toBe(NOW + 16);
    expect(await filesOf(FILE)).toHaveLength(200);
  });

  it('cleans up although another window was faster', async () => {
    const id = await store.add(FILE, entry());
    const real = fakeVscode.workspace.fs.delete.bind(fakeVscode.workspace.fs);
    vi.spyOn(fakeVscode.workspace.fs, 'delete').mockImplementation(async (uri) => {
      await real(uri);
      await real(uri);
    });
    await store.delete(FILE, id);
    await store.delete(FILE, id);
    expect(await filesOf(FILE)).toEqual([]);
  });

  it('leaves the files of an entry alone that another window writes right now', async () => {
    const id = await store.add(FILE, entry());
    const other = `${NOW}-00000000-0000-4000-8000-000000000001`;
    const place = (name: string) => path.join(folderOf(FILE), name);
    await fs.writeFile(place(`${other}.body`), 'x');
    await fs.writeFile(place(`${other}.tmp`), '{');
    const old = new Date(Date.now() - 2 * HOUR);
    await fs.writeFile(place('left.tmp'), '{');
    await fs.utimes(place('left.tmp'), old, old);
    await store.delete(FILE);
    expect(await filesOf(FILE)).toEqual([`${other}.body`, `${other}.tmp`]);
    expect(await store.read(FILE, id)).toBeUndefined();
    // After an hour nobody writes them any more.
    await fs.utimes(place(`${other}.body`), old, old);
    await fs.utimes(place(`${other}.tmp`), old, old);
    const next = await store.add(FILE, entry());
    expect(await filesOf(FILE)).toEqual([`${next}.body`, `${next}.json`]);
  });
});

describe('limits', () => {
  it('deletes the oldest over 100 entries', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 103; index++) {
      ids.push(await store.add(FILE, entry({ at: NOW + index })));
    }
    expect((await store.list(FILE)).map(({ id }) => id)).toEqual(ids.slice(3).reverse());
    expect(await filesOf(FILE)).toHaveLength(200);
  });

  it('deletes the oldest over 100 MB', async () => {
    const big = (at: number, size: number) =>
      store.add(FILE, entry({ at, response: response(new Uint8Array(size)) }));
    const first = await big(NOW, 45 * MB);
    const second = await big(NOW + 1, 45 * MB);
    expect((await store.list(FILE)).map(({ id }) => id)).toEqual([second, first]);
    const third = await big(NOW + 2, 45 * MB);
    expect((await store.list(FILE)).map(({ id }) => id)).toEqual([third, second]);
    // The newest one always stays: hidden values can make a body bigger than the limit.
    const huge = await big(NOW + 3, 101 * MB);
    expect((await store.list(FILE)).map(({ id }) => id)).toEqual([huge]);
    expect(await filesOf(FILE)).toHaveLength(2);
  });
});

describe('time', () => {
  const FUTURE = NOW + 1000 * HOUR;

  it('keeps a new entry when old ones are from the future', async () => {
    const big = (at: number, size: number) =>
      store.add(FILE, entry({ at, response: response(new Uint8Array(size)) }));
    await big(FUTURE, 60 * MB);
    const id = await big(NOW, 50 * MB);
    expect(await store.read(FILE, id)).toMatchObject({ id, at: NOW });
    expect((await store.list(FILE)).map((line) => line.id)).toEqual([id]);
  });

  it('keeps a new entry after 100 entries from the future', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 100; index++) {
      ids.push(await store.add(FILE, entry({ at: FUTURE + index })));
    }
    const id = await open().add(FILE, entry());
    const lines = await store.list(FILE);
    expect(lines.map((line) => line.id)).toEqual([id, ...ids.slice(1).reverse()]);
    expect(lines[0]?.at).toBe(NOW);
  });

  it('never deletes the new entry, also when another window adds later ones', async () => {
    const other = open();
    const real = fakeVscode.workspace.fs.rename.bind(fakeVscode.workspace.fs);
    const rename = vi.spyOn(fakeVscode.workspace.fs, 'rename');
    rename.mockImplementationOnce(async (from, to, options) => {
      for (let index = 0; index < 100; index++) {
        await other.add(FILE, entry({ at: NOW + 1 + index }));
      }
      await real(from, to, options);
    });
    const id = await store.add(FILE, entry());
    expect(await store.read(FILE, id)).toBeDefined();
    // It leaves the later ones alone. The next entry cleans up.
    expect(await store.list(FILE)).toHaveLength(101);
    await store.add(FILE, entry());
    expect(await store.list(FILE)).toHaveLength(100);
  });

  it('keeps the newest of two big entries that two windows add at the same time', async () => {
    const other = open();
    const big = entry({ response: response(new Uint8Array(60 * MB)) });
    for (let round = 0; round < 5; round++) {
      const ids = await Promise.all([store.add(FILE, big), other.add(FILE, big)]);
      // The same order as in the list: the time, and for the same time the whole id.
      const [newest] = ids.sort().reverse();
      expect((await store.list(FILE))[0]?.id).toBe(newest);
      await store.delete(FILE);
    }
    // Both see both entries before one of them cleans up.
    const real = fakeVscode.workspace.fs.rename.bind(fakeVscode.workspace.fs);
    let arrived = 0;
    let release: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(fakeVscode.workspace.fs, 'rename').mockImplementation(async (from, to, options) => {
      await real(from, to, options);
      arrived++;
      if (arrived === 2) {
        release();
      }
      await both;
    });
    const ids = await Promise.all([store.add(FILE, big), other.add(FILE, big)]);
    expect((await store.list(FILE)).map(({ id }) => id)).toEqual([ids.sort().at(-1)]);
  });

  it('keeps the order of entries with the same time', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 5; index++) {
      ids.push(await store.add(FILE, entry()));
    }
    ids.push(...(await Promise.all(Array.from({ length: 5 }, () => store.add(FILE, entry())))));
    const lines = await store.list(FILE);
    expect(lines.map(({ id }) => id)).toEqual(ids.toReversed());
    expect(lines.every(({ at }) => at === NOW)).toBe(true);
  });

  it('uses the current time when the time is not valid', async () => {
    for (const at of [NaN, Infinity, -Infinity, -3, 1e20]) {
      const before = Date.now();
      const id = await store.add(FILE, entry({ at }));
      const read = await store.read(FILE, id);
      expect(read?.at).toBeGreaterThanOrEqual(before);
      expect(read?.at).toBeLessThanOrEqual(Date.now());
    }
    expect(await store.list(FILE)).toHaveLength(5);
  });
});

describe('broken files', () => {
  it('skips a broken or half written file', async () => {
    const good = await store.add(FILE, entry());
    const noBody = await store.add(FILE, entry());
    await fs.rm(path.join(folderOf(FILE), `${noBody}.body`));
    const uuid = '00000000-0000-4000-8000-00000000000';
    const json = await fs.readFile(path.join(folderOf(FILE), `${good}.json`), 'utf8');
    const texts = [
      '',
      '{"id":',
      'null',
      '[]',
      '{}',
      json,
      json.replace('"values":{', '"values":{"x":1,'),
    ];
    for (const [index, text] of texts.entries()) {
      const id = `${NOW}-${uuid}${index}`;
      const own = index === 6 ? text.replaceAll(good, id) : text;
      await fs.writeFile(path.join(folderOf(FILE), `${id}.json`), own);
      await fs.writeFile(path.join(folderOf(FILE), `${id}.body`), '123456');
      expect(await store.read(FILE, id)).toBeUndefined();
    }
    await fs.writeFile(path.join(folderOf(FILE), 'notes.txt'), 'x');
    expect((await store.list(FILE)).map(({ id }) => id)).toEqual([good]);
    expect(await store.read(FILE, noBody)).toBeUndefined();
    await fs.writeFile(path.join(folderOf(FILE), `${good}.body`), '12');
    expect(await store.read(FILE, good)).toBeUndefined();

    await store.delete(FILE);
    expect(await filesOf(FILE)).toEqual(['notes.txt']);
  });
});

describe('delete', () => {
  it('deletes one entry, or all', async () => {
    const ids = [await store.add(FILE, entry()), await store.add(FILE, entry({ at: NOW + 1 }))];
    await store.add(FILE, entry({ at: NOW + 2 }));
    await store.delete(FILE, ids[0]);
    expect(await store.list(FILE)).toHaveLength(2);
    expect(await filesOf(FILE)).toHaveLength(4);
    await store.delete(FILE);
    expect(await store.list(FILE)).toEqual([]);
    expect(await filesOf(FILE)).toEqual([]);
  });

  it('never leaves its folder', async () => {
    const id = await store.add(FILE, entry());
    const otherId = await store.add(OTHER, entry());
    const other = path.basename(folderOf(OTHER));
    await fs.writeFile(path.join(root, 'x.json'), '{}');
    const readFile = vi.spyOn(fakeVscode.workspace.fs, 'readFile');
    for (const bad of [
      '',
      '.',
      '..',
      `../${other}/${otherId}`,
      `..\\${other}\\${otherId}`,
      '../../x',
      `${id}/../${id}`,
      `${id}.json`,
      `${id}\n`,
      id.toUpperCase().replace(/^/, ' '),
      path.join(folderOf(OTHER), otherId),
    ]) {
      expect(await store.read(FILE, bad)).toBeUndefined();
      await store.delete(FILE, bad);
    }
    expect(readFile).not.toHaveBeenCalled();
    expect(await store.list(FILE)).toHaveLength(1);
    expect(await store.list(OTHER)).toHaveLength(1);
    expect(await fs.readFile(path.join(root, 'x.json'), 'utf8')).toBe('{}');
  });

  it('says when a file cannot be deleted', async () => {
    const id = await store.add(FILE, entry());
    vi.spyOn(fakeVscode.workspace.fs, 'delete').mockRejectedValue(new Error('locked'));
    await expect(store.delete(FILE, id)).rejects.toThrow('locked');
    await expect(store.delete(FILE)).rejects.toThrow('locked');
    // But a new entry is stored.
    await store.add(FILE, entry({ at: NOW + 1 }));
    expect(await store.list(FILE)).toHaveLength(2);
  });
});

describe('secrets', () => {
  it('stores no value of a secret, env or dotenv field, also when it is the whole address', async () => {
    const values: Record<string, string> = {
      u: 'https://a.test/s/T0KEN-abcdef',
      user: 'Aladdin',
      password: 'open sesame',
      KEY: "k3y/+ä'x",
      MAIL: 'm41l-value',
    };
    const text =
      'POST ${u:secret}\nAuthorization: Basic ${user}:${password:secret}\n' +
      'Content-Type: application/json\n\n{"key":"${KEY:env}","mail":"${MAIL:dotenv}"}';
    const built = buildRequest(text, values, undefined);
    if (!built.ok) {
      throw new Error(JSON.stringify(built.problems));
    }
    const { request } = built;
    const placeholders: Record<string, string> = {
      u: '${u:secret}',
      password: '${password:secret}',
      KEY: '${KEY:env}',
      MAIL: '${MAIL:dotenv}',
    };
    const hidden = [
      ...Object.entries(placeholders).map(([name, placeholder]) => ({
        placeholder,
        value: values[name] ?? '',
      })),
      ...request.hiddenValues,
    ];
    const echo = JSON.stringify({
      url: request.url,
      headers: request.headers,
      path: '/s/T0KEN-abcdef',
      values,
    });
    const id = await store.add(FILE, {
      at: NOW,
      method: request.method,
      url: maskText(request.url, hidden),
      text: maskText(text, hidden),
      values: { user: 'Aladdin' },
      response: maskResponse(
        response(new Uint8Array(Buffer.from(echo)), {
          url: request.url,
          headers: [...request.headers, ['X-Key', encodeURIComponent(values['KEY'] ?? '')]],
        }),
        hidden,
      ),
    });
    const read = await store.read(FILE, id);
    expect(read?.url).toBe('${u:secret}');
    expect(read?.text).toBe(text);
    expect(read?.response?.url).toBe('${u:secret}');
    expect((await store.list(FILE))[0]?.size).toBe(read?.response?.body.length);

    const names = await filesOf(FILE);
    const all = await Promise.all(
      names.map((name) => fs.readFile(path.join(folderOf(FILE), name))),
    );
    const stored = names.join() + Buffer.concat(all).toString();
    for (const value of ['T0KEN', 'sesame', 'QWxhZGRpbjpvcGVu', 'k3y', 'm41l']) {
      expect(stored).not.toContain(value);
    }
  });
});
