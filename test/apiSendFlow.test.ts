// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequest } from '../src/api/build';
import { runSend, type Resolved, type SendHost, type SendOutcome } from '../src/api/sendFlow';
import { SendError } from '../src/api/send';
import type { ApiResponse } from '../src/api/types';
import type { FieldView } from '../src/prompts/protocol';

const TEXT = 'GET https://a.test/x?q=${q}\nAuthorization: Bearer ${token:secret}';
const SECRET = 'top-secret-1';

let steps: string[];
let resolved: Resolved;
let allowed: boolean;
let answer: boolean;
let controller: AbortController;
let response: ApiResponse;
const send = vi.fn<(request: ApiRequest, signal: AbortSignal) => Promise<ApiResponse>>();

const view = (name: string, change: Partial<FieldView> = {}): FieldView => ({
  name,
  type: 'text',
  value: '',
  fixed: false,
  status: 'ok',
  ...change,
});

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

beforeEach(() => {
  steps = [];
  allowed = false;
  answer = true;
  controller = new AbortController();
  resolved = {
    views: [view('q'), view('token', { type: 'secret' })],
    values: { q: 'one', token: SECRET },
    stored: { q: 'one' },
  };
  response = {
    httpVersion: '1.1',
    status: 200,
    statusText: 'OK',
    headers: [['Content-Type', 'application/json']],
    body: bytes(`{"token":"${SECRET}"}`),
    durationMs: 5,
    url: 'https://a.test/x?q=one',
    redirects: 0,
  };
  send.mockReset().mockImplementation(() => Promise.resolve(response));
});

function hostOfTest(change: Partial<SendHost> = {}): SendHost {
  const step = <T>(name: string, value: () => T): Promise<T> => {
    steps.push(name);
    return Promise.resolve(value());
  };
  return {
    isTrusted: () => {
      steps.push('trust');
      return true;
    },
    resolve: () => step('resolve', () => resolved),
    runScripts: () => step('scripts', () => undefined),
    isAllowed: () => step('isAllowed', () => allowed),
    ask: (names, host) => step(`ask ${names.join()} ${host}`, () => answer),
    allow: () => step('allow', () => undefined),
    send: (request, signal) => {
      steps.push('send');
      return send(request, signal);
    },
    store: (entry) =>
      step(`store ${JSON.stringify(entry).includes(SECRET) ? 'LEAK' : 'ok'}`, () => 'id-1'),
    now: () => 7,
    ...change,
  };
}

const run = (
  change: Partial<SendHost> = {},
  text = TEXT,
  allowEmpty = false,
): Promise<SendOutcome> =>
  runSend(hostOfTest(change), {
    text,
    server: undefined,
    serverUrl: undefined,
    allowEmpty,
    signal: controller.signal,
  });

describe('runSend', () => {
  it('has the order of the steps', async () => {
    resolved.views.push(view('s', { type: 'script', value: 'x' }));
    resolved.values['s'] = 'x';
    const outcome = await run({}, TEXT + '\nX-S: ${s:script}');
    expect(steps).toEqual([
      'trust',
      'resolve',
      'scripts',
      'resolve',
      'isAllowed',
      'ask ${token:secret} https://a.test',
      'allow',
      'send',
      'store ok',
    ]);
    expect(outcome).toMatchObject({
      kind: 'done',
      entry: {
        id: 'id-1',
        at: 7,
        method: 'GET',
        url: 'https://a.test/x?q=one',
        values: { q: 'one' },
        response: { status: 200 },
      },
    });
    expect(send.mock.calls[0]?.[0].headers[0]).toEqual(['Authorization', `Bearer ${SECRET}`]);
  });

  it('does nothing without trust', async () => {
    expect(await run({ isTrusted: () => false })).toEqual({ kind: 'untrusted' });
    expect(steps).toEqual([]);
  });

  it('stops for a field with an error, also with allowEmpty', async () => {
    resolved.views[1] = view('token', { type: 'dotenv', status: 'error', message: 'Not there.' });
    expect(await run({}, TEXT, true)).toEqual({
      kind: 'fieldError',
      name: 'token',
      message: 'Not there.',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('stops for a script that may not run', async () => {
    resolved.views[0] = view('q', { type: 'script', status: 'needsApproval' });
    expect(await run({}, TEXT.replace('{q}', '{q:script}'))).toEqual({ kind: 'needsApproval' });
  });

  it('names the empty fields before an address that is not complete', async () => {
    resolved.values = { base: '', token: SECRET };
    const text = 'GET ${base}/x\nX: ${token:secret}';
    expect(await run({}, text)).toEqual({ kind: 'empty', names: ['base'] });
    expect(await run({}, text, true)).toMatchObject({
      kind: 'problems',
      problems: [{ line: 1, id: 'badAddress' }],
    });
    expect(await run({}, 'GET ${base}/x\nbroken')).toMatchObject({
      kind: 'problems',
      problems: [{ line: 2, id: 'badHeader' }],
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends an empty secret without a question', async () => {
    resolved.values = { q: '', token: '' };
    expect(await run({}, TEXT, true)).toMatchObject({ kind: 'done' });
    expect(steps).not.toContain('allow');
  });

  it('sends and stores nothing after a No', async () => {
    answer = false;
    expect(await run()).toEqual({ kind: 'refused' });
    expect(steps.at(-1)).toMatch(/^ask/);
  });

  it('asks for a login in the address too', async () => {
    await run({}, 'GET https://ada:${token:secret}@a.test/');
    expect(steps).toContain('ask ${token:secret} https://a.test');
  });

  it('asks nothing for a known host', async () => {
    allowed = true;
    await run();
    expect(steps).toEqual(['trust', 'resolve', 'isAllowed', 'send', 'store ok']);
  });

  it.each(['resolve', 'runScripts', 'isAllowed', 'ask', 'allow'] as const)(
    'can be cancelled while it waits in %s',
    async (step) => {
      const text = step === 'runScripts' ? TEXT + '\nX-S: ${s:script}' : TEXT;
      resolved.values['s'] = 'x';
      const waiting = vi.fn(() => new Promise<never>(() => undefined));
      const outcome = run({ [step]: waiting }, text);
      await vi.waitFor(() => {
        expect(waiting).toHaveBeenCalled();
      });
      controller.abort();
      expect(await outcome).toEqual({ kind: 'cancelled' });
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('does not store the agreement of a dialog that is answered after the cancel', async () => {
    let agree: (value: boolean) => void = () => undefined;
    const outcome = run({
      ask: () =>
        new Promise((resolve) => {
          agree = resolve;
          controller.abort();
        }),
    });
    expect(await outcome).toEqual({ kind: 'cancelled' });
    agree(true);
    await Promise.resolve();
    expect(steps).not.toContain('allow');
  });

  it('stores an error, without the value in its message', async () => {
    send.mockRejectedValue(new SendError('network', `${SECRET}.test:443: no answer`));
    expect(await run()).toMatchObject({
      kind: 'done',
      entry: { error: { id: 'network', message: '${token:secret}.test:443: no answer' } },
    });
    expect(steps.at(-1)).toBe('store ok');
  });

  it('shows the answer also when it cannot be stored', async () => {
    const error = new Error('Disk full');
    expect(await run({ store: () => Promise.reject(error) })).toMatchObject({
      kind: 'done',
      storeError: error,
      entry: { id: '', response: { status: 200 } },
    });
  });

  it('does not store a typed value that has the text of a secret', async () => {
    resolved.stored = { q: `a ${SECRET}`, other: 'b' };
    const outcome = await run();
    expect(outcome).toMatchObject({ entry: { values: { other: 'b' } } });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });
});
