// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The tool vscode_get_workflow_run: its arguments, its answer in each state of a request, and the texts of the
// steps. The stores are real. That no secret gets out is in workflowToolSecrets.test.ts.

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

import { MAX_SAME_ANSWERS, ToolCallLimits } from '../src/bridge/callLimits';
import type { CallResponse } from '../src/bridge/protocol';
import { fileKey } from '../src/utils/folders';
import { limitedRead, repeatedAnswerText } from '../src/workflows/agent/limitedRead';
import { maskedRun } from '../src/workflows/agent/maskedRun';
import { RUN_REQUESTS_KEY, type RunRequest } from '../src/workflows/agent/runRequestStore';
import { PART_LENGTH, runLines, stepPart } from '../src/workflows/agent/runText';
import { parseGetRunArgs } from '../src/workflows/agent/toolArgs';
import { GET_WORKFLOW_RUN_TOOL } from '../src/workflows/agent/tools';
import { finishedRunText, UNTRUSTED_TEXT } from '../src/workflows/agent/toolTexts';
import { workflowRunTool } from '../src/workflows/agent/workflowTools';
import type { StepRun, WorkflowRun } from '../src/workflows/runData';
import { RunStore } from '../src/workflows/runStore';
import type { WorkflowParts } from '../src/workflows/workflowParts';
import { host, resetHost, uriOf } from './helpers/boardVscode';
import { jsonResponse } from './helpers/workflowWindow';

const SHOP = '/workspace/.aitools/api/shop.http-workflows';
const empty = { at: 1, durationMs: 0, debug: [], log: [] };
const LOGIN: StepRun = {
  ...{ ...empty, id: 'login', state: 'passed', durationMs: 143 },
  request: 'POST https://api.shop.test/login\nContent-Type: application/json\n\n{"user":"sam"}',
  response: jsonResponse({ user: { id: 7 } }),
};
const CHECK: StepRun = {
  ...{ ...empty, id: 'checkTotal', state: 'failed', durationMs: 12 },
  requests: [
    { method: 'GET', url: 'https://api.shop.test/cart', status: 200, durationMs: 9 },
    { method: 'GET', url: 'https://other.test/', durationMs: 1, error: 'not allowed' },
  ],
  debug: [{ name: 'total', value: { sum: 4.5 } }],
  log: ['first', 'second'],
  error: { message: 'total is wrong', line: 3 },
};
const PAY: StepRun = { ...empty, id: 'pay', state: 'skipped' };

const script = { type: 'script', language: 'typescript', script: '' } as const;
const RUN: WorkflowRun = {
  ...{ id: 'run', at: 1, durationMs: 160, state: 'failed', agent: 'Claude Code' },
  workflow: {
    id: 'buy',
    title: 'Buy',
    steps: [
      { id: 'login', type: 'request', request: 'POST /login' },
      { id: 'checkTotal', ...script },
      { id: 'pay', type: 'request', request: 'POST /pay' },
    ],
  },
  steps: [LOGIN, CHECK, PAY],
};
const withStep = (step: Partial<StepRun>): WorkflowRun => ({
  ...RUN,
  steps: [{ ...LOGIN, ...step }, CHECK, PAY],
});
function partOf(run: WorkflowRun, step: string, part = 1): string {
  const text = stepPart(run, step, part);
  return text.ok ? text.value : 'ERROR ' + text.error;
}
/** The whole text of a step, from all of its parts. */
function allParts(run: WorkflowRun, step: string): { text: string; count: number } {
  const count = Number(/Part 1 of (\d+)\.$/.exec(partOf(run, step))?.[1]);
  const parts = Array.from({ length: count }, (_, index) =>
    partOf(run, step, index + 1).replace(/\n[^\n]+\nPart \d+ of \d+\.$/, ''),
  );
  return { text: parts.join(''), count };
}

describe('the lines of a run', () => {
  it('have place, id, type, state, status, time and error', () => {
    expect(runLines(RUN).split('\n')).toEqual([
      '1 login request passed 200 143ms',
      '2 checkTotal script failed 12ms line 3: total is wrong',
      '3 pay request skipped',
    ]);
  });

  it('show an error without a line', () => {
    const error = { message: 'The status is 500. Expected: 200 to 399.' };
    const response = jsonResponse({}, { status: 500 });
    expect(runLines(withStep({ state: 'failed', response, error })).split('\n')[0]).toBe(
      '1 login request failed 500 143ms error: The status is 500. Expected: 200 to 399.',
    );
  });

  it('stay one line each, also with a long text of a server', () => {
    const message = 'no\r\n2 pay request passed\u{2028}\u{202e}x\u{200b}y ' + 'z'.repeat(4000);
    const lines = runLines(withStep({ state: 'failed', error: { message } })).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('error: no 2 pay request passed xy zzz');
    expect(lines[0]).toMatch(/z\.\.\.$/);
    expect(lines[0]?.length).toBeLessThan(700);
  });
});

describe('one step', () => {
  it('has request and answer', () => {
    expect(partOf(RUN, 'login').split('\n')).toEqual([
      '1 login request passed 200 143ms',
      'Request:',
      'POST https://api.shop.test/login',
      'Content-Type: application/json',
      '',
      '{"user":"sam"}',
      'Response:',
      'HTTP/1.1 200 OK',
      'Content-Type: application/json',
      '',
      '{"user":{"id":7}}',
      'This is all. Do not call this tool again for this step.',
      'Part 1 of 1.',
    ]);
  });

  it('has error, result, requests, debug data and log of a script', () => {
    const steps = [LOGIN, { ...CHECK, result: { ok: false } }, PAY];
    expect(partOf({ ...RUN, steps }, 'checkTotal').split('\n')).toEqual([
      '2 checkTotal script failed 12ms',
      'Error in line 3: total is wrong',
      'Result: {"ok":false}',
      'Requests:',
      'GET https://api.shop.test/cart 200 9ms',
      'GET https://other.test/ 1ms error: not allowed',
      'Debug data:',
      'total: {"sum":4.5}',
      'Log:',
      'first',
      'second',
      'This is all. Do not call this tool again for this step.',
      'Part 1 of 1.',
    ]);
  });

  it('shows the reason of a failed request before its long answer', () => {
    const answer = { code: 'OUT_OF_STOCK', message: 'Only 2 left.', trace: 'x'.repeat(9000) };
    const response = jsonResponse(answer, { status: 409, statusText: 'Conflict' });
    const error = { message: 'The status is 409. Expected: 201.' };
    const text = partOf(withStep({ state: 'failed', response, error }), 'login');
    expect(text).toContain('Error: The status is 409. Expected: 201.\nResponse:');
    expect(text).toContain('HTTP/1.1 409 Conflict');
    expect(text).toContain('"message":"Only 2 left."');
    expect(text).toMatch(/\nPart 1 of 3\.$/);
  });

  it('shows the answer before a long request when the step failed', () => {
    const items = Array.from({ length: 200 }, (_, index) => ({
      sku: 'item-' + String(index),
      n: 1,
    }));
    const failed = withStep({
      state: 'failed',
      request: 'POST https://api.shop.test/orders\n\n' + JSON.stringify({ items }),
      response: jsonResponse({ error: 'item-17 is unknown' }, { status: 422 }),
      error: { message: 'The status is 422. Expected: 200 to 399.' },
    });
    expect(partOf(failed, 'login')).toContain('item-17 is unknown');
    expect(allParts(failed, 'login').text).toContain('"item-199"');
  });

  it('says in each part when to stop', () => {
    const long = withStep({ log: ['x'.repeat(2 * PART_LENGTH)] });
    const { count } = allParts(long, 'login');
    expect(count).toBe(3);
    for (let part = 1; part < count; part++) {
      expect(partOf(long, 'login', part)).toMatch(
        /\nRead the next part only if what you need is not here\. Else stop\.\nPart \d of 3\.$/,
      );
    }
    expect(partOf(long, 'login', count)).toMatch(
      /\nThis is all\. Do not call this tool again for this step\.\nPart 3 of 3\.$/,
    );
  });

  it('has no part of a token, wherever a part ends', () => {
    const token = 'Acc7Tq9ZmLw2Xr';
    for (let length = PART_LENGTH - 350; length < PART_LENGTH; length++) {
      const response = jsonResponse({ pad: 'x'.repeat(length), note: token, access_token: token });
      const run = withStep({ response });
      const { text, count } = allParts({ ...run, ...maskedRun(run, []) }, 'login');
      expect(count).toBeLessThan(3);
      expect(text).toContain('"note":"(hidden)"');
      expect(text).not.toMatch(/Acc7|q9Zm|w2Xr/);
    }
  });

  it('names the last address after redirects', () => {
    const response = jsonResponse({}, { redirects: 2, url: 'https://api.shop.test/new' });
    expect(partOf(withStep({ response }), 'login')).toContain(
      'Response after redirects, from https://api.shop.test/new:\nHTTP/1.1',
    );
  });

  it('that was skipped has only its line', () => {
    expect(partOf(RUN, 'pay')).toBe(
      '3 pay request skipped\nThis is all. Do not call this tool again for this step.\nPart 1 of 1.',
    );
  });

  it('shows characters that nobody can see, and keeps the lines', () => {
    const body = new TextEncoder().encode('a\r\nb\u{202e}c \u{e0041}');
    const text = partOf(withStep({ response: jsonResponse({}, { body }) }), 'login');
    expect(text).toContain('\na\nb[U+202E]c [U+E0041]\nThis is all.');
  });

  it('comes in parts that lose nothing', () => {
    // The emojis have two units each, so some of them are at the end of a part.
    const log = Array.from({ length: 900 }, (_, index) => String(index) + ' \u{1f600}\u{1f600}');
    const { text, count } = allParts(withStep({ log }), 'login');
    expect(count).toBeGreaterThan(2);
    expect(text).toContain(log.join('\n'));
    for (let part = 1; part <= count; part++) {
      const [content = ''] = partOf(withStep({ log }), 'login', part).split(
        /\n[^\n]+\nPart \d+ of/,
      );
      expect(content.length).toBeLessThanOrEqual(PART_LENGTH);
      expect(content.isWellFormed()).toBe(true);
    }
  });

  it('refuses a part and a step that are not there', () => {
    expect(partOf(RUN, 'login', 2)).toBe(
      'ERROR The step "login" has only 1 part. Stop reading it.',
    );
    expect(partOf(RUN, 'other\u{202e}')).toBe(
      'ERROR The run has no step "other". Its steps: login, checkTotal, pay. Correct it once, then stop.',
    );
  });
});

describe('the tool', () => {
  let root: string;
  let environment: vscode.Uri;
  let agentRuns: RunStore;
  let request: RunRequest;
  let runId: string;
  let requests: Record<string, RunRequest>;

  const shopUri = () =>
    uriOf(root, 'env', 'workspace', '.aitools', 'api', 'shop.http-workflows') as never;
  const change = (more: Partial<RunRequest>): void => {
    request = { ...request, ...more };
    requests = { [request.id]: request };
  };
  const call = (more: object = {}, folder = environment): Promise<CallResponse> => {
    const context = {
      workspaceState: { get: (key: string) => (key === RUN_REQUESTS_KEY ? requests : undefined) },
    };
    const args = parseGetRunArgs({ requestId: 'request-1', ...more });
    if (!args.ok) {
      throw new Error(args.error);
    }
    // Without "runs": a tool that reads the runs of the user fails.
    const parts = { context, agentRuns } as unknown as WorkflowParts;
    return workflowRunTool(parts, folder, args.value);
  };

  beforeEach(async () => {
    resetHost();
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-get-run-')));
    environment = uriOf(root, 'env') as unknown as vscode.Uri;
    agentRuns = new RunStore(uriOf(root, 'agent-runs') as never);
    runId = await agentRuns.add(await fileKey(shopUri()), RUN);
    request = {
      ...{ id: 'request-1', environment: environment.toString(), agent: 'Claude Code' },
      ...{ path: SHOP, workflowId: 'buy', reason: 'r', values: {}, at: Date.now() },
      ...{ state: 'finished', detail: 'steps', result: 'failed', runId },
    };
    change({});
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('shows all steps, names the failed one, and says when to stop', async () => {
    const { isError, text } = await call();
    expect(isError).toBe(false);
    expect(text.split('\n')).toEqual([
      'Run finished: failed.',
      ...runLines(RUN).split('\n'),
      'To read why it failed, call this tool once with step "checkTotal". Do not repeat the run to see if it works now.',
    ]);
  });

  it('does not name a step when nothing failed', async () => {
    const steps = [LOGIN, { ...PAY, state: 'cancelled' as const }];
    runId = await agentRuns.add(await fileKey(shopUri()), { ...RUN, state: 'cancelled', steps });
    change({ result: 'cancelled', runId });
    const { text } = await call();
    expect(text).toMatch(/^Run finished: cancelled\.\n1 login request passed 200 143ms\n/);
    expect(text).toMatch(/Else stop\.$/);
  });

  it('shows one step', async () => {
    expect(await call({ step: 'checkTotal' })).toEqual({
      isError: false,
      text: partOf(RUN, 'checkTotal'),
    });
    expect(await call({ step: 'checkTotal', part: 2 })).toMatchObject({ isError: true });
  });

  it('takes the arguments that the text after the run names', async () => {
    const text = finishedRunText(request, RUN);
    const [, id = '', step = ''] =
      /call vscode_get_workflow_run once with the requestId "(.+?)" and the step "(.+?)"\./.exec(
        text,
      ) ?? [];
    expect(await call({ requestId: id, step })).toEqual({
      isError: false,
      text: partOf(RUN, 'checkTotal'),
    });
  });

  it.each([{}, { step: 'checkTotal' }, { step: 'none' }])(
    'has only the state with "Only passed or failed", also for %j',
    async (args) => {
      change({ detail: 'result' });
      const { isError, text } = await call(args);
      expect(isError).toBe(false);
      expect(text).toBe(
        'Run finished: failed.\nThe user shares only this result. Do not repeat the run to see more. Do not call this tool again.',
      );
    },
  );

  it.each(['waiting', 'running'] as const)('says to stop while it is %s', async (state) => {
    change({ state });
    for (const args of [{}, { step: 'login' }]) {
      const { isError, text } = await call(args);
      expect(isError).toBe(false);
      expect(text).toContain('Do not call this tool again');
      expect(text).toContain('comes into your terminal');
      expect(text).not.toContain('143ms');
    }
  });

  it.each([
    ['denied', 'denied'],
    ['expired', '30 minutes'],
    ['interrupted', 'window was closed'],
  ] as const)('explains the state %s', async (state, reason) => {
    change({ state });
    const { isError, text } = await call({ step: 'login' });
    expect(isError).toBe(false);
    expect(text).toContain(reason);
    expect(text).toMatch(/do not/i);
    expect(text).not.toContain('143ms');
  });

  it('gives the same answer for an unknown id and a request of another environment', async () => {
    const other = await call({}, uriOf(root, 'other') as unknown as vscode.Uri);
    expect(other.isError).toBe(true);
    expect(other.text).toMatch(/stop/i);
    requests = {};
    expect(await call()).toEqual(other);
    expect((await call({ requestId: '__proto__' })).text).toContain('There is no run request');
  });

  it('says that the run was deleted', async () => {
    await agentRuns.delete(await fileKey(shopUri()), runId);
    const { isError, text } = await call();
    expect(isError).toBe(false);
    expect(text).toContain('Run finished: failed.');
    expect(text).toContain('deleted');
    expect(text).toContain('Do not call this tool again');
    expect(await call({ step: 'login' })).toEqual({ isError, text });
  });

  it('says that there are no details when they could not be stored', async () => {
    delete request.runId;
    change({});
    expect((await call()).text).toContain('could not be stored');
  });

  it('reads nothing without trust, and shows no unknown error', async () => {
    vi.spyOn(agentRuns, 'read').mockRejectedValue(new Error('EACCES ' + root));
    const { isError, text } = await call();
    expect(isError).toBe(true);
    expect(text).toContain('Do not call this tool again');
    expect(text).not.toContain(root);
    host.progress.trusted = false;
    expect(await call()).toEqual({ isError: true, text: UNTRUSTED_TEXT });
  });

  it('refuses the fourth same call, until the state changes', async () => {
    const limits = new ToolCallLimits();
    const read = () =>
      limitedRead(
        limits,
        'env',
        GET_WORKFLOW_RUN_TOOL.name,
        parseGetRunArgs({ requestId: 'request-1' }),
        () => call(),
      );
    change({ state: 'waiting' });
    for (let count = 0; count < MAX_SAME_ANSWERS; count++) {
      expect((await read()).isError).toBe(false);
    }
    expect(await read()).toEqual({ isError: true, text: repeatedAnswerText(MAX_SAME_ANSWERS) });
    change({ state: 'finished' });
    expect((await read()).text).toContain('Run finished: failed.');
  });
});

describe('the arguments', () => {
  it('are read, and the first part is the default', () => {
    expect(parseGetRunArgs({ requestId: 'a' })).toEqual({
      ok: true,
      value: { requestId: 'a', part: 1 },
    });
    const all = { requestId: 'a', step: 'login', part: 2 };
    expect(parseGetRunArgs(all)).toEqual({ ok: true, value: all });
  });

  it.each([
    [{}, 'requestId'],
    [{ requestId: 'a\nb' }, 'requestId'],
    [{ requestId: 'a', part: 2 }, 'part needs step'],
    [{ requestId: 'a', step: 'login', part: 0 }, 'part'],
    [{ requestId: 'a', step: 1 }, 'step'],
    [{ requestId: 'a', id: 'x' }, 'unknown field: id'],
  ])('%j is refused', (args, reason) => {
    const parsed = parseGetRunArgs(args);
    expect(parsed.ok ? '' : parsed.error).toContain(reason);
  });

  it('are in the definition, with an example that the tool can take', () => {
    const { description, inputSchema } = GET_WORKFLOW_RUN_TOOL;
    const examples = [...description.matchAll(/^Example: (.+)$/gm)].map(
      ([, text = '']) => JSON.parse(text) as unknown,
    );
    expect(examples).toHaveLength(2);
    expect(examples.map((args) => parseGetRunArgs(args).ok)).toEqual([true, true]);
    expect(description).toContain(runLines(RUN).split('\n')[1]);
    expect(description).toContain(String(PART_LENGTH) + ' characters');
    expect(description).toMatch(/do not call/i);
    expect(inputSchema.required).toEqual(['requestId']);
    expect(Object.keys(inputSchema.properties)).toEqual(['requestId', 'step', 'part']);
    for (const name of ['step', 'part']) {
      expect(inputSchema.properties[name]?.description).toMatch(/^Optional\..+Default: /);
    }
  });
});
