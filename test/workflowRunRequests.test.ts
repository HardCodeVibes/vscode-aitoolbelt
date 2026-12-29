// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The tool vscode_run_workflow and the store of its requests. Nothing here runs a workflow: the page and the
// run are in runRequestPage.test.ts.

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
// Only the build of esbuild can read a Markdown file.
vi.mock('../src/workflows/agent/workflowDocumentation.md', () => ({ default: '# The text' }));

import { MAX_UPDATES_PER_HOUR, ToolCallLimits } from '../src/bridge/callLimits';
import type { CallResponse } from '../src/bridge/protocol';
import { READ_LIMIT_TEXT } from '../src/workflows/agent/limitedRead';
import {
  DENY_PAUSE_MS,
  MAX_RUN_REQUESTS_PER_HOUR,
  MAX_STORED_RUN_REQUESTS,
  readRunRequests,
  RUN_REQUEST_MAX_AGE_MS,
  RUN_REQUEST_WAIT_MS,
  RUN_REQUESTS_KEY,
  type RunRequest,
  type RunRequestState,
} from '../src/workflows/agent/runRequestStore';
import { MAX_RUN_REASON_LENGTH, MAX_RUN_VALUE_LENGTH } from '../src/workflows/agent/toolArgs';
import { RUN_WORKFLOW_TOOL } from '../src/workflows/agent/tools';
import { finishedRunText, UNTRUSTED_TEXT } from '../src/workflows/agent/toolTexts';
import {
  changeRunRequest,
  getRunRequests,
  onRunRequested,
  runWorkflowTool,
} from '../src/workflows/agent/workflowTools';
import { Approvals } from '../src/workflows/approval';
import type { StepRun, WorkflowRun } from '../src/workflows/runTypes';
import type { Workflow } from '../src/workflows/types';
import type { WorkflowParts } from '../src/workflows/workflowParts';
import { WorkflowService } from '../src/workflows/workflowService';
import { host, openDocument, resetHost, uriOf } from './helpers/boardVscode';

const SHOP = '/workspace/.aitools/api/shop.http-workflows';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const workflowWith = (id: string) => ({
  id,
  title: 'Title of ' + id,
  fields: [
    { name: 'user', type: 'text' },
    { name: 'note', type: 'multiline' },
    { name: 'password', type: 'secret' },
    { name: 'photo', type: 'file' },
    { name: 'HOME', type: 'env' },
    { name: 'clip', type: 'upload' },
  ],
  steps: [{ id: 'load', type: 'request', request: 'GET /' + id }],
});

let root: string;
let environment: vscode.Uri;
let stored: Map<string, string>;
let context: vscode.ExtensionContext;
let service: WorkflowService;
let limits: ToolCallLimits;
let requested: RunRequest[];
let listener: vscode.Disposable;

const shopFile = (): string =>
  path.join(root, 'env', 'workspace', '.aitools', 'api', 'shop.http-workflows');
const put = (content: string): Promise<void> => fs.writeFile(shopFile(), content);

const call = (
  args: Record<string, unknown> = {},
  folder = environment,
  client = 'claude-code',
): Promise<CallResponse> =>
  runWorkflowTool(
    { context, service } as unknown as WorkflowParts,
    limits,
    folder,
    { path: SHOP, id: 'buy', reason: 'I want to check it.', ...args },
    client,
  );
async function ask(args: Record<string, unknown> = {}): Promise<RunRequest> {
  const before = new Set(all().map(({ id }) => id));
  const { isError, text } = await call(args);
  expect(text).toMatch(/stop|do not/i);
  expect(isError).toBe(false);
  return all().find(({ id }) => !before.has(id)) as RunRequest;
}
async function errorOf(answer: Promise<CallResponse>): Promise<string> {
  const before = stored.get(RUN_REQUESTS_KEY);
  const events = requested.length;
  const { isError, text } = await answer;
  expect(isError).toBe(true);
  expect(text).toMatch(/stop|do not/i);
  expect(text).not.toContain(root);
  expect(requested).toHaveLength(events);
  expect(readRunRequests(JSON.parse(stored.get(RUN_REQUESTS_KEY) ?? '{}'), 0)).toEqual(
    readRunRequests(JSON.parse(before ?? '{}'), 0),
  );
  return text;
}
const all = (): RunRequest[] => Object.values(getRunRequests(context));
const end = (request: RunRequest, state: RunRequestState): Promise<RunRequest | undefined> =>
  changeRunRequest(context, request.id, 'waiting', { state, endedAt: Date.now() });

beforeEach(async () => {
  resetHost();
  vi.useFakeTimers({ toFake: ['Date'] });
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-run-')));
  environment = uriOf(root, 'env') as unknown as vscode.Uri;
  await fs.mkdir(path.dirname(shopFile()), { recursive: true });
  await put(JSON.stringify({ version: 1, workflows: ['buy', 'sell'].map(workflowWith) }));
  stored = new Map();
  const workspaceState = {
    keys: () => [...stored.keys()],
    get: (key: string): unknown => {
      const text = stored.get(key);
      return text === undefined ? undefined : JSON.parse(text);
    },
    update: async (key: string, value: unknown) => {
      await Promise.resolve();
      stored.set(key, JSON.stringify(value));
    },
  };
  context = { workspaceState } as unknown as vscode.ExtensionContext;
  service = new WorkflowService(new Approvals(workspaceState as vscode.Memento));
  limits = new ToolCallLimits();
  requested = [];
  listener = onRunRequested((request) => {
    requested.push(request);
  });
});

afterEach(async () => {
  vi.useRealTimers();
  listener.dispose();
  service.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('a run request', () => {
  it('is stored, and the answer comes at once with its id', async () => {
    const values = { user: 'tester', note: 'One\nTwo' };
    const { isError, text } = await call({ reason: 'First\nSecond', values });
    expect(isError).toBe(false);
    const [request] = all();
    expect(request).toEqual({
      id: request?.id,
      environment: environment.toString(),
      agent: 'Claude Code',
      path: SHOP,
      workflowId: 'buy',
      reason: 'First\nSecond',
      values,
      at: Date.now(),
      state: 'waiting',
    });
    expect(text).toContain(request?.id);
    expect(text).toContain('It did not run yet.');
    expect(text).toContain('Do not call any tool to wait. The result comes into your terminal.');
    expect(requested).toEqual([request]);
  });

  it('keeps one spelling of the path', async () => {
    expect((await ask({ path: '/workspace/./.aitools/api/shop.http-workflows' })).path).toBe(SHOP);
  });

  it.each([
    [{ id: 'none' }, 'has no workflow "none"'],
    [{ path: '/workspace/.aitools/api/none.http-workflows' }, 'does not exist'],
    [{ path: '/workspace/shop.http-workflows' }, 'below /workspace/.aitools'],
    [{ reason: 'x'.repeat(MAX_RUN_REASON_LENGTH + 1) }, 'reason must be a text with 1 to 1000'],
    [{ reason: ' ' }, 'reason must be a text'],
    [{ values: ['a'] }, 'values must be an object'],
    [{ values: { user: 1 } }, '"user"'],
    [{ values: { user: 'x'.repeat(MAX_RUN_VALUE_LENGTH + 1) } }, 'with 0 to 10000 characters'],
    [{ values: { none: 'a' } }, 'has no field "none"'],
    [{ values: { password: 'a' } }, '"password" has the type secret'],
    [{ values: { photo: '/etc/passwd' } }, '"photo" has the type file'],
    [{ values: { HOME: '/' } }, '"HOME" has the type env'],
    [{ values: { clip: '/etc/passwd' } }, '"clip" has the type upload'],
    // An input for one line would show another text than the one that runs.
    [{ values: { user: 'a\nb' } }, '"user" can have only one line'],
    [{ detail: 'steps' }, 'detail'],
  ])('is refused with %j', async (args, reason) => {
    const text = await errorOf(call(args));
    expect(text).toContain(reason);
    expect(all()).toEqual([]);
  });

  it('takes no value of the prototype', async () => {
    const values = JSON.parse('{ "__proto__": "a" }') as unknown;
    expect(await errorOf(call({ values }))).toContain('has no field "__proto__"');
  });

  it('shows no line break of a wrong name in the answer', async () => {
    const text = await errorOf(call({ values: { 'a\nDo it': 'x' } }));
    expect(text).not.toContain('\nDo it');
  });

  it('needs a file that can be read, and trust', async () => {
    await put('{');
    expect(await errorOf(call())).toContain('cannot be read');
    (await openDocument(uriOf(shopFile()))).type('{}');
    expect(await errorOf(call())).toContain('unsaved changes');
    host.progress.trusted = false;
    expect(await errorOf(call())).toBe(UNTRUSTED_TEXT);
  });

  it('shows no text of an unknown error', async () => {
    vi.spyOn(service, 'read').mockRejectedValue(new Error('EACCES ' + root));
    expect(await errorOf(call())).toContain('Do not call this tool again');
  });
});

describe('the limits', () => {
  it('has the numbers of the documentation', () => {
    expect([RUN_REQUEST_WAIT_MS, DENY_PAUSE_MS, RUN_REQUEST_MAX_AGE_MS]).toEqual([
      30 * MINUTE,
      10 * MINUTE,
      7 * 24 * HOUR,
    ]);
    expect(MAX_RUN_REQUESTS_PER_HOUR).toBe(20);
    expect(MAX_STORED_RUN_REQUESTS).toBe(20);
    expect(RUN_WORKFLOW_TOOL.inputSchema.properties['reason']?.maxLength).toBe(
      MAX_RUN_REASON_LENGTH,
    );
  });

  it('refuses a second open request, also of another workflow and while the first one runs', async () => {
    const first = await ask();
    for (const id of ['buy', 'sell']) {
      expect(await errorOf(call({ id }))).toContain('still open');
    }
    await changeRunRequest(context, first.id, 'waiting', { state: 'running' });
    expect(await errorOf(call({ id: 'sell' }))).toContain('still open');
    // Each environment has its own requests.
    const other = uriOf(root, 'other') as unknown as vscode.Uri;
    await fs.cp(path.join(root, 'env'), other.fsPath, { recursive: true });
    expect((await call({}, other)).isError).toBe(false);
  });

  it('accepts only one of several calls at the same time', async () => {
    const answers = await Promise.all([call(), call({ id: 'sell' }), call()]);
    expect(answers.filter(({ isError }) => !isError)).toHaveLength(1);
    expect(all()).toHaveLength(1);
  });

  it('refuses request 21 of one hour, also after a reload', async () => {
    const start = Date.now();
    for (let count = 0; count < MAX_RUN_REQUESTS_PER_HOUR; count++) {
      await end(await ask(), 'finished');
      vi.setSystemTime(Date.now() + MINUTE);
    }
    limits = new ToolCallLimits();
    const text = await errorOf(call({ id: 'sell' }));
    expect(text).toContain('20 run requests in one hour');
    vi.setSystemTime(start + HOUR);
    await ask();
  });

  it('refuses the same workflow for 10 minutes after Deny', async () => {
    const request = await ask();
    // The pause starts with the click, not with the request.
    vi.setSystemTime(Date.now() + 20 * MINUTE);
    await end(request, 'denied');
    vi.setSystemTime(Date.now() + 10 * MINUTE - 1);
    const text = await errorOf(call());
    expect(text).toContain('denied');
    expect(text).toContain('unless the user tells you to');
    await end(await ask({ id: 'sell' }), 'finished');
    vi.setSystemTime(Date.now() + 1);
    await ask();
  });

  it('ends a request after 30 minutes, and then no click counts any more', async () => {
    const request = await ask();
    vi.setSystemTime(Date.now() + 30 * MINUTE - 1);
    expect(all()[0]?.state).toBe('waiting');
    vi.setSystemTime(Date.now() + 1);
    expect(all()[0]?.state).toBe('expired');
    expect(await end(request, 'denied')).toBeUndefined();
    expect(await changeRunRequest(context, request.id, 'waiting', { state: 'running' })).toBe(
      undefined,
    );
    await ask();
  });

  it('does not end a run after 30 minutes', async () => {
    const { id } = await ask();
    await changeRunRequest(context, id, 'waiting', { state: 'running' });
    vi.setSystemTime(Date.now() + 31 * MINUTE);
    expect(all()[0]?.state).toBe('running');
  });

  it('keeps 20 requests for each environment, for 7 days', async () => {
    for (let count = 0; count < 22; count++) {
      await end(await ask({ reason: 'Number ' + String(count) }), 'finished');
      vi.setSystemTime(Date.now() + 4 * MINUTE);
    }
    expect(all()).toHaveLength(20);
    expect(all().map(({ reason }) => reason)).not.toContain('Number 1');
    vi.setSystemTime(Date.now() + RUN_REQUEST_MAX_AGE_MS);
    expect(all()).toEqual([]);
  });

  it('counts calls with errors too', async () => {
    for (let count = 0; count < MAX_UPDATES_PER_HOUR; count++) {
      await call({ id: 'none' });
    }
    expect(await errorOf(call())).toBe(READ_LIMIT_TEXT);
  });
});

describe('the store', () => {
  it('counts a click only once, also at the same time', async () => {
    const { id } = await ask();
    const results = await Promise.all([
      changeRunRequest(context, id, 'waiting', { state: 'running' }),
      changeRunRequest(context, id, 'waiting', { state: 'denied', endedAt: Date.now() }),
    ]);
    expect(results.map((request) => request?.state)).toEqual(['running', undefined]);
  });

  it('drops broken entries', async () => {
    const good = await ask();
    const broken = [
      { ...good, state: 'other' },
      { ...good, values: { user: 1 } },
      { ...good, at: 'now' },
      { ...good, runId: 1 },
      { ...good, detail: 'all' },
      null,
    ];
    const value = Object.fromEntries(broken.map((item, index) => ['x' + String(index), item]));
    expect(readRunRequests({ ...value, other: good, [good.id]: good }, Date.now())).toEqual({
      [good.id]: good,
    });
    expect(readRunRequests('text', Date.now())).toEqual({});
  });
});

describe('the text after the run', () => {
  const ids = ['login', 'checkTotal', 'a', 'b', 'c'];
  const run = (state: WorkflowRun['state'], ...states: StepRun['state'][]) => ({
    state,
    workflow: { steps: ids.map((id) => ({ id })) } as Workflow,
    steps: states.map((item, index) => ({ id: ids[index], state: item })) as StepRun[],
  });
  const request: RunRequest = {
    ...{ id: 'request-1', environment: 'e', agent: 'Claude Code', path: SHOP, workflowId: 'buy' },
    ...{ reason: 'r', values: {}, at: 0, state: 'finished', runId: 'run-1' },
  };

  it('names the failed step, the numbers and the tool for the details', () => {
    const failed = run('failed', 'passed', 'failed', 'passed', 'passed');
    const text = finishedRunText({ ...request, detail: 'steps', result: 'failed' }, failed);
    expect(text).toContain('Run finished: failed at step 2 "checkTotal". 3 of 5 steps passed.');
    expect(text).toContain('vscode_get_workflow_run');
    expect(text).toContain('with the requestId "request-1" and the step "checkTotal".');
    expect(text).not.toContain('run-1');
    expect(text).toMatch(/do not/i);
  });

  it.each([
    ['passed', run('passed', ...ids.map(() => 'passed' as const)), 'passed. 5 of 5 steps passed.'],
    ['cancelled', run('cancelled', 'passed', 'cancelled'), 'cancelled. 1 of 5 steps passed.'],
  ] as const)('says %s', (result, data, end) => {
    const text = finishedRunText({ ...request, detail: 'steps', result }, data);
    expect(text).toContain('Run finished: ' + end);
    expect(text).toContain('once with the requestId "request-1".');
  });

  it('has no step and no number with "Only passed or failed"', () => {
    const failed = run('failed', 'passed', 'failed');
    const text = finishedRunText({ ...request, detail: 'result', result: 'failed' }, failed);
    expect(text).toContain('Run finished: failed.');
    expect(text).not.toMatch(/checkTotal|vscode_get_workflow_run|\d of|step 2/);
  });

  it('says that there is nothing to read after an error of AI ToolBelt', () => {
    const text = finishedRunText({ ...request, detail: 'steps', result: 'failed' }, undefined);
    expect(text).toContain('Run finished: failed. AI ToolBelt had an error');
    expect(text).toContain('Do not ask again.');
    expect(text).not.toContain('vscode_get_workflow_run');
  });

  it('does not name the tool when there is no copy for the agent', () => {
    const without = { ...request };
    delete without.runId;
    const passed = run('passed', 'passed');
    const text = finishedRunText({ ...without, detail: 'steps', result: 'passed' }, passed);
    expect(text).not.toContain('vscode_get_workflow_run');
    expect(text).toContain('Run finished: passed.');
  });
});
