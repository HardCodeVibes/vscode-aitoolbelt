// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Runs and stores a workflow without a view, and makes the masked copy for an agent. The network and the
// script engine are not real.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn<(request: unknown, options: { signal: AbortSignal }) => Promise<unknown>>(),
  script: vi.fn<(file: string, job: unknown, host: ScriptHost) => Promise<ScriptResult>>(),
  credentialsOf: vi.fn<typeof credentialsOf>(),
}));

vi.mock('vscode', async () =>
  (await vi.importActual<typeof import('./helpers/apiVscode')>('./helpers/apiVscode')).fakeVscode(),
);
vi.mock('../src/api/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/api/send')>()),
  sendRequest: mocks.send,
}));
vi.mock('../src/workflows/engine/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/workflows/engine/client')>()),
  runScript: mocks.script,
}));
vi.mock('../src/workflows/agent/agentMask', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/workflows/agent/agentMask')>()),
  credentialsOf: mocks.credentialsOf,
}));

import type { ApiResponse } from '../src/api/types';
import { UploadError, type UploadFile } from '../src/prompts/resolver';
import { fileKey } from '../src/utils/folders';
import type { credentialsOf } from '../src/workflows/agent/agentMask';
import type {
  ScriptCall,
  ScriptHost,
  ScriptJob,
  ScriptResult,
} from '../src/workflows/engine/client';
import { executeRun, type FinishedRun } from '../src/workflows/runExecution';
import type { PreparedRun } from '../src/workflows/runPreparation';
import { stepView } from '../src/workflows/runViews';
import type { Json, Workflow } from '../src/workflows/types';
import { fieldsOfWorkflow } from '../src/workflows/workflowFields';
import { host } from './helpers/boardVscode';
import { jsonResponse, openWorkflowWindow, type WorkflowWindow } from './helpers/workflowWindow';

const HOST = 'https://api.shop.test';
const TOKEN = 'q8ZtR4mLw2';
const COOKIE = 'c00kieValue77';
const PASSWORD = 'my-pass-word';

let shop: WorkflowWindow;
let controller: AbortController;
const progress = vi.fn();

beforeEach(async () => {
  shop = openWorkflowWindow();
  controller = new AbortController();
  progress.mockReset();
  mocks.send.mockReset().mockResolvedValue(jsonResponse({ id: 1 }));
  mocks.script.mockReset().mockResolvedValue({ ok: true, value: null });
  const real = await vi.importActual<typeof import('../src/workflows/agent/agentMask')>(
    '../src/workflows/agent/agentMask',
  );
  mocks.credentialsOf.mockReset().mockImplementation(real.credentialsOf);
});

afterEach(() => {
  vi.restoreAllMocks();
  shop.close();
});

const request = { id: 'load', type: 'request' as const, request: `GET ${HOST}/products` };
const script = {
  id: 'login',
  type: 'script' as const,
  language: 'typescript' as const,
  script: 'x',
};

function prepared(
  steps: Workflow['steps'] = [request],
  values: Record<string, string> = {},
  fields: Workflow['fields'] = [{ name: 'password', type: 'secret' }],
): PreparedRun {
  const workflow: Workflow = { id: 'buy', title: 'Buy', fields, steps };
  return {
    input: {
      ...{ workflow, hosts: [HOST], values, uploads: new Map() },
      fields: fieldsOfWorkflow(workflow, undefined),
    },
    environment: undefined,
  };
}

const execute = (run = prepared(), more: { agent?: string; upTo?: string } = {}) =>
  executeRun(shop.parts, shop.uri, run, { signal: controller.signal, progress, ...more });

async function finish(...args: Parameters<typeof execute>): Promise<FinishedRun> {
  const result = await execute(...args);
  if (result === 'running') {
    throw new Error('It already runs.');
  }
  return result;
}

const post = (address: string): ScriptCall => ({
  name: 'request',
  method: 'POST',
  address,
  options: {},
});

/** The script does this with ctx and returns the value. */
function scriptDoes(work: (call: (call: ScriptCall) => Promise<Json>) => Promise<Json>): void {
  mocks.script.mockImplementation(async (_file, _job, scriptHost) => {
    try {
      return { ok: true, value: await work((call) => scriptHost.call(call)) };
    } catch (error) {
      return { ok: false, reason: 'failed', message: (error as Error).message };
    }
  });
}

const loginAnswer = (): ApiResponse =>
  jsonResponse(
    { access_token: TOKEN },
    {
      headers: [
        ['Content-Type', 'application/json'],
        ['Set-Cookie', `sid=${COOKIE}; Path=/`],
      ],
    },
  );

const copyOf = async (id: string | undefined) =>
  shop.parts.agentRuns.read(await fileKey(shop.uri), id ?? '');
const userRun = async (id: string) => shop.parts.runs.read(await fileKey(shop.uri), id);

describe('executeRun', () => {
  it('runs, reports each step and stores the run, without an agent and without a copy', async () => {
    const { run, agentRunId } = await finish();
    expect(run).toMatchObject({ state: 'passed', steps: [{ id: 'load', state: 'passed' }] });
    expect(run).not.toHaveProperty('agent');
    expect(agentRunId).toBeUndefined();
    expect(await userRun(run.id)).toMatchObject({ id: run.id, state: 'passed' });
    expect(progress).toHaveBeenCalled();
    expect(shop.agentFiles()).toBe('');
  });

  it('does not collect credentials for a run of the user', async () => {
    mocks.send.mockResolvedValue(loginAnswer());
    scriptDoes((call) => call(post(`${HOST}/login`)));
    await finish(prepared([script]));
    expect(mocks.credentialsOf).not.toHaveBeenCalled();
  });

  it('runs a workflow only once at a time', async () => {
    let end = (): void => undefined;
    mocks.send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          end = () => {
            resolve(jsonResponse({}));
          };
        }),
    );
    const first = execute();
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(await execute()).toBe('running');
    end();
    expect(await first).toMatchObject({ run: { state: 'passed' } });
    expect(await execute()).toMatchObject({ run: { state: 'passed' } });
  });

  it('gives the run back when it cannot be stored, and leaves no copy', async () => {
    vi.spyOn(shop.parts.runs, 'add').mockRejectedValue(new Error('disk full'));
    const result = await finish(prepared(), { agent: 'Claude Code' });
    expect(result).toMatchObject({
      run: { id: '', state: 'passed' },
      storeError: Error('disk full'),
    });
    expect(result).not.toHaveProperty('agentRunId');
    expect(shop.agentFiles()).toBe('');
    // The caller decides what the user sees.
    expect(host.progress.message).not.toHaveBeenCalled();
  });
});

describe('a file that a step sends', () => {
  const HOST_PATH = '/host/secret-folder/a.png';
  const steps = [
    {
      ...request,
      request: `POST ${HOST}/a\nContent-Type: multipart/form-data\n\nt=x\nf=\${p:upload}`,
    },
  ];
  const withFile = (read: UploadFile['read']): PreparedRun => {
    const run = prepared(steps, { p: 'a.png' }, [{ name: 'p', type: 'upload' }]);
    const tooBig = () => new UploadError('too big');
    const upload = { fileName: 'a.png', size: 12, hostPath: HOST_PATH, read, tooBig };
    return { ...run, input: { ...run.input, uploads: new Map([['p', upload]]) } };
  };

  it('is in no stored run and in no message, and the view gets its text only once', async () => {
    const run = withFile(() => Promise.resolve(Buffer.from('file content')));
    const { run: done, agentRunId } = await finish(run, { agent: 'Claude Code' });
    expect(done.state).toBe('passed');
    const stored = await userRun(done.id);
    expect(stored?.steps[0]?.form?.parts[1]).toEqual({ name: 'f', value: '[file a.png, 12 B]' });
    const views = done.steps.map((step) => stepView(step));
    expect(views[0]?.request).toContain('f=[file a.png, 12 B]');
    expect(views[0]).not.toHaveProperty('form');
    const copy = await copyOf(agentRunId);
    for (const text of [stored, copy, views, progress.mock.calls].map((x) => JSON.stringify(x))) {
      expect(text).toContain('a.png');
      expect(text).not.toMatch(/file content|secret-folder/);
    }
  });

  it('tells an agent no reason when it cannot be read', async () => {
    const reason = 'The path must be inside the "workspace" folder of the coding environment.';
    const run = withFile(() => Promise.reject(new UploadError(reason)));
    const { run: done, agentRunId } = await finish(run, { agent: 'Claude Code' });
    expect(done.steps[0]?.error?.message).toBe('"p": ' + reason);
    const copy = await copyOf(agentRunId);
    expect(copy?.steps[0]).toMatchObject({ state: 'failed' });
    expect(shop.agentFiles()).not.toContain('must be inside');
  });
});

describe('the copy for an agent', () => {
  it('hides a login inside of a script everywhere, and the run of the user stays as it is', async () => {
    // Only the script gets this answer. No step of the run has it.
    mocks.send.mockResolvedValueOnce(loginAnswer());
    scriptDoes(async (call) => {
      await call(post(`${HOST}/login`));
      await call({ name: 'log', text: `got ${TOKEN}` });
      await call({ name: 'log', text: `and ${COOKIE}` });
      await call({ name: 'debug', key: `seen ${TOKEN}`, value: { [TOKEN]: [TOKEN] } });
      await call(post(`${HOST}/next/${TOKEN}`));
      await call(post(`https://other.test/${TOKEN}`)).catch(() => null);
      return { mine: TOKEN, [`x${TOKEN}`]: COOKIE };
    });
    const later = { ...request, request: `GET ${HOST}/a?q=${TOKEN}\nX-Mine: ${COOKIE}` };
    const { run, agentRunId } = await finish(prepared([script, later]), {
      agent: 'Claude Code',
    });

    const user = JSON.stringify(await userRun(run.id));
    expect(user).toContain(`"mine":"${TOKEN}"`);
    expect(run.steps[0]?.log).toEqual([`got ${TOKEN}`, `and ${COOKIE}`]);

    const files = shop.agentFiles();
    expect(files).not.toBe('');
    expect(files).not.toContain(TOKEN);
    expect(files).not.toContain(COOKIE);
    const copy = await copyOf(agentRunId);
    expect(copy).toMatchObject({
      agent: 'Claude Code',
      state: 'passed',
      workflow: { id: 'buy', title: 'Buy' },
      steps: [
        {
          id: 'login',
          result: { mine: '(hidden)', 'x(hidden)': '(hidden)' },
          log: ['got (hidden)', 'and (hidden)'],
          debug: [{ name: 'seen (hidden)', value: { '(hidden)': ['(hidden)'] } }],
          requests: [
            { method: 'POST', url: `${HOST}/login`, status: 200 },
            { url: `${HOST}/next/(hidden)` },
            { url: 'https://other.test/(hidden)' },
          ],
        },
        { id: 'load', state: 'passed' },
      ],
    });
    expect(copy?.id).toBe(agentRunId);
    expect(agentRunId).not.toBe(run.id);
  });

  describe.each([
    ['at its start', 'test_YWNjdF8xSmZvQ2x', ['_YWNjdF8xSmZvQ2x']],
    ['at its end', 'YWNjdF8xSmZvQ2x_test', ['YWNjdF8xSmZvQ2x_']],
    ['in the middle', 'ek_test_YWNjdF8xSmZvQ2x', ['ek_', 'YWNjdF8xSmZvQ2x']],
    ['between short parts', 'aB3dEtestfG7hJ', ['aB3dE', 'fG7hJ']],
    ['that is a secret', 'sam.miller|8f3kQ9vXr2LmT7', ['8f3kQ9vXr2LmT7']],
    ['of two fields', 'q7Wk2x-test-sam.miller-9QxZ7pLm', ['q7Wk2x', '9QxZ7pLm']],
  ])('of a token with the value of a field %s', (_name, token, rest) => {
    const use = { ...script, id: 'use', script: 'use', continueOnError: true };
    const fail = { ...script, id: 'fail', script: 'fail' };

    /** "login" is the script that logs in, or a step before it did. */
    async function copyAfter(steps: Workflow['steps'], hasLogin: boolean): Promise<string> {
      mocks.send.mockResolvedValueOnce(jsonResponse({ access_token: token }));
      mocks.script.mockImplementation(async (_file, job, scriptHost) => {
        if ((job as { script: string }).script === 'fail') {
          return { ok: false, reason: 'failed', message: `no user for ${token}` };
        }
        if (hasLogin) {
          await scriptHost.call(post(`${HOST}/login`));
        }
        await scriptHost.call({ name: 'log', text: `got ${token}` });
        await scriptHost.call({ name: 'debug', key: `seen ${token}`, value: [token] });
        await scriptHost.call(post(`${HOST}/next/${token}?q=${encodeURIComponent(token)}`));
        return { ok: true, value: { mine: token, [`x${token}`]: 1 } };
      });
      const fields: Workflow['fields'] = [
        { name: 'STAGE', type: 'env' },
        { name: 'user', type: 'secret' },
      ];
      const values = { STAGE: 'test', user: 'sam.miller' };
      const { run } = await finish(prepared(steps, values, fields), { agent: 'pi' });
      // The run of the user has it everywhere, so the copy is a real test.
      const user = JSON.stringify(await userRun(run.id));
      expect(user.split(rest.at(-1) ?? '').length).toBeGreaterThan(7);
      return shop.agentFiles();
    }

    it.each([
      ['a script', [use, fail], true],
      ['a request step', [request, use, fail], false],
    ])('hides all of it after a login in %s', async (_place, steps, hasLogin) => {
      const copy = await copyAfter(steps, hasLogin);
      expect(copy).toContain('"mine":"(hidden)"');
      expect(copy).toContain('"message":"no user for (hidden)"');
      for (const part of rest) {
        expect(copy).not.toContain(part);
      }
    });
  });

  it('hides a Basic login of a script that starts with the Base64 text of a field', async () => {
    const login = Buffer.from('sam.mille:8f3kQ9vXr2LmT7').toString('base64');
    scriptDoes(async (call) => {
      await call({
        ...post(`${HOST}/login`),
        options: { headers: { Authorization: `Basic ${login}` } },
      } as ScriptCall);
      return { mine: login };
    });
    const run = prepared([script], { user: 'sam.mille' }, [{ name: 'user', type: 'secret' }]);
    const result = await finish(run, { agent: 'pi' });
    const rest = login.slice(12);
    expect(JSON.stringify(result.run.steps)).toContain(rest);
    expect(shop.agentFiles()).not.toContain(rest);
  });

  it('hides the credentials of a request that gets no answer', async () => {
    mocks.send.mockRejectedValue(new Error('no network'));
    scriptDoes(async (call) => {
      await call({
        ...post(`${HOST}/login`),
        options: { headers: { Authorization: `Bearer ${TOKEN}` } },
      } as ScriptCall).catch(() => null);
      return { mine: TOKEN };
    });
    const { agentRunId } = await finish(prepared([script]), { agent: 'pi' });
    expect(await copyOf(agentRunId)).toMatchObject({ steps: [{ result: { mine: '(hidden)' } }] });
  });

  it('never has the path of the host when the script engine does not start', async () => {
    const real = await vi.importActual<typeof import('../src/workflows/engine/client')>(
      '../src/workflows/engine/client',
    );
    mocks.script.mockImplementation((file, job, scriptHost) =>
      real.runScript(file, job as ScriptJob, scriptHost, controller.signal),
    );
    // A field with a word of the message must not change that.
    const run = prepared([script], { WORD: 'engine' }, [{ name: 'WORD', type: 'env' }]);
    const result = await finish(run, { agent: 'pi' });
    expect(result.run.steps[0]?.error?.message).toContain('scriptWorker.mjs');
    expect(await copyOf(result.agentRunId)).toMatchObject({
      steps: [
        {
          state: 'failed',
          error: { message: expect.stringContaining('internal error') as string },
        },
      ],
    });
    expect(shop.agentFiles()).not.toContain('scriptWorker');
  });

  it('keeps the text of an error that comes from the script', async () => {
    mocks.script.mockResolvedValue({
      ok: false,
      reason: 'broken',
      message: 'The script needs too much memory.',
    });
    const { agentRunId } = await finish(prepared([script]), { agent: 'pi' });
    expect(await copyOf(agentRunId)).toMatchObject({
      steps: [{ error: { message: 'The script needs too much memory.' } }],
    });
  });

  it('hides a token in the error of a script', async () => {
    mocks.send.mockResolvedValue(loginAnswer());
    scriptDoes(async (call) => {
      await call(post(`${HOST}/login`));
      throw new Error(`no user for ${TOKEN}`);
    });
    const { run, agentRunId } = await finish(prepared([script]), { agent: 'pi' });
    expect(run).toMatchObject({
      state: 'failed',
      steps: [{ error: { message: `no user for ${TOKEN}` } }],
    });
    expect(await copyOf(agentRunId)).toMatchObject({
      state: 'failed',
      steps: [{ error: { message: 'no user for (hidden)' } }],
    });
  });

  it('never stores, shows or logs what it collects', async () => {
    const print = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    mocks.send.mockResolvedValue(loginAnswer());
    scriptDoes(async (call) => {
      await call(post(`${HOST}/login`));
      return null;
    });
    const { run } = await finish(prepared([script], { password: PASSWORD }), { agent: 'pi' });
    expect(mocks.credentialsOf.mock.results.at(-1)?.value).toEqual(
      expect.arrayContaining([TOKEN, COOKIE]),
    );
    const all = JSON.stringify([
      await userRun(run.id),
      [...shop.state.data],
      progress.mock.calls,
      host.progress.message.mock.calls,
      print.map((spy) => spy.mock.calls),
    ]);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(COOKIE);
  });

  it('hides everything when a script makes too many signatures', async () => {
    scriptDoes(async (call) => {
      const sign = { name: 'hmac', algorithm: 'sha256', encoding: 'hex' } as const;
      for (let index = 0; index < 600; index++) {
        await call({ ...sign, key: { secret: 'password' }, text: String(index) });
      }
      return 'normal text';
    });
    const { run, agentRunId } = await finish(prepared([script], { password: PASSWORD }), {
      agent: 'pi',
    });
    expect((await userRun(run.id))?.steps[0]?.result).toBe('normal text');
    expect((await copyOf(agentRunId))?.steps[0]?.result).toBe('(hidden)');
  });

  it('is there for a cancelled run too', async () => {
    mocks.send.mockImplementation((_request, { signal }) => {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });
    const work = finish(prepared(), { agent: 'pi' });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalled();
    });
    controller.abort();
    const { run, agentRunId } = await work;
    expect(run.state).toBe('cancelled');
    expect(await copyOf(agentRunId)).toMatchObject({ state: 'cancelled' });
  });

  it('is not made when a credential cannot be read, and the script does not see that', async () => {
    mocks.send.mockResolvedValue(loginAnswer());
    mocks.credentialsOf.mockImplementationOnce(() => {
      throw new Error(`broken ${TOKEN}`);
    });
    scriptDoes(async (call) => {
      await call(post(`${HOST}/login`));
      await call(post(`${HOST}/login`));
      return 'done';
    });
    const result = await finish(prepared([script]), { agent: 'pi' });
    expect(result).toMatchObject({
      run: { agent: 'pi', state: 'passed', steps: [{ result: 'done' }] },
    });
    expect(result).not.toHaveProperty('agentRunId');
    expect(shop.agentFiles()).toBe('');
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('is missing when it cannot be stored, and the run of the user is there', async () => {
    vi.spyOn(shop.parts.agentRuns, 'add').mockRejectedValue(new Error('disk full'));
    const result = await finish(prepared(), { agent: 'pi' });
    expect(result).not.toHaveProperty('agentRunId');
    expect(await userRun(result.run.id)).toMatchObject({ agent: 'pi' });
  });
});
