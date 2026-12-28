// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ApiRequest, buildRequest } from '../src/api/build';
import { SendError } from '../src/api/send';
import type { ApiResponse } from '../src/api/types';
import { type ScriptCall, ScriptCallError } from '../src/workflows/engine/client';
import { RunMask } from '../src/workflows/runMask';
import { RUN_LIMITS, type StepRun } from '../src/workflows/runTypes';
import { cutText, ScriptCalls } from '../src/workflows/scriptCalls';
import { secretMarkers } from '../src/workflows/secretMarkers';
import type { Json, WorkflowField } from '../src/workflows/types';

const FIELDS: WorkflowField[] = [
  { name: 'key', type: 'secret' },
  { name: 'STAGE', type: 'env' },
  { name: 'user', type: 'text' },
  { name: 'empty', type: 'secret' },
];
const VALUES = { key: 'Jefe', STAGE: 'staging-7', user: 'ada', empty: '' };
const MARKERS = secretMarkers(FIELDS);
const { key: KEY = '', empty: EMPTY = '' } = MARKERS;

let run: StepRun;
let controller: AbortController;
let calls: ScriptCalls;
const send = vi.fn<(request: ApiRequest) => Promise<ApiResponse>>();
const exchanged = vi.fn<(request: ApiRequest, response?: ApiResponse) => void>();
const signed = vi.fn<(signature: string) => void>();

const responseOf = (body: string, status = 200): ApiResponse => ({
  httpVersion: '1.1',
  status,
  statusText: '',
  headers: [['Content-Type', 'application/json']],
  body: new TextEncoder().encode(body),
  durationMs: 3,
  url: 'https://a.test/',
  redirects: 0,
});

beforeEach(() => {
  run = { id: 's', state: 'skipped', at: 0, durationMs: 0, debug: [], log: [] };
  controller = new AbortController();
  const mask = new RunMask({ fields: FIELDS, details: new Map(), problems: [] }, VALUES);
  mask.addMarkers(FIELDS, MARKERS);
  exchanged.mockReset();
  signed.mockReset();
  send.mockReset().mockImplementation(() => Promise.resolve(responseOf('{"n":1}')));
  calls = new ScriptCalls(run, {
    fields: FIELDS,
    markers: MARKERS,
    values: VALUES,
    mask,
    signal: controller.signal,
    build: (text) => {
      const built = buildRequest(text, VALUES, undefined);
      if (!built.ok) {
        throw new Error('not valid');
      }
      return built.request;
    },
    send,
    exchanged,
    signed,
    changed: () => undefined,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const get = (address = 'https://a.test/x'): ScriptCall => ({
  name: 'request',
  method: 'get',
  address,
  options: {},
});
const debug = (key: string, value: Json) => calls.call({ name: 'debug', key, value });

async function errorOf(work: Promise<unknown>): Promise<string> {
  const error: unknown = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ScriptCallError);
  return (error as ScriptCallError).message;
}

describe('ctx.request', () => {
  it('gives the answer to the script and keeps a line for the run', async () => {
    expect(await calls.call(get())).toMatchObject({ status: 200, body: { n: 1 } });
    expect(run.requests).toMatchObject([{ method: 'GET', url: 'https://a.test/x', status: 200 }]);
  });

  it('reports the request before it is sent, and its answer before the script gets it', async () => {
    const answer = responseOf('{"token":"x"}', 401);
    send.mockResolvedValueOnce(answer).mockRejectedValueOnce(new SendError('network', 'no'));
    await calls.call(get());
    const [request] = send.mock.calls[0] ?? [];
    expect(exchanged.mock.calls).toEqual([[request], [request, answer]]);
    expect(exchanged.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0] ?? 0,
    );
    await errorOf(calls.call(get()));
    expect(exchanged).toHaveBeenCalledTimes(3);
  });

  it('does not send an empty secret', async () => {
    const text = 'The secret "empty" is empty.';
    for (const options of [{ headers: { 'X-Key': EMPTY } }, { body: { key: EMPTY } }]) {
      expect(await errorOf(calls.call({ ...get(), options } as ScriptCall))).toBe(text);
    }
    expect(run.requests).toMatchObject([{ error: text }, { error: text }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses request 101', async () => {
    for (let index = 0; index < 100; index++) {
      await calls.call(get());
    }
    expect(await errorOf(calls.call(get()))).toContain('at most 100 requests');
    expect(send).toHaveBeenCalledTimes(100);
    expect(run.requests).toHaveLength(100);
  });

  it('fills a marker, but shows only the name of the field', async () => {
    await calls.call({ ...get(), options: { headers: { 'X-Key': KEY } } } as ScriptCall);
    expect(send.mock.calls[0]?.[0].headers).toEqual([['X-Key', 'Jefe']]);
    expect(await errorOf(calls.call(get('https://a.test/' + KEY)))).toContain('"key"');
    expect(run.requests?.[1]?.url).toBe('https://a.test/${key:secret}');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('takes the secret out of an error, for the script and the run', async () => {
    send.mockRejectedValueOnce(new SendError('network', 'staging-7.test:443: no answer'));
    const text = '${STAGE:env}.test:443: no answer';
    expect(await errorOf(calls.call(get()))).toBe(text);
    expect(run.requests).toMatchObject([{ error: text }]);
    send.mockRejectedValueOnce(new Error('internal'));
    expect(await errorOf(calls.call(get()))).toBe('The call failed.');
  });
});

describe('ctx.debug and the log', () => {
  it('keeps 100 debug entries and says once that there are more', async () => {
    for (let index = 0; index < 103; index++) {
      await debug('n', index);
    }
    expect(run.debug).toHaveLength(100);
    expect(run.debug.at(-1)).toEqual({ name: 'n', value: 99 });
    expect(run.log).toEqual(['There are more than 100 debug entries. The others are not saved.']);
  });

  it('cuts a value over 64 KB and says it', async () => {
    const max = 64 * 1024;
    await debug('fits', 'x'.repeat(max - 2));
    expect(run.log).toEqual([]);
    await debug('text', 'ü'.repeat(max));
    await debug('list', ['x'.repeat(max)]);
    expect(run.debug[0]?.value).toHaveLength(max - 2);
    expect(run.debug[1]?.value).toBe('ü'.repeat(max / 2));
    expect(run.debug[2]?.value).toBe('["' + 'x'.repeat(max - 2));
    expect(run.log).toEqual([
      'The debug value "text" is larger than 64 KB. Only its start is saved, as text.',
      'The debug value "list" is larger than 64 KB. Only its start is saved, as text.',
    ]);
  });

  it('masks values, names, numbers and markers', async () => {
    await debug('Jefe', { a: ['x staging-7', KEY, 7, true, null], Jefe: 'SmVmZQ==' });
    expect(run.debug).toEqual([
      {
        name: '${key:secret}',
        value: {
          a: ['x ${STAGE:env}', '${key:secret}', 7, true, null],
          '${key:secret}': '${key:secret}==',
        },
      },
    ]);
    await calls.call({ name: 'log', text: 'a ' + KEY + ' Jefe' });
    expect(run.log).toEqual(['a ${key:secret} ${key:secret}']);
  });

  it('stops a log without an end', async () => {
    for (let index = 0; index < RUN_LIMITS.logLines + 5; index++) {
      await calls.call({ name: 'log', text: 'x' });
    }
    expect(run.log).toHaveLength(RUN_LIMITS.logLines + 1);
    expect(run.log.at(-1)).toContain('The log is full');
  });
});

describe('ctx.sleep', () => {
  it('waits', async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const sleep = calls.call({ name: 'sleep', ms: 500 }).then(done);
    await vi.advanceTimersByTimeAsync(499);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await sleep;
    expect(done).toHaveBeenCalled();
  });

  it('ends on cancel and leaves no timer', async () => {
    vi.useFakeTimers();
    // Node.js would end a longer timer at once.
    const sleep = errorOf(calls.call({ name: 'sleep', ms: 1e15 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    expect(await sleep).toBe('Cancelled.');
    expect(vi.getTimerCount()).toBe(0);
    expect(await errorOf(calls.call(get()))).toBe('Cancelled.');
  });
});

describe('ctx.hash and ctx.hmac', () => {
  const hash = (algorithm: string, encoding: 'hex' | 'base64' = 'hex', text = 'abc') =>
    calls.call({ name: 'hash', algorithm, text, encoding });
  const hmac = (algorithm: string, key: string | { secret: string }) =>
    calls.call({
      name: 'hmac',
      algorithm,
      key,
      text: 'what do ya want for nothing?',
      encoding: 'hex',
    });

  it.each([
    ['md5', '900150983cd24fb0d6963f7d28e17f72'],
    ['sha1', 'a9993e364706816aba3e25717850c26c9cd0d89d'],
    ['sha256', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'sha512',
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    ],
  ])('knows the hash %s', async (algorithm, value) => {
    expect(await hash(algorithm)).toBe(value);
    expect(await hash(algorithm, 'base64')).toBe(Buffer.from(value, 'hex').toString('base64'));
  });

  // The values of RFC 2202 and RFC 4231 for the key "Jefe".
  it.each([
    ['md5', '750c783e6ab0b503eaa86e310a5db738'],
    ['sha1', 'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79'],
    ['sha256', '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'],
    [
      'sha512',
      '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737',
    ],
  ])('signs with %s, also with a secret', async (algorithm, value) => {
    expect(await hmac(algorithm, 'Jefe')).toBe(value);
    expect(await hmac(algorithm, { secret: 'key' })).toBe(value);
  });

  it('refuses another algorithm', async () => {
    expect(await errorOf(hash('sha3-256'))).toContain('"sha3-256" is not known');
    expect(await errorOf(hmac('SHA256', 'k'))).toContain('sha1, sha256, sha512, md5');
  });

  it('refuses a name that is no secret of "fields", without a value', async () => {
    for (const secret of ['other', 'user', '__proto__', 'constructor']) {
      const text = await errorOf(hmac('sha256', { secret }));
      expect(text).toContain('There is no secret "' + secret + '"');
      expect(text).not.toContain('ada');
    }
  });

  it('refuses an empty secret as key', async () => {
    expect(await errorOf(hmac('sha256', { secret: 'empty' }))).toBe('The secret "empty" is empty.');
  });

  it('never gives the key back', async () => {
    for (const key of [{ secret: 'key' }, { secret: 'STAGE' }]) {
      expect(await hmac('sha256', key)).toMatch(/^[\da-f]{64}$/);
    }
    expect(await errorOf(hmac('Jefe', { secret: 'key' }))).toContain('is not known');
  });

  it('reports a signature with a secret key, but no other result', async () => {
    const value = await hmac('sha256', { secret: 'key' });
    expect(signed.mock.calls).toEqual([[value]]);
    await hmac('sha256', 'Jefe');
    await hash('sha256');
    await errorOf(hmac('sha256', { secret: 'empty' }));
    expect(signed).toHaveBeenCalledTimes(1);
  });

  it('refuses a marker: the result would be wrong without a message', async () => {
    expect(await errorOf(hmac('sha256', KEY))).toContain('{ secret: "key" }');
    expect(await errorOf(hash('sha256', 'hex', 'a' + KEY))).toContain('works only in requests');
  });
});

describe('RunMask', () => {
  const maskOf = (values: Record<string, string>) =>
    new RunMask(
      {
        fields: Object.keys(values).map((name) => ({ name, type: 'secret' as const })),
        details: new Map(),
        problems: [],
      },
      values,
    );

  it('makes a number with a secret to a text, and keeps all other data', () => {
    const data = { pin: 123456, list: [1.5, 'a\nb', null, false], more: { n: -1 } };
    expect(maskOf({ pin: '123456' }).data(data)).toEqual({ ...data, pin: '${pin:secret}' });
    expect(maskOf({ pin: '999999' }).data(data)).toBe(data);
  });

  it('hides a text when the placeholder does not fit into JSON', () => {
    expect(maskOf({ 'a"b': 'top-secret' }).data(['x top-secret', 'y'])).toEqual(['***', 'y']);
  });

  it('finds a login without the "=" at its end', () => {
    const mask = maskOf({ pw: 'top-secret' });
    const base64 = Buffer.from('ada:top-secret').toString('base64');
    expect(base64).toMatch(/=$/);
    mask.addRequest([{ placeholder: 'ada:${pw:secret}', value: base64 }]);
    expect(mask.text('a ' + base64.replace(/=+$/, ''))).toBe('a ada:${pw:secret}');
  });

  it('is fast for a long log and many secrets', () => {
    const mask = maskOf(
      Object.fromEntries(
        Array.from({ length: 20 }, (_, index) => [
          'f' + String(index),
          'secret-value-' + String(index * 7919),
        ]),
      ),
    );
    const start = performance.now();
    for (let index = 0; index < 1000; index++) {
      mask.text('A line of the log: ' + String(index));
    }
    // It took 13 seconds before each value was checked alone.
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});

it('cuts a text between two characters', () => {
  expect(cutText('aüb', 2)).toBe('a');
  expect(cutText('aüb', 3)).toBe('aü');
  expect(cutText('aüb', 4)).toBe('aüb');
});
