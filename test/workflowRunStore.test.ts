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

import type { ApiResponse } from '../src/api/types';
import { runAsJson, RunStore } from '../src/workflows/runStore';
import type { StepRun, WorkflowRun } from '../src/workflows/runTypes';
import type { Json } from '../src/workflows/types';
import { uriOf } from './helpers/progressVscode';

const FILE = 'file:///w/shop-api.http-workflows';
const OTHER = 'file:///w/other.http-workflows';
const NOW = 1_800_000_000_000;
const MB = 1024 * 1024;

type NewRun = Omit<WorkflowRun, 'id'>;

let root: string;
let store: RunStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-runs-'));
  store = open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const open = () => new RunStore(uriOf(root, 'workflow-runs') as unknown as vscode.Uri);
const folderOf = (fileKey: string) =>
  path.join(root, 'workflow-runs', createHash('sha256').update(fileKey).digest('hex'));
const filesOf = async (fileKey: string) => (await fs.readdir(folderOf(fileKey))).sort();
const idsOf = async (fileKey: string) => (await store.list(fileKey)).map(({ id }) => id);

const response = (body: Uint8Array, contentType = 'application/json'): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', contentType]],
  body,
  durationMs: 12,
  url: 'https://a.test/x',
  redirects: 0,
});

const step = (id: string, more: Partial<StepRun> = {}): StepRun => ({
  id,
  state: 'passed',
  at: NOW,
  durationMs: 5,
  debug: [],
  log: [],
  ...more,
});

const run = (steps: StepRun[] = [step('a')], more: Partial<NewRun> = {}): NewRun => ({
  at: NOW,
  durationMs: 20,
  workflow: {
    id: 'login',
    title: 'Log in',
    steps: steps.map(({ id }) => ({ id, type: 'request', request: 'GET /x' })),
  },
  state: 'passed',
  steps,
  ...more,
});

const bodyRun = (size: number, at = NOW) =>
  run([step('a', { response: response(new Uint8Array(size)) })], { at });

const bytes = (text: string) => new TextEncoder().encode(text);

describe('add, read and list', () => {
  it('gives a run back as it was, with its bodies', async () => {
    const proto = JSON.parse('{"__proto__":{"x":1},"constructor":2}') as Json;
    const full = run(
      [
        step('a', {
          request: 'GET https://a.test/x',
          response: response(Uint8Array.of(0, 1, 0xff, 10)),
        }),
        step('__proto__', {
          state: 'failed',
          result: proto,
          requests: [{ method: 'GET', url: 'https://a.test/x', status: 200, durationMs: 1 }],
          debug: [{ name: '__proto__', value: proto }],
          log: ['one'],
          error: { message: 'No', line: 3 },
        }),
        step('c', { response: response(new Uint8Array()) }),
      ],
      { server: 'https://a.test', state: 'failed', upTo: 'c' },
    );
    const id = await store.add(FILE, full);
    const read = await open().read(FILE, id);
    expect({ ...read, steps: read?.steps.map(plain) }).toStrictEqual({
      id,
      ...full,
      steps: full.steps.map(plain),
    });
    // A key "__proto__" stays data.
    expect(JSON.stringify(read?.steps[1]?.result)).toBe(JSON.stringify(proto));
    expect(JSON.stringify(read?.steps[1]?.debug[0]?.value)).toBe(JSON.stringify(proto));
    expect(Object.getPrototypeOf(read?.steps[1]?.result)).toBe(Object.prototype);
    expect(await filesOf(FILE)).toEqual([`${id}.0.body`, `${id}.json`]);
  });

  it('keeps the parts of a form, and leaves out a run with a broken one', async () => {
    const form = {
      head: 'POST https://a.test/x',
      parts: [
        { name: 't', value: 'x' },
        { name: 'f', type: 'a/b', value: '[file a.png, 12 B]' },
      ],
    };
    const id = await store.add(FILE, run([step('a', { form })]));
    expect((await open().read(FILE, id))?.steps[0]?.form).toEqual(form);
    const broken = { head: 'POST https://a.test/x', parts: [{ name: 't', value: 1 }] };
    const other = await store.add(FILE, run([step('a', { form: broken as never })]));
    expect(await open().read(FILE, other)).toBeUndefined();
  });

  it('keeps the agent of a run, and reads old runs without one', async () => {
    const old = await store.add(FILE, run());
    const id = await store.add(FILE, run([step('a')], { agent: 'Claude Code', agentRunId: old }));
    expect(await store.read(FILE, id)).toMatchObject({ agent: 'Claude Code', agentRunId: old });
    expect(await store.read(FILE, old)).not.toHaveProperty('agent');
    const lines = await store.list(FILE);
    expect(lines).toMatchObject([{ id, agent: 'Claude Code' }, { id: old }]);
    expect(lines[1]).not.toHaveProperty('agent');
    expect(await store.agentRunOf(FILE, id)).toBe(old);
    expect(await store.agentRunOf(FILE, old)).toBeUndefined();
    expect(await store.agentRunOf(FILE, '../x')).toBeUndefined();
  });

  it('lists the newest first, with the first failed step', async () => {
    const old = await store.add(FILE, run([step('a')], { at: NOW - 1 }));
    const failed = await store.add(
      FILE,
      run([step('a'), step('b', { state: 'failed' }), step('c', { state: 'failed' })], {
        state: 'failed',
      }),
    );
    const line = { workflow: 'login', durationMs: 20 };
    expect(await store.list(FILE)).toEqual([
      { id: failed, at: NOW, ...line, state: 'failed', failedStep: 1 },
      { id: old, at: NOW - 1, ...line, state: 'passed' },
    ]);
    expect(await store.list(OTHER)).toEqual([]);
    expect(await store.read(OTHER, old)).toBeUndefined();
  });

  it('keeps both runs when two windows add at the same time', async () => {
    const ids = await Promise.all([store.add(FILE, run()), open().add(FILE, run())]);
    expect((await idsOf(FILE)).sort()).toEqual(ids.sort());
  });

  it('leaves nothing behind when the disk fails', async () => {
    vi.spyOn(fakeVscode.workspace.fs, 'rename').mockRejectedValue(new Error('disk full'));
    await expect(store.add(FILE, bodyRun(3))).rejects.toThrow('disk full');
    expect(await filesOf(FILE)).toEqual([]);
  });
});

describe('limits', () => {
  it('deletes the oldest run at run 51', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 51; index++) {
      ids.push(await store.add(FILE, bodyRun(1, NOW + index)));
    }
    expect(await idsOf(FILE)).toEqual(ids.slice(1).reverse());
    expect(await filesOf(FILE)).toHaveLength(100);
  });

  it('deletes the oldest over 100 MB, never the newest', async () => {
    const first = await store.add(FILE, bodyRun(45 * MB));
    const second = await store.add(FILE, bodyRun(45 * MB, NOW + 1));
    expect(await idsOf(FILE)).toEqual([second, first]);
    const third = await store.add(FILE, bodyRun(45 * MB, NOW + 2));
    expect(await idsOf(FILE)).toEqual([third, second]);
    // With its JSON file, this one run is over the limit.
    const full = await store.add(FILE, bodyRun(100 * MB, NOW + 3));
    expect(await idsOf(FILE)).toEqual([full]);
    expect(await filesOf(FILE)).toHaveLength(2);
  });

  it('leaves out bodies over 100 MB in one run, and the step says it', async () => {
    const steps = [60, 50, 40].map((size, index) =>
      step(String(index), { response: response(new Uint8Array(size * MB)), log: ['one'] }),
    );
    const id = await store.add(FILE, run(steps));
    const read = await store.read(FILE, id);
    expect(read?.steps.map((item) => item.response?.body.length)).toEqual([60 * MB, 0, 40 * MB]);
    expect(read?.steps.map(({ log }) => log)).toEqual([
      ['one'],
      ['one', 'The response body is not stored: all bodies of a run can have at most 100 MB.'],
      ['one'],
    ]);
    // The run of the caller stays as it is.
    expect(steps[1]?.log).toEqual(['one']);
    expect(steps[1]?.response?.body).toHaveLength(50 * MB);
  });
});

describe('broken and foreign files', () => {
  it('skips a broken run', async () => {
    const good = await store.add(FILE, bodyRun(3));
    const noBody = await store.add(FILE, bodyRun(3));
    await fs.rm(path.join(folderOf(FILE), `${noBody}.0.body`));
    const json = await fs.readFile(path.join(folderOf(FILE), `${good}.json`), 'utf8');
    const broken = [
      '{"id":',
      'null',
      '{}',
      json.replace('"steps":[{"id":"a","state"', '"steps":[null,{"id":"a","state"'),
      json.replace('"log":[]', '"log":[1]'),
      json.replace('"workflow":{', '"workflow":null,"x":{'),
    ];
    for (const [index, text] of broken.entries()) {
      const id = `${NOW}-00000000-0000-4000-8000-00000000000${index}`;
      await fs.writeFile(path.join(folderOf(FILE), `${id}.json`), text.replace(good, id));
      await fs.writeFile(path.join(folderOf(FILE), `${id}.0.body`), '123');
      expect(await store.read(FILE, id)).toBeUndefined();
    }
    expect(await idsOf(FILE)).toEqual([good]);
    expect(await store.read(FILE, noBody)).toBeUndefined();
  });

  it('removes old bodies without a run, but not the ones that another window writes now', async () => {
    const good = await store.add(FILE, bodyRun(3));
    const names = ['1', '2'].map(
      (last) => `${NOW - 5}-00000000-0000-4000-8000-00000000000${last}.0.body`,
    );
    const [old = '', fresh = ''] = names;
    for (const name of names) {
      await fs.writeFile(path.join(folderOf(FILE), name), '123');
    }
    const twoHoursAgo = new Date(Date.now() - 7_200_000);
    await fs.utimes(path.join(folderOf(FILE), old), twoHoursAgo, twoHoursAgo);
    expect(await idsOf(FILE)).toEqual([good]);
    const next = await store.add(FILE, run());
    expect(await filesOf(FILE)).toEqual(
      [fresh, `${good}.0.body`, `${good}.json`, `${next}.json`].sort(),
    );
  });

  it('deletes one run, or all, and never leaves its folder', async () => {
    const first = await store.add(FILE, bodyRun(3));
    await store.add(FILE, bodyRun(3));
    const otherId = await store.add(OTHER, bodyRun(3));
    const readFile = vi.spyOn(fakeVscode.workspace.fs, 'readFile');
    for (const bad of ['', '..', `../${path.basename(folderOf(OTHER))}/${otherId}`]) {
      expect(await store.read(FILE, bad)).toBeUndefined();
      await store.delete(FILE, bad);
    }
    expect(readFile).not.toHaveBeenCalled();
    await store.delete(FILE, first);
    expect(await filesOf(FILE)).toHaveLength(2);
    await store.delete(FILE);
    expect(await filesOf(FILE)).toEqual([]);
    expect(await idsOf(OTHER)).toEqual([otherId]);
    await store.add('../../x', run());
    expect(await fs.readdir(root)).toEqual(['workflow-runs']);
  });
});

describe('runAsJson', () => {
  const bodyOf = (body: Uint8Array, contentType?: string) => {
    const full = { id: 'x', ...run([step('a', { response: response(body, contentType) })]) };
    const parsed = JSON.parse(runAsJson(full)) as {
      steps: { response: { body: unknown; bodyType: string } }[];
    };
    const [first] = parsed.steps;
    return [first?.response.bodyType, first?.response.body];
  };

  it('writes JSON bodies as JSON, texts as text and binary ones as Base64', () => {
    expect(bodyOf(bytes('{"a":[1]}'))).toEqual(['json', { a: [1] }]);
    expect(bodyOf(bytes('{"a":'))).toEqual(['text', '{"a":']);
    expect(bodyOf(bytes('Grüße'), 'text/plain')).toEqual(['text', 'Grüße']);
    expect(bodyOf(Uint8Array.of(0, 1, 0xff), 'application/octet-stream')).toEqual([
      'base64',
      'AAH/',
    ]);
    expect(bodyOf(new Uint8Array())).toEqual(['text', '']);
  });

  it('keeps a JSON body as text when a number would change', () => {
    const text = '{"id":12345678901234567890}';
    expect(bodyOf(bytes(text))).toEqual(['text', text]);
  });

  it('keeps a JSON body over 5 MB as text, as the server sent it', () => {
    const jsonOf = (size: number) => '{"a":"' + 'x'.repeat(size - 8) + '"}';
    expect(bodyOf(bytes(jsonOf(5 * MB)))[0]).toBe('json');
    const text = jsonOf(5 * MB + 1);
    const [type, body] = bodyOf(bytes(text));
    expect(type).toBe('text');
    expect(body === text).toBe(true);
  });

  it.each([
    ['a byte order mark', [0xef, 0xbb, 0xbf, 0x7b, 0x7d], 'application/json'],
    ['a byte order mark of UTF-16', [0xff, 0xfe, 0x61, 0], 'text/plain'],
    ['bytes that are not UTF-8', [0x61, 0xfc], 'text/plain'],
    ['bytes that are not in its charset', [0x61, 0xfc], 'text/plain; charset=utf-8'],
  ])('writes a text with %s as Base64, so no byte changes', (_name, list, type) => {
    const body = Uint8Array.from(list);
    expect(bodyOf(body, type)).toEqual(['base64', Buffer.from(body).toString('base64')]);
  });

  it('writes a text in the charset of its header as text', () => {
    const windows = Uint8Array.of(0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x80);
    expect(bodyOf(windows, 'text/plain; charset=windows-1252')).toEqual(['text', 'Grüße €']);
    const japanese = Uint8Array.of(0x93, 0xfa, 0x96, 0x7b);
    expect(bodyOf(japanese, 'text/plain; charset=shift_jis')).toEqual(['text', '日本']);
  });

  it('keeps all other data of the run', () => {
    const full = { id: 'x', ...run([step('a', { result: { n: 1 } })]) };
    expect(JSON.parse(runAsJson(full))).toEqual(full);
  });
});

/** The body as numbers: the bytes of a file can have another class. */
function plain(item: StepRun): unknown {
  const { response: answer } = item;
  return answer ? { ...item, response: { ...answer, body: [...answer.body] } } : item;
}
