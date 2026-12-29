// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequest } from '../src/api/build';
import { MAX_BODY_BYTES, UploadError, type UploadFile } from '../src/prompts/resolver';
import { SendError, type SendOptions } from '../src/api/send';
import { type ApiResponse, MAX_SHOWN_BYTES } from '../src/api/types';
import {
  type ScriptCall,
  ScriptCallError,
  type ScriptJob,
  type ScriptResult,
} from '../src/workflows/engine/client';
import { readWorkflows } from '../src/workflows/format';
import { runWorkflow } from '../src/workflows/runner';
import type { RunHost, RunInput, StepRun } from '../src/workflows/runTypes';
import type { Json, Workflow, WorkflowField, WorkflowStep } from '../src/workflows/types';
import { fieldsOfWorkflow } from '../src/workflows/workflowFields';

const HOST = 'https://a.test';
const PASSWORD = 'p"ss/wörd+1';

type Call = (call: ScriptCall) => Promise<Json>;
type FakeScript = (call: Call, job: ScriptJob, signal: AbortSignal) => Json | Promise<Json>;
type Answer = Partial<Omit<ApiResponse, 'body'>> & { body?: unknown };

/** By the text of the script. */
let scripts: Record<string, FakeScript>;
/** By the path of the address. */
let answers: Record<string, Answer | (() => Promise<Answer>)>;
let controller: AbortController;
const send = vi.fn<(request: ApiRequest, options: SendOptions) => void>();
const agree = vi.fn<RunHost['agree']>();
const progress = vi.fn<RunHost['progress']>();

beforeEach(() => {
  scripts = {};
  answers = {};
  controller = new AbortController();
  send.mockReset();
  agree.mockReset().mockResolvedValue(true);
  progress.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

const responseOf = ({ body, ...rest }: Answer, url: string): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', 'application/json']],
  durationMs: 1,
  url,
  redirects: 0,
  ...rest,
  body: new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body ?? {})),
});

const never = () => new Promise<never>(() => undefined);

const host: RunHost = {
  send: async (request, options) => {
    send(request, options);
    const answer = answers[new URL(request.url).pathname] ?? {};
    return responseOf(typeof answer === 'function' ? await answer() : answer, request.url);
  },
  // Like the real one: it never rejects, and it ends when the signal aborts.
  runScript: (job, scriptHost, signal) =>
    new Promise<ScriptResult>((resolve) => {
      const stop = (): void => {
        resolve({ ok: false, reason: 'cancelled', message: 'Cancelled.' });
      };
      if (signal.aborted) {
        stop();
      }
      signal.addEventListener('abort', stop);
      const script = scripts[job.script] ?? (() => null);
      void Promise.resolve()
        .then(() => script((call) => scriptHost.call(call), job, signal))
        .then(
          (value) => {
            resolve({ ok: true, value });
          },
          (error: unknown) => {
            resolve({ ok: false, reason: 'failed', message: (error as Error).message, line: 3 });
          },
        );
    }),
  agree,
  progress,
  now: () => 1000,
};

const get = (id: string, more: Partial<WorkflowStep> = {}): WorkflowStep =>
  ({ id, type: 'request', request: `GET ${HOST}/${id}`, ...more }) as WorkflowStep;
const script = (id: string, more: Partial<WorkflowStep> = {}): WorkflowStep =>
  ({ id, type: 'script', language: 'typescript', script: id, ...more }) as WorkflowStep;
const request = (address: string, options = {}): ScriptCall => ({
  name: 'request',
  method: 'GET',
  address,
  options,
});

const SECRET_FIELD: WorkflowField[] = [{ name: 'password', type: 'secret' }];
const withSecret = (id: string): WorkflowStep =>
  get(id, { request: `GET ${HOST}/${id}\nX-Key: \${password:secret}` });

function run(steps: WorkflowStep[], change: Partial<RunInput> & { fields?: never } = {}) {
  const workflow: Workflow = change.workflow ?? {
    id: 'w',
    title: 'W',
    fields: SECRET_FIELD,
    steps,
  };
  return runWorkflow(host, {
    workflow,
    hosts: [HOST],
    signal: controller.signal,
    values: { password: PASSWORD },
    uploads: new Map(),
    ...change,
    fields: fieldsOfWorkflow(workflow, change.server),
  });
}

const statesOf = ({ steps }: { steps: StepRun[] }) => steps.map(({ state }) => state);
const paths = () => send.mock.calls.map(([{ url }]) => new URL(url).pathname);

describe('a forbidden host out of a hidden value', () => {
  const NAME = 'api.internal.example';
  const workflowOf = (type: string, step: WorkflowStep): Workflow => ({
    id: 'w',
    title: 'W',
    fields: type === 'dotenv' ? [] : ([{ name: 'base', type }] as WorkflowField[]),
    steps: [step],
  });

  it.each(['dotenv', 'env', 'secret'])(
    'names the placeholder of the type %s and never the host',
    async (type) => {
      const step = get('a', { request: 'GET ${base:' + type + '}/a' });
      const result = await run([], {
        workflow: workflowOf(type, step),
        hosts: ['https://other.example'],
        values: { base: 'https://' + NAME + '/v1' },
      });
      expect(result.steps[0]?.error?.message).toContain(
        'The workflow may not call the host of ${base:' + type + '}.',
      );
      expect(JSON.stringify([result, progress.mock.calls])).not.toContain(NAME);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('does not name it when the user says no to the secrets', async () => {
    agree.mockResolvedValue(false);
    const step = get('a', { request: 'GET https://${base:dotenv}/a' });
    const result = await run([], {
      workflow: workflowOf('dotenv', step),
      hosts: ['https://' + NAME],
      values: { base: NAME },
    });
    expect(result.steps[0]?.error?.message).toBe(
      'You did not allow to send the secrets of this request to the host of ${base:dotenv}.',
    );
    expect(JSON.stringify([result, progress.mock.calls])).not.toContain(NAME);
  });

  it('names a host that is written in the request, also with a secret in the path', async () => {
    const step = get('a', { request: 'GET https://api.${x}.test/${base:dotenv}' });
    const result = await run([], {
      workflow: workflowOf('dotenv', step),
      values: { base: 'abcdef', x: 'shop' },
    });
    expect(result.steps[0]?.error?.message).toContain('may not call https://api.shop.test.');
  });

  it('names a written host with the placeholder of a value that is a part of it', async () => {
    const step = get('a', { request: 'GET https://api.shop.test/x\nX-Shop: ${base:env}' });
    const options = { workflow: workflowOf('env', step), values: { base: 'shop' } };
    // The run hides each value, also here: the plain host beside the hidden request would show the value.
    const shown = 'https://api.${base:env}.test.';
    const forbidden = await run([], { ...options, hosts: ['https://other.example'] });
    expect(forbidden.steps[0]?.error?.message).toContain('may not call ' + shown);
    agree.mockResolvedValue(false);
    const refused = await run([], { ...options, hosts: ['https://api.shop.test'] });
    expect(refused.steps[0]?.error?.message).toContain('this request to ' + shown);
  });
});

describe('the values of the fields', () => {
  it('gives scripts only texts and files, and only the names of secrets', async () => {
    const types = ['text', 'multiline', 'file', 'secret', 'env'] as const;
    let input: ScriptJob['input'] | undefined;
    scripts = {
      a: (_call, job) => {
        input = job.input;
        return null;
      },
    };
    const values = Object.fromEntries([...types, 'dotenv'].map((type) => [type, 'value-' + type]));
    const server = 'https://${dotenv:dotenv}.test';
    const workflow: Workflow = {
      id: 'w',
      title: 'W',
      fields: types.map((type) => ({ name: type, type })),
      steps: [script('a')],
    };
    const result = await run([], { workflow, server, values });
    expect(result.state).toBe('passed');
    expect(input?.values).toEqual({
      text: 'value-text',
      multiline: 'value-multiline',
      file: 'value-file',
    });
    expect(Object.keys(input?.secrets ?? {}).sort()).toEqual(['env', 'secret']);
    expect(JSON.stringify(input)).not.toMatch(/value-(?:secret|env|dotenv)/);
  });

  it('puts a dotenv value of the server only into the request of a script', async () => {
    scripts = { a: (call) => call(request('/x')).then(() => null) };
    const workflow: Workflow = { id: 'w', title: 'W', steps: [script('a')] };
    const server = 'https://${name:dotenv}/v1';
    const values = { name: 'api.internal.example' };
    const result = await run([], { workflow, server, values, hosts: ['https://' + values.name] });
    expect(result.state).toBe('passed');
    expect(send.mock.calls[0]?.[0].url).toBe('https://api.internal.example/v1/x');
  });
});

describe('steps', () => {
  it('runs the workflow of the fixture, and gives values to later steps', async () => {
    const file = path.join(__dirname, 'fixtures', 'api', 'shop-3.1.http-workflows');
    const read = readWorkflows(await readFile(file, 'utf8'));
    const workflow = read.ok ? read.file.workflows[0] : undefined;
    if (!workflow) {
      throw new Error('The fixture is broken.');
    }
    const [pick = '', check = ''] = workflow.steps.flatMap((step) =>
      step.type === 'script' ? [step.script] : [],
    );
    answers = {
      '/v2/login': { body: { token: 'abc' } },
      '/v2/carts': { status: 201, body: { items: [1] } },
      '/v2/products': { body: { items: [{ id: 'p1', price: 4, inStock: true }] } },
    };
    scripts = {
      [pick]: async (call) => {
        const list = (await call(request('/products?limit=20'))) as {
          body: { items: { id: string; price: number }[] };
        };
        await call({ name: 'debug', key: 'candidates', value: list.body.items.length });
        const [product] = list.body.items;
        return { productId: product?.id ?? '', price: product?.price ?? 0 };
      },
      [check]: (_call, { language, input }) => {
        const { pickProduct, createCart } = input.steps as Record<string, Record<string, Json>>;
        expect(createCart?.['body']).toEqual({ items: [1] });
        expect(input.values).toEqual({ user: 'tester' });
        expect(Object.keys(input.secrets)).toEqual(['password']);
        expect(JSON.stringify(input)).not.toContain('top-secret');
        return { total: Number(pickProduct?.['price']) * 2, language };
      },
    };
    const server = 'https://api.shop.example/v2';
    const result = await run([], {
      workflow,
      server,
      hosts: ['https://api.shop.example'],
      values: { user: 'tester', password: 'top-secret' },
    });
    expect(result).toMatchObject({
      at: 1000,
      state: 'passed',
      server,
      workflow,
      steps: [
        { id: 'login', state: 'passed', response: { status: 200 } },
        { id: 'createCart', state: 'passed', response: { status: 201 } },
        {
          id: 'pickProduct',
          state: 'passed',
          result: { productId: 'p1', price: 4 },
          debug: [{ name: 'candidates', value: 1 }],
          requests: [{ method: 'GET', url: server + '/products?limit=20', status: 200 }],
        },
        { id: 'checkTotal', state: 'passed', result: { total: 8, language: 'python' } },
      ],
    });
    expect(paths()).toEqual(['/v2/login', '/v2/carts', '/v2/products']);
    expect(send.mock.calls[1]?.[0].headers).toContainEqual(['Authorization', 'Bearer abc']);
    expect(new TextDecoder().decode(send.mock.calls[0]?.[0].body)).toContain('top-secret');
    expect(result.steps[0]?.request).toBe(
      'POST https://api.shop.example/v2/login\nContent-Type: application/json\n\n' +
        '{\n  "user": "tester",\n  "password": "${password:secret}"\n}',
    );
  });

  it.each([
    [200, undefined, 'passed'],
    [399, undefined, 'passed'],
    [404, undefined, 'failed'],
    [404, [404], 'passed'],
    [200, [404], 'failed'],
    [200, [], 'passed'],
  ])('status %s with expectStatus %j: %s', async (status, expectStatus, state) => {
    answers = { '/a': { status } };
    const step = get('a', expectStatus ? { expectStatus } : {});
    const result = await run([step, get('b')]);
    expect(statesOf(result)).toEqual([state, state === 'passed' ? 'passed' : 'skipped']);
    expect(result.state).toBe(state);
    if (state === 'failed') {
      expect(result.steps[0]).toMatchObject({
        response: { status },
        error: { message: expect.stringContaining('The status is ' + String(status)) as string },
      });
      expect(paths()).toEqual(['/a']);
    }
  });

  it('goes on after a failed step with continueOnError, but the run is failed', async () => {
    answers = { '/a': { status: 500 } };
    const result = await run([
      get('a', { continueOnError: true }),
      get('b', { request: `GET ${HOST}/b?s=\${steps.a.status}` }),
    ]);
    expect(result.state).toBe('failed');
    expect(statesOf(result)).toEqual(['failed', 'passed']);
    expect(send.mock.calls[1]?.[0].url).toBe(HOST + '/b?s=500');
  });

  it('starts nothing when the fields have a problem', async () => {
    let started = false;
    scripts = {
      s: () => {
        started = true;
        return null;
      },
    };
    // In "fields" the name is a secret, here it is a normal text.
    const result = await run([script('s'), get('a', { request: `GET ${HOST}/\${password}` })]);
    expect(result.state).toBe('failed');
    expect(statesOf(result)).toEqual(['skipped', 'skipped']);
    expect(started).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(agree).not.toHaveBeenCalled();
  });

  it('runs up to one step', async () => {
    const steps = [get('a'), get('b'), get('c')];
    const result = await run(steps, { upTo: 'b' });
    expect(result).toMatchObject({ state: 'passed', upTo: 'b' });
    expect(statesOf(result)).toEqual(['passed', 'passed', 'skipped']);
    const unknown = await run(steps, { upTo: 'x' });
    expect(unknown.state).toBe('failed');
    expect(statesOf(unknown)).toEqual(['skipped', 'skipped', 'skipped']);
  });

  it('names a value that is not there, and sends nothing', async () => {
    const use = (name: string) => get('b', { request: `GET ${HOST}/b/\${${name}}` });
    const missing = await run([get('a'), use('steps.a.body.token')]);
    expect(missing.steps[1]?.error?.message).toBe(
      '"body.token" is not in the result of the step "a".',
    );
    expect((await run([use('steps.c.body')])).steps[0]?.error?.message).toBe(
      'The step "c" has no result.',
    );
    expect(paths()).toEqual(['/a']);
  });

  it('shows the problem of a request with its line', async () => {
    const result = await run([get('a', { request: `GET ${HOST}/a\nbroken` })]);
    expect(result.steps[0]).toMatchObject({ state: 'failed', error: { line: 2 } });
  });

  it('shows the error of a script with its line, and of a request', async () => {
    scripts = { s: () => Promise.reject(new Error('No product.')) };
    expect((await run([script('s')])).steps[0]).toMatchObject({
      state: 'failed',
      error: { message: 'No product.', line: 3 },
    });
    answers = { '/a': () => Promise.reject(new SendError('network', 'a.test:443: no answer')) };
    expect((await run([get('a')])).steps[0]).toMatchObject({
      state: 'failed',
      error: { message: 'a.test:443: no answer' },
    });
  });

  it('tells the view about each change, and survives a view that is closed', async () => {
    progress.mockImplementation(() => {
      throw new Error('disposed');
    });
    expect((await run([get('a'), get('b')])).state).toBe('passed');
    const running = progress.mock.calls.map(([, id]) => id);
    expect(running).toEqual(['a', 'a', undefined, 'b', 'b', undefined, undefined]);
  });
});

describe('cancel', () => {
  const steps = [get('a'), get('b')];

  it('in a request', async () => {
    answers = { '/a': never };
    const running = run(steps);
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalled();
    });
    controller.abort();
    const result = await running;
    expect(result.state).toBe('cancelled');
    expect(statesOf(result)).toEqual(['cancelled', 'skipped']);
    expect(send.mock.calls[0]?.[1].signal.aborted).toBe(true);
  });

  it('in a script, also with a request that is open', async () => {
    answers = { '/x': never };
    scripts = { s: (call) => call(request(HOST + '/x')) };
    const running = run([script('s', { continueOnError: true }), get('b')]);
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalled();
    });
    controller.abort();
    const result = await running;
    expect(result.state).toBe('cancelled');
    expect(statesOf(result)).toEqual(['cancelled', 'skipped']);
    expect(result.steps[0]?.requests).toMatchObject([{ error: 'Cancelled.' }]);
  });

  it('in a question', async () => {
    agree.mockImplementation(never);
    const running = run([withSecret('a'), get('b')]);
    await vi.waitFor(() => {
      expect(agree).toHaveBeenCalled();
    });
    controller.abort();
    expect(statesOf(await running)).toEqual(['cancelled', 'skipped']);
    expect(send).not.toHaveBeenCalled();
  });

  it('between two steps', async () => {
    progress.mockImplementation((runs, id) => {
      if (id === undefined && runs.length === 1) {
        controller.abort();
      }
    });
    const result = await run([...steps, get('c')]);
    expect(result.state).toBe('cancelled');
    expect(statesOf(result)).toEqual(['passed', 'cancelled', 'skipped']);
    expect(paths()).toEqual(['/a']);
  });
});

describe('time', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('ends a request and a script after timeoutMs, and leaves no timer', async () => {
    answers = { '/a': never };
    scripts = { s: never };
    const more = { timeoutMs: 2000, continueOnError: true };
    const running = run([get('a', more), script('s', more)]);
    await vi.advanceTimersByTimeAsync(4000);
    const result = await running;
    expect(result.state).toBe('failed');
    for (const step of result.steps) {
      expect(step).toMatchObject({
        state: 'failed',
        durationMs: 2000,
        error: { message: 'The step took longer than 2 seconds.' },
      });
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends a step after 30 seconds without timeoutMs', async () => {
    answers = { '/a': never };
    const running = run([get('a')]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await running).steps[0]?.durationMs).toBe(30_000);
  });

  it('ends the run after 10 minutes, also with continueOnError', async () => {
    const more = { timeoutMs: 300_000, continueOnError: true };
    // The third step starts right before the end.
    scripts['s'] = (_call, _job, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          resolve(null);
        }, 299_000);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
        });
      });
    const running = run(['s1', 's2', 's3', 's4'].map((id) => script(id, { ...more, script: 's' })));
    await vi.advanceTimersByTimeAsync(600_000);
    const result = await running;
    expect(result).toMatchObject({ state: 'failed', durationMs: 600_000 });
    expect(statesOf(result)).toEqual(['passed', 'passed', 'failed', 'skipped']);
    expect(result.steps[2]?.error?.message).toBe('The run took longer than 10 minutes.');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stands still while a question is open', async () => {
    agree.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            resolve(true);
          }, 3_600_000),
        ),
    );
    answers = { '/b': never };
    const running = run([withSecret('a'), get('b', { timeoutMs: 1000 })]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await running;
    expect(statesOf(result)).toEqual(['passed', 'failed']);
    expect(result.steps[0]?.durationMs).toBe(0);
    expect(result.durationMs).toBe(1000);
  });

  it('ends requests that a script did not wait for', async () => {
    answers = { '/x': never };
    scripts = {
      s: async (call) => {
        void call(request(HOST + '/x')).catch(() => undefined);
        void call({ name: 'sleep', ms: 5000 }).catch(() => undefined);
        await Promise.resolve();
        return 1;
      },
    };
    const result = await run([script('s')]);
    expect(result.steps[0]).toMatchObject({
      state: 'passed',
      result: 1,
      requests: [{ error: 'Cancelled.' }],
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('hosts', () => {
  it('refuses a host before the send, for request steps and scripts', async () => {
    let text = '';
    scripts = {
      s: async (call) => {
        await call(request('https://evil.test/x')).catch((error: unknown) => {
          expect(error).toBeInstanceOf(ScriptCallError);
          text = (error as Error).message;
        });
        return null;
      },
    };
    const evil = get('a', { request: 'GET https://evil.test/a', continueOnError: true });
    const result = await run([evil, script('s')]);
    expect(result.steps[0]?.error?.message).toContain('may not call https://evil.test');
    expect(text).toContain('may not call https://evil.test');
    expect(result.steps[1]?.requests).toMatchObject([{ error: text }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('checks an address that comes from an answer, and a port', async () => {
    answers = { '/a': { body: { url: 'https://evil.test' } } };
    const result = await run([get('a'), get('b', { request: 'GET ${steps.a.body.url}/b' })]);
    expect(result.steps[1]?.error?.message).toContain('https://evil.test');
    const port = await run([get('a', { request: `GET ${HOST}:8443/a` })]);
    expect(port.state).toBe('failed');
    expect(paths()).toEqual(['/a']);
  });

  it('gives the check to the sender, for redirects', async () => {
    scripts = { s: (call) => call(request(HOST + '/x')) };
    await run([get('a', { timeoutMs: 120_000 }), script('s')]);
    expect(send).toHaveBeenCalledTimes(2);
    for (const [, { isAllowedHost }] of send.mock.calls) {
      expect(isAllowedHost?.(HOST)).toBe(true);
      expect(isAllowedHost?.('http://a.test')).toBe(false);
    }
    expect(send.mock.calls[0]?.[1].idleMs).toBe(120_000);
  });
});

describe('questions', () => {
  const keyed: FakeScript = (call, { input }) =>
    call(request(HOST + '/x', { headers: { 'X-Key': input.secrets['password'] } }));

  it('asks for each request with a secret, and never for others', async () => {
    scripts = { s: keyed };
    await run([withSecret('a'), get('b'), script('s'), withSecret('c')]);
    expect(agree.mock.calls.map(([{ url }]) => new URL(url).pathname)).toEqual(['/a', '/x', '/c']);
    expect(agree.mock.calls[0]?.[1]).toEqual({ password: PASSWORD });
  });

  it('fails the step after a No', async () => {
    agree.mockResolvedValue(false);
    scripts = { s: keyed };
    const result = await run([withSecret('a'), get('b')]);
    expect(statesOf(result)).toEqual(['failed', 'skipped']);
    expect(result.steps[0]?.error?.message).toContain('You did not allow');
    expect((await run([script('s')])).steps[0]).toMatchObject({
      state: 'failed',
      error: { message: expect.stringContaining('You did not allow') as string },
    });
    expect(send).not.toHaveBeenCalled();
  });

  const refused = {
    state: 'failed',
    error: { message: expect.stringContaining('You did not allow') as string },
  };
  const calm = (work: Promise<Json>) => work.catch(() => null);

  it('takes a No as final when the script tries again', async () => {
    agree.mockResolvedValue(false);
    scripts = {
      s: async (call, job, signal) => {
        for (let index = 0; index < 5; index++) {
          await calm(Promise.resolve(keyed(call, job, signal)));
        }
        return 'done';
      },
    };
    const result = await run([script('s', { continueOnError: true }), get('b')]);
    expect(agree).toHaveBeenCalledTimes(1);
    expect(result.state).toBe('failed');
    expect(statesOf(result)).toEqual(['failed', 'passed']);
    expect(result.steps[0]).toMatchObject({
      ...refused,
      requests: [{ error: expect.stringContaining('You did not allow') as string }],
    });
    expect(paths()).toEqual(['/b']);
  });

  it('never shows the questions that wait after a No', async () => {
    agree.mockResolvedValue(false);
    scripts = {
      s: async (call, job, signal) => {
        await Promise.allSettled(
          [1, 2, 3].map(async () => {
            await keyed(call, job, signal);
          }),
        );
        return 'done';
      },
    };
    const result = await run([script('s')]);
    expect(agree).toHaveBeenCalledTimes(1);
    expect(result.steps[0]).toMatchObject(refused);
    expect(result.steps[0]?.requests?.map(({ error }) => error)).toEqual([
      expect.stringContaining('You did not allow'),
      'Cancelled.',
      'Cancelled.',
    ]);
  });

  it('fails after a No also when the script still gives a result', async () => {
    agree.mockResolvedValue(false);
    let ended = false;
    const engine = vi
      .spyOn(host, 'runScript')
      .mockImplementationOnce(async (job, calls, signal) => {
        await calm(Promise.resolve(keyed((call) => calls.call(call), job, signal)));
        ended = signal.aborted;
        return { ok: true, value: 'done' };
      });
    const result = await run([script('s')]);
    engine.mockRestore();
    expect(ended).toBe(true);
    expect(result.steps[0]).toMatchObject(refused);
    expect(result.steps[0]).not.toHaveProperty('result');
  });

  it('asks one question after the other for requests at the same time', async () => {
    let open = 0;
    agree.mockImplementation(async () => {
      expect(++open).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open--;
      return true;
    });
    scripts = {
      s: async (call, job, signal) => {
        await Promise.all([
          keyed(call, job, signal),
          call(request(HOST + '/plain')),
          keyed(call, job, signal),
          keyed(call, job, signal),
        ]);
        return null;
      },
    };
    expect((await run([script('s')])).state).toBe('passed');
    expect(agree).toHaveBeenCalledTimes(3);
  });
});

describe('results for scripts', () => {
  it('gives null for the biggest body when all are over 5 MB', async () => {
    const MB = 1024 * 1024;
    answers = {
      '/a': { body: { t: 'a'.repeat(3 * MB) } },
      '/b': { body: { t: 'b'.repeat(4 * MB) } },
    };
    let steps: Record<string, Json> = {};
    scripts = {
      s: (_call, { input }) => {
        steps = input.steps;
        return null;
      },
    };
    const result = await run([get('a'), get('b'), script('s')]);
    expect(steps).toMatchObject({ a: { status: 200 }, b: { status: 200, body: null } });
    expect((steps['a'] as { body: { t: string } }).body.t).toHaveLength(3 * MB);
    expect(result.steps[2]?.log).toEqual([
      'The body of the step "b" is null in this script: all results together can have at most 5 MB.',
    ]);
    // Requests still have the real body.
    expect(result.steps[1]?.response?.body.length).toBeGreaterThan(4 * MB);
  });
});

describe('unexpected errors', () => {
  const deep = '['.repeat(100_000) + ']'.repeat(100_000);

  it('JSON with thousands of levels is a failed step, not a rejected promise', async () => {
    answers = { '/a': { body: deep } };
    const first = get('a');
    const useIt = get('b', { request: `POST ${HOST}/b\n\n\${steps.a.body}` });
    for (const second of [useIt, script('s')]) {
      const result = await run([first, second]);
      expect(statesOf(result)).toEqual(['passed', 'failed']);
      expect(result.steps[1]?.error?.message).toContain('too deep');
    }
  });

  it('any other error has a text without secrets', async () => {
    agree.mockRejectedValue(new Error('store of ' + PASSWORD));
    const result = await run([withSecret('a')]);
    expect(result.steps[0]).toMatchObject({
      state: 'failed',
      error: { message: 'Unexpected error: store of ${password:secret}' },
    });
  });
});

describe('secrets', () => {
  const base64 = Buffer.from(PASSWORD).toString('base64').replace(/=+$/, '');
  const forms = [
    PASSWORD,
    encodeURIComponent(PASSWORD),
    JSON.stringify(PASSWORD).slice(1, -1),
    base64,
    base64.replaceAll('+', '-').replaceAll('/', '_'),
    Buffer.from('ada:' + PASSWORD)
      .toString('base64')
      .replace(/=+$/, ''),
  ];

  /** With the bodies as text: JSON.stringify writes them as numbers. */
  const textOf = (value: unknown): string =>
    JSON.stringify(value, (_key, item: unknown) =>
      item instanceof Uint8Array ? new TextDecoder().decode(item) : item,
    );

  it('are nowhere in a run, also when the server repeats them', async () => {
    answers = {
      '/login': {
        url: `${HOST}/next?p=${encodeURIComponent(PASSWORD)}`,
        redirects: 1,
        headers: [
          ['Content-Type', 'application/json'],
          ['X-Echo', PASSWORD],
          ['X-Base64', base64],
        ],
        body: { forms, password: PASSWORD },
      },
    };
    let secret = '';
    scripts = {
      s: async (call, { input }) => {
        secret = input.secrets['password'] ?? '';
        const again = await call(
          request(HOST + '/login', { headers: { 'X-Key': secret }, body: { p: secret } }),
        );
        await call({ name: 'debug', key: 'answer', value: again });
        await call({ name: 'log', text: forms.join(' ') + secret });
        return { all: input.steps, again, secret, [PASSWORD]: 1 };
      },
      fails: (_call, { input }) => {
        throw new Error('Bad: ' + forms.join(' ') + (input.secrets['password'] ?? ''));
      },
    };
    const login = get('login', {
      request: `POST ${HOST}/login\nAuthorization: Basic ada:\${password:secret}\nContent-Type: application/json\n\n{"p":"\${password:secret}"}`,
    });
    const reuse = get('reuse', { request: `POST ${HOST}/login\n\n\${steps.s.secret}` });
    const result = await run([
      login,
      script('s'),
      reuse,
      script('fails', { continueOnError: true }),
    ]);
    expect(statesOf(result)).toEqual(['passed', 'passed', 'passed', 'failed']);
    expect(send.mock.calls[0]?.[0].headers[0]?.[1]).toBe(
      'Basic ' + Buffer.from('ada:' + PASSWORD).toString('base64'),
    );
    expect(send.mock.calls[1]?.[0].headers[0]).toEqual(['X-Key', PASSWORD]);

    const shown = [textOf(result), ...progress.mock.calls.map(([steps]) => textOf(steps))];
    expect(secret).toMatch(/^[\da-f]{32}$/);
    for (const text of shown) {
      for (const form of [...forms, secret]) {
        expect(text).not.toContain(form);
        expect(text).not.toContain(JSON.stringify(form).slice(1, -1));
      }
    }
    expect(textOf(result)).toContain('${password:secret}');
  });

  it('gives new markers to each run of a script step', async () => {
    const seen: (string | undefined)[] = [];
    scripts = {
      s: (_call, { input }) => {
        seen.push(input.secrets['password']);
        return null;
      },
    };
    await run([script('s'), script('t', { script: 's' })]);
    expect(new Set(seen).size).toBe(2);
  });

  it('sends the placeholder of a server as plain text', async () => {
    answers = { '/a': { body: { evil: '${password:secret}' } } };
    scripts = {
      s: (call, { input }) => {
        const { a } = input.steps as unknown as { a: { body: { evil: string } } };
        return call(request(HOST + '/x', { headers: { 'X-A': a.body.evil } }));
      },
    };
    await run([get('a'), script('s')]);
    expect(send.mock.calls[1]?.[0].headers).toEqual([['X-A', '${password:secret}']]);
    expect(agree).not.toHaveBeenCalled();
  });

  it('are not in the server of the run', async () => {
    const result = await run([get('a')], {
      server: 'https://x.test/' + 'k-123456',
      values: { password: 'k-123456' },
    });
    expect(result.server).toBe('https://x.test/${password:secret}');
  });
});

describe('files', () => {
  const HOST_PATH = '/host/secret-folder/a.png';
  const FORM = `POST ${HOST}/a\nContent-Type: multipart/form-data\n\n`;
  const FIELDS: WorkflowField[] = [{ name: 'p', type: 'upload' }, ...SECRET_FIELD];
  const read = vi.fn<UploadFile['read']>();
  const upload: UploadFile = {
    fileName: 'a.png',
    size: 12,
    hostPath: HOST_PATH,
    read,
    tooBig: () => new UploadError('The file is larger than 50 MB.'),
  };

  beforeEach(() => {
    read.mockReset().mockImplementation(() => Promise.resolve(Buffer.from('file content')));
  });

  const runFiles = (steps: WorkflowStep[], change: Partial<RunInput> & { fields?: never } = {}) =>
    run([], {
      workflow: { id: 'w', title: 'W', fields: FIELDS, steps },
      values: { p: 'a.png', password: PASSWORD, t: 'x' },
      uploads: new Map([['p', upload]]),
      ...change,
    });
  const sentRequest = (): ApiRequest => {
    const [first] = send.mock.calls;
    if (!first) {
      throw new Error('Nothing was sent.');
    }
    return first[0];
  };
  const sentText = (): string => new TextDecoder().decode(sentRequest().body);

  it('sends a file in a request step and does not show its content', async () => {
    const result = await runFiles([get('a', { request: FORM + 't=x\nf=${p:upload}' })]);
    expect(result.state).toBe('passed');
    expect(sentText()).toContain('file content');
    const [step] = result.steps;
    expect(step?.request).toMatch(/\n\nt=x\nf=\[file a\.png, 12 B\]$/);
    expect(step?.form?.parts).toEqual([
      { name: 't', value: 'x' },
      { name: 'f', value: '[file a.png, 12 B]' },
    ]);
    expect(step?.request?.startsWith(`${step.form?.head ?? '-'}\n\n`)).toBe(true);
    const all = JSON.stringify([result, progress.mock.calls]);
    expect(all).not.toContain('file content');
    expect(all).not.toContain('secret-folder');
  });

  it('shows the written type of a part, and reads a file of two parts once', async () => {
    const text = FORM + 'm={"a":1};type=application/json\nf=${p:upload};type=a/b\ng=${p:upload}';
    const { steps } = await runFiles([get('a', { request: text })]);
    expect(steps[0]?.request).toMatch(
      /\n\nm=\{"a":1\};type=application\/json\nf=\[file a\.png, 12 B\];type=a\/b\ng=\[file a\.png, 12 B\]$/,
    );
    expect(steps[0]?.form?.parts[1]).toEqual({
      name: 'f',
      type: 'a/b',
      value: '[file a.png, 12 B]',
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('sends one file as the body and shows its name and size', async () => {
    const text = `PUT ${HOST}/a\nContent-Type: image/png\n\n\${p:upload}`;
    const { steps } = await runFiles([get('a', { request: text })]);
    expect(sentText()).toBe('file content');
    expect(steps[0]?.request).toBe(`PUT ${HOST}/a\nContent-Type: image/png\n\n[file a.png, 12 B]`);
    expect(steps[0]).not.toHaveProperty('form');
  });

  it('hides a secret in the text and in the parts of a form', async () => {
    const text = FORM + 'password=${password:secret}\nj={"a":"${password:secret}"};type=a/json';
    const result = await runFiles([get('a', { request: text })]);
    expect(sentText()).toContain(PASSWORD);
    const [step] = result.steps;
    expect(step?.form?.parts).toEqual([
      { name: 'password', value: '${password:secret}' },
      { name: 'j', type: 'a/json', value: '{"a":"${password:secret}"}' },
    ]);
    expect(step?.request).toContain(
      '\n\npassword=${password:secret}\nj={"a":"${password:secret}"}',
    );
    const all = JSON.stringify([result, progress.mock.calls]);
    expect(all).not.toContain('ss/w');
  });

  it('has no form for another body', async () => {
    const { steps } = await runFiles([get('a', { request: `POST ${HOST}/a\n\nt=x` })]);
    expect(steps[0]?.request).toBe(`POST ${HOST}/a\n\nt=x`);
    expect(steps[0]).not.toHaveProperty('form');
    expect(read).not.toHaveBeenCalled();
  });

  it('cuts the values of a form together', async () => {
    const values = { p: 'a.png', a: 'ä'.repeat(MAX_SHOWN_BYTES / 2 - 1), b: 'b'.repeat(10) };
    const { steps } = await runFiles([get('a', { request: FORM + 'a=${a}\nb=${b}\nc=c' })], {
      values,
    });
    const [step] = steps;
    expect(step?.form?.parts).toEqual([
      { name: 'a', value: values.a },
      { name: 'b', value: 'bb' },
    ]);
    expect(Buffer.byteLength(step?.request ?? '')).toBeLessThanOrEqual(MAX_SHOWN_BYTES);
    expect(sentText()).toContain(values.b);
  });

  it('leaves out a file that is not chosen', async () => {
    const steps = [get('a', { request: FORM + 't=x\nf=${p:upload}' })];
    const result = await runFiles(steps, { values: { p: '' }, uploads: new Map() });
    expect(result.steps[0]?.form?.parts).toEqual([{ name: 't', value: 'x' }]);
  });

  it.each(['', ' \n', 'f=${p:upload}'])('shows no form for the empty form %j', async (body) => {
    const steps = [get('a', { request: FORM + body })];
    const result = await runFiles(steps, { values: { p: '' }, uploads: new Map() });
    expect(sentRequest().body).toHaveLength(0);
    expect(result.steps[0]?.request).toBe(FORM.trimEnd());
    expect(result.steps[0]).not.toHaveProperty('form');
  });

  it('fails the step when the file is gone, without a path, and stops the run', async () => {
    const cause = new Error('ENOENT: ' + HOST_PATH);
    read.mockRejectedValue(new UploadError('The file or folder does not exist.', { cause }));
    const result = await runFiles([get('a', { request: FORM + 'f=${p:upload}' }), get('b')]);
    expect(statesOf(result)).toEqual(['failed', 'skipped']);
    // An agent gets no reason, see "internal" of StepRun.
    expect(result.steps[0]?.error).toEqual({
      message: '"p": The file or folder does not exist.',
      internal: true,
    });
    expect(JSON.stringify([result, progress.mock.calls])).not.toContain('secret-folder');
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses files that are too big together before it reads one', async () => {
    const big = { ...upload, size: MAX_BODY_BYTES };
    const uploads = new Map([
      ['p', upload],
      ['q', big],
    ]);
    const { steps } = await runFiles(
      [get('a', { request: FORM + 'f=${p:upload}\ng=${q:upload}' })],
      { values: { p: 'a.png', q: 'a.png' }, uploads },
    );
    expect(steps[0]?.error?.message).toBe('"q": The file is larger than 50 MB.');
    expect(read).not.toHaveBeenCalled();
  });

  it('does not wait for a file after a cancel or the time limit', async () => {
    read.mockImplementation(never);
    const step = get('a', { request: FORM + 'f=${p:upload}', timeoutMs: 20 });
    const late = await runFiles([step]);
    expect(late.steps[0]?.error?.message).toBe('The step took longer than 0.02 seconds.');
    const cancelled = runFiles([{ ...step, timeoutMs: 10_000 }]);
    controller.abort();
    expect((await cancelled).state).toBe('cancelled');
    expect(send).not.toHaveBeenCalled();
  });

  it('gives a script no value of the field', async () => {
    let input: ScriptJob['input'] | undefined;
    scripts = {
      a: (_call, job) => {
        input = job.input;
        return null;
      },
    };
    await runFiles([script('a')], { values: { p: 'a.png' } });
    expect(input?.values).toEqual({});
    expect(input?.secrets).not.toHaveProperty('p');
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a form of a script', async () => {
    const options = { headers: { 'Content-Type': 'multipart/form-data' }, body: 'a=1' };
    scripts = { a: (call) => call(request('/a', options)) };
    const result = await runFiles([script('a')], { server: HOST });
    expect(result.steps[0]?.error?.message).toBe(
      'ctx.request cannot send a form as multipart/form-data without a boundary. Use a request step.',
    );
    expect(send).not.toHaveBeenCalled();
  });
});
