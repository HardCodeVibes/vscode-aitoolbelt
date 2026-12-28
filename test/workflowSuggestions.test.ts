// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The tool vscode_submit_workflow and the store of its suggestions. The part that writes an accepted
// suggestion is in workflowService.test.ts.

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

import type { Data } from '../src/api/data';
import { MAX_UPDATES_PER_HOUR, ToolCallLimits } from '../src/bridge/callLimits';
import type { CallResponse } from '../src/bridge/protocol';
import { READ_LIMIT_TEXT } from '../src/workflows/agent/limitedRead';
import {
  type Decision,
  decideSuggestion,
  MAX_OPEN_SUGGESTIONS,
  MAX_SUGGESTION_ROUNDS,
  readSuggestions,
  type Suggestion,
  SUGGESTION_MAX_AGE_MS,
  SUGGESTIONS_KEY,
  unblockSuggestion,
} from '../src/workflows/agent/suggestionStore';
import { MAX_SUGGESTION_MESSAGE_LENGTH } from '../src/workflows/agent/toolArgs';
import { SUBMIT_WORKFLOW_TOOL } from '../src/workflows/agent/tools';
import { UNTRUSTED_TEXT } from '../src/workflows/agent/toolTexts';
import {
  getSuggestions,
  onSuggestionNeedsUser,
  submitWorkflowTool,
  updateSuggestions,
} from '../src/workflows/agent/workflowTools';
import { Approvals } from '../src/workflows/approval';
import { workflowRevision } from '../src/workflows/revision';
import type { WorkflowParts } from '../src/workflows/workflowParts';
import { WorkflowService } from '../src/workflows/workflowService';
import { host, openDocument, resetHost, uriOf } from './helpers/boardVscode';

const SHOP = '/workspace/.aitools/api/shop.http-workflows';
const NEW = '/workspace/.aitools/api/new.http-workflows';
const DAY = 24 * 60 * 60 * 1000;
const step = (id: string) => ({ id, type: 'request', request: 'GET /' + id });
const workflowWith = (id: string, more: Data = {}): Data => ({
  id,
  title: 'Title of ' + id,
  steps: [step('a'), step('b')],
  ...more,
});
const shop = { version: 1, server: 'https://a.test', workflows: [workflowWith('buy')] };
const revision = workflowRevision(shop, 'buy');

let root: string;
let environment: vscode.Uri;
let stored: Map<string, unknown>;
let context: vscode.ExtensionContext;
let service: WorkflowService;
let limits: ToolCallLimits;
let needsUser: Suggestion[];
let listener: vscode.Disposable;

const at = (...names: string[]): string => path.join(root, 'env', 'workspace', ...names);

async function put(content: unknown, ...names: string[]): Promise<void> {
  await fs.mkdir(path.dirname(at(...names)), { recursive: true });
  await fs.writeFile(at(...names), typeof content === 'string' ? content : JSON.stringify(content));
}

const submit = (
  args: Record<string, unknown>,
  client = 'claude-code',
  folder = environment,
): Promise<CallResponse> =>
  submitWorkflowTool(
    { context, service } as unknown as WorkflowParts,
    limits,
    folder,
    args,
    client,
  );
const suggest = (id: string, more: Data = {}): Promise<CallResponse> =>
  submit({ path: NEW, workflow: workflowWith(id), ...more });

async function errorOf(answer: Promise<CallResponse>): Promise<string> {
  const { isError, text } = await answer;
  expect(isError).toBe(true);
  expect(text).toMatch(/stop|do not/i);
  expect(text).not.toContain(root);
  return text;
}

const all = (): Suggestion[] => Object.values(getSuggestions(context));
const find = (workflowId: string): Suggestion => {
  const found = all().find((item) => item.workflowId === workflowId);
  if (!found) {
    throw new Error('There is no suggestion for ' + workflowId);
  }
  return found;
};
const decide = (workflowId: string, decision: Decision) =>
  updateSuggestions(context, (suggestions) =>
    decideSuggestion(suggestions, find(workflowId).id, decision, Date.now()),
  );

beforeEach(async () => {
  resetHost();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-suggest-')));
  environment = uriOf(root, 'env') as unknown as vscode.Uri;
  await fs.mkdir(at('.aitools'), { recursive: true });
  stored = new Map();
  // Like VS Code: a value is stored as JSON, so a change of an object that was read is not stored.
  const workspaceState = {
    keys: () => [...stored.keys()],
    get: (key: string) => {
      const text = stored.get(key) as string | undefined;
      return text === undefined ? undefined : (JSON.parse(text) as unknown);
    },
    update: async (key: string, value: unknown) => {
      await Promise.resolve();
      stored.set(key, JSON.stringify(value));
    },
  };
  context = { workspaceState } as unknown as vscode.ExtensionContext;
  service = new WorkflowService(new Approvals(workspaceState as vscode.Memento));
  limits = new ToolCallLimits();
  needsUser = [];
  listener = onSuggestionNeedsUser((suggestion) => {
    needsUser.push(suggestion);
  });
});

afterEach(async () => {
  vi.useRealTimers();
  listener.dispose();
  service.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('a suggestion', () => {
  it('is stored exactly as it was sent, and the answer comes at once', async () => {
    const workflow = workflowWith('list', { owner: { team: 'shop' }, steps: [step('a')] });
    const { isError, text } = await submit({ path: NEW, workflow, message: 'One\nTwo' });
    expect(isError).toBe(false);
    const suggestion = find('list');
    expect(suggestion).toEqual({
      id: suggestion.id,
      environment: environment.toString(),
      agent: 'Claude Code',
      path: NEW,
      workflowId: 'list',
      workflow,
      message: 'One\nTwo',
      round: 1,
      state: 'pending',
      updatedAt: suggestion.updatedAt,
    });
    expect(text).toContain(suggestion.id);
    expect(text).toContain('Round: 1 of at most 20.');
    expect(text).toContain('Do not call any tool to wait. The result comes into your terminal.');
    expect(needsUser).toEqual([suggestion]);
  });

  it('writes no file and no folder', async () => {
    await suggest('list');
    expect(await fs.readdir(at('.aitools'))).toEqual([]);
  });

  it('can change a workflow with its revision', async () => {
    await put(shop, '.aitools', 'api', 'shop.http-workflows');
    const workflow = workflowWith('buy', { title: 'New' });
    expect((await submit({ path: SHOP, workflow, revision })).isError).toBe(false);
    expect(find('buy')).toMatchObject({ revision, workflow });
    expect(JSON.parse(await fs.readFile(at('.aitools/api/shop.http-workflows'), 'utf8'))).toEqual(
      shop,
    );
  });

  it('has only a known name of an agent', async () => {
    await submit({ path: NEW, workflow: workflowWith('one') }, 'evil\nname');
    expect(find('one').agent).toBe('Agent');
  });

  it('is still there after a reload of the window', async () => {
    await suggest('list');
    const { id } = find('list');
    const reloaded = readSuggestions(JSON.parse(String(stored.get(SUGGESTIONS_KEY))), Date.now());
    expect(reloaded[id]).toEqual(find('list'));
    expect(await errorOf(suggest('list'))).toContain('still open');
  });
});

describe('the check of the workflow', () => {
  it('names the place of the error in the workflow', async () => {
    await put(shop, '.aitools', 'api', 'shop.http-workflows');
    const steps = [step('a'), step('b'), step('a')];
    for (const [workflow, more] of [
      [workflowWith('other', { steps }), {}],
      [workflowWith('buy', { steps }), { revision }],
    ] as const) {
      const text = await errorOf(submit({ path: SHOP, workflow, ...more }));
      expect(text).toContain('steps[2].id: "a" is there twice.');
      expect(text).not.toContain('workflows[');
      expect(text).toContain('Nothing was sent to the user.');
    }
    expect(all()).toEqual([]);
    expect(needsUser).toEqual([]);
  });

  it.each([
    [{ title: 'No id', steps: [] }, 'id: '],
    [workflowWith('Not Valid'), 'id: '],
    [workflowWith('a', { title: 'Two\nlines' }), 'title: '],
  ])('refuses %j', async (workflow, place) => {
    expect(await errorOf(submit({ path: NEW, workflow }))).toContain(place);
  });

  const request = (id: string, ...lines: string[]) => ({ id, type: 'request', request: lines });
  const later = 'GET /${steps.a.body.x}/${steps.later.body.y}';
  it.each([
    [
      'a step that does not exist',
      { steps: [step('a'), request('b', later)] },
      'steps[1].request: There is no step "later" before this one.',
    ],
    [
      'a step that comes later',
      { steps: [request('b', later), step('a'), step('later')] },
      'steps[0].request: There is no step "a" before this one.',
    ],
    [
      'the step itself',
      { steps: [request('a', 'GET /${steps.a.status}')] },
      'steps[0].request: There is no step "a" before this one.',
    ],
    [
      'a type that does not work',
      { steps: [step('a'), request('b', 'GET /', 'X-A: ${x:script=a.ts}')] },
      'steps[1].request, line 2: ',
    ],
    [
      'a field with the name of a step value',
      { fields: [{ name: 'steps.a', type: 'text' }] },
      'fields: "steps.a" is the value of a step.',
    ],
  ])('finds a problem of a placeholder before the run: %s', async (_name, more, problem) => {
    expect(await errorOf(suggest('list', { workflow: workflowWith('list', more) }))).toContain(
      problem,
    );
    expect(all()).toEqual([]);
  });

  it('accepts what only the run can know', async () => {
    const steps = [
      step('a'),
      request('b', 'GET /${steps.a.body.x}', 'X-Key: ${KEY:dotenv}', 'X-User: ${user}'),
      { id: 'c', type: 'script', language: 'python', script: 'ctx.steps["later"]' },
    ];
    const workflow = workflowWith('list', { steps });
    expect((await suggest('list', { workflow })).isError).toBe(false);
  });

  it('refuses a known id without a revision', async () => {
    await put(shop, '.aitools', 'api', 'shop.http-workflows');
    const text = await errorOf(submit({ path: SHOP, workflow: workflowWith('buy') }));
    expect(text).toContain('already has a workflow "buy"');
    expect(text).toContain('"revision"');
  });

  it('refuses a wrong revision, and one for a workflow that is not there', async () => {
    await put(shop, '.aitools', 'api', 'shop.http-workflows');
    const old = { path: SHOP, workflow: workflowWith('buy'), revision: '0123456789abcdef' };
    const text = await errorOf(submit(old));
    expect(text).toContain('has changed');
    expect(text).toContain('Read it again with vscode_get_workflows');
    const gone = await errorOf(submit({ path: SHOP, workflow: workflowWith('sell'), revision }));
    expect(gone).toContain('has no workflow "sell"');
    expect(await errorOf(suggest('list', { revision }))).toContain('has no workflow "list"');
    expect(all()).toEqual([]);
  });

  it('needs a file that can be read', async () => {
    await put('{', '.aitools', 'api', 'shop.http-workflows');
    const workflow = workflowWith('list');
    expect(await errorOf(submit({ path: SHOP, workflow }))).toContain('cannot be read');
    await put(shop, '.aitools', 'api', 'shop.http-workflows');
    (await openDocument(uriOf(at('.aitools', 'api', 'shop.http-workflows')))).type('{');
    expect(await errorOf(submit({ path: SHOP, workflow }))).toContain('unsaved changes');
  });

  it('stores nothing in a folder without trust', async () => {
    host.progress.trusted = false;
    expect(await errorOf(suggest('list'))).toBe(UNTRUSTED_TEXT);
    host.progress.trusted = true;
    expect(all()).toEqual([]);
  });

  it('shows no text of an unknown error', async () => {
    vi.spyOn(service, 'read').mockRejectedValue(new Error('EACCES ' + root));
    expect(await errorOf(suggest('list'))).toContain('Do not call this tool again');
  });
});

describe('the paths', () => {
  it.each([
    ['/workspace/list.http-workflows', 'below /workspace/.aitools'],
    ['/workspace/.aitools/list.json', '.http-workflows'],
    ['/workspace/.aitools/../../list.http-workflows', 'is not a file below /workspace'],
    ['/workspace/.aitools/bridge/list.http-workflows', 'never holds workflows'],
  ])('refuses %s', async (file, reason) => {
    expect(await errorOf(suggest('list', { path: file }))).toContain(reason);
  });

  it.skipIf(process.platform === 'win32')('follows no link, also above a new folder', async () => {
    await fs.mkdir(path.join(root, 'outside'));
    await fs.symlink(path.join(root, 'outside'), at('.aitools', 'link'));
    const file = '/workspace/.aitools/link/new/list.http-workflows';
    expect(await errorOf(suggest('list', { path: file }))).toContain('symbolic link');
  });

  it('gives two spellings of a path the same suggestion', async () => {
    await suggest('list');
    const other = '/workspace/.aitools/x/..//api/new.http-workflows';
    expect(await errorOf(suggest('list', { path: other }))).toContain('still open');
    expect(find('list').path).toBe(NEW);
  });

  it('makes a relative link to the OpenAPI file', async () => {
    await put('openapi: 3.1.0', 'docs', 'shop.yaml');
    expect((await suggest('list', { openapi: '/workspace/docs/shop.yaml' })).isError).toBe(false);
    expect(find('list').openapi).toBe('../../docs/shop.yaml');
  });

  it('refuses an OpenAPI file for a file that is there', async () => {
    await put('openapi: 3.1.0', 'docs', 'shop.yaml');
    await put(shop, '.aitools', 'api', 'shop.http-workflows');
    const openapi = '/workspace/docs/shop.yaml';
    const args = { path: SHOP, workflow: workflowWith('list'), openapi };
    expect(await errorOf(submit(args))).toContain('openapi is only for a new file');
  });

  it('refuses a missing OpenAPI file and one outside, with the same words', async () => {
    const missing = await errorOf(suggest('list', { openapi: '/workspace/none.yaml' }));
    expect(missing).toContain('/workspace/none.yaml');
    expect(await errorOf(suggest('list', { openapi: '/workspace/../x.yaml' }))).toContain(
      'openapi must be the absolute path',
    );
    if (process.platform !== 'win32') {
      await fs.writeFile(path.join(root, 'outside.yaml'), '');
      await fs.symlink(path.join(root, 'outside.yaml'), at('link.yaml'));
      const outside = await errorOf(suggest('list', { openapi: '/workspace/link.yaml' }));
      expect(outside.replace('link', 'none')).toBe(missing);
    }
  });
});

describe('the arguments', () => {
  it.each([
    [{ workflow: workflowWith('a') }, 'path'],
    [{ path: NEW }, 'workflow must be an object'],
    [{ path: NEW, workflow: JSON.stringify(workflowWith('a')) }, 'workflow must be an object'],
    [{ path: NEW, workflow: workflowWith('a'), revision: 'a\nb' }, 'revision'],
    [
      {
        path: NEW,
        workflow: workflowWith('a'),
        message: 'x'.repeat(MAX_SUGGESTION_MESSAGE_LENGTH + 1),
      },
      'message',
    ],
    [{ path: NEW, workflow: workflowWith('a'), run: true }, 'unknown field: run'],
  ])('%# are refused', async (args, reason) => {
    expect(await errorOf(submit(args))).toContain(reason);
    expect(all()).toEqual([]);
  });

  it('are all described', () => {
    const { description, inputSchema } = SUBMIT_WORKFLOW_TOOL;
    expect(description).toMatch(/Example: \{[^]+\n-> /);
    expect(description).toContain('Do not call any tool to wait');
    expect(inputSchema.required).toEqual(['path', 'workflow']);
    for (const [name, property] of Object.entries(inputSchema.properties)) {
      const isRequired = inputSchema.required.includes(name);
      expect(/^Optional\..+Default: /.test(property.description)).toBe(!isRequired);
    }
  });
});

describe('the limits', () => {
  it('allow one open round per workflow', async () => {
    await suggest('list');
    const text = await errorOf(suggest('list'));
    expect(text).toContain('round 1 is still open');
    expect(text).toContain('The result comes into your terminal.');
    expect(all()).toHaveLength(1);
    expect(needsUser).toHaveLength(1);
  });

  it('allow no second round when two calls come together', async () => {
    const answers = await Promise.all([suggest('list'), suggest('list'), suggest('other')]);
    // Any of the two can be the first one.
    expect(answers.filter(({ isError }) => isError)).toHaveLength(1);
    expect(
      all()
        .map(({ workflowId }) => workflowId)
        .sort(),
    ).toEqual(['list', 'other']);
  });

  it('refuse a fourth open suggestion, but not in another environment', async () => {
    for (let number = 1; number <= MAX_OPEN_SUGGESTIONS; number++) {
      expect((await suggest('w' + String(number))).isError).toBe(false);
    }
    const text = await errorOf(suggest('more'));
    expect(text).toContain('3 suggestions wait for the user');
    expect(text).toContain('come into your terminal');
    const other = uriOf(root, 'other') as unknown as vscode.Uri;
    await fs.mkdir(path.join(root, 'other', 'workspace', '.aitools'), { recursive: true });
    const args = { path: NEW, workflow: workflowWith('more') };
    expect((await submit(args, 'claude-code', other)).isError).toBe(false);
    await decide('w1', { state: 'rejected' });
    expect((await suggest('more')).isError).toBe(false);
  });

  it('count each new round too', async () => {
    const comment = 'Use POST';
    for (const id of ['a', 'b', 'c']) {
      await suggest(id);
    }
    for (const id of ['a', 'b', 'c']) {
      await decide(id, { state: 'changesRequested', comment });
    }
    for (const id of ['d', 'e', 'f']) {
      expect((await suggest(id)).isError).toBe(false);
    }
    const before = all();
    for (const id of ['a', 'b', 'c']) {
      expect(await errorOf(suggest(id))).toContain('3 suggestions wait for the user');
    }
    expect(all()).toEqual(before);
    expect(find('a')).toMatchObject({ state: 'changesRequested', round: 1, comment });

    await decide('d', { state: 'saved' });
    expect((await suggest('a')).text).toContain('Round: 2 of at most 20.');
    expect(await errorOf(suggest('b'))).toContain('3 suggestions wait for the user');
    expect(all().filter(({ state }) => state === 'pending')).toHaveLength(3);
  });

  it('close and block a workflow after the last round, until the user allows it', async () => {
    for (let round = 1; round <= MAX_SUGGESTION_ROUNDS; round++) {
      const { text } = await suggest('list');
      expect(text).toContain('Round: ' + String(round) + ' of at most 20.');
      await decide('list', { state: 'changesRequested', comment: 'Again' });
    }
    expect(all()).toHaveLength(1);
    needsUser = [];
    expect(await errorOf(suggest('list'))).toContain('already had 20 rounds');
    expect(find('list')).toMatchObject({ round: 20, state: 'rejected', blocked: true });
    // The user must hear of it: only the user can allow it again.
    expect(needsUser).toEqual([find('list')]);

    const blocked = await errorOf(suggest('list'));
    expect(blocked).toContain('Ask the user to allow new suggestions');
    expect(needsUser).toHaveLength(1);
    expect((await suggest('other')).isError).toBe(false);

    await updateSuggestions(context, (suggestions) =>
      unblockSuggestion(suggestions, find('list').id, Date.now()),
    );
    expect((await suggest('list')).text).toContain('Round: 1 of at most 20.');
  });

  it('end a suggestion after 7 days', async () => {
    expect(SUGGESTION_MAX_AGE_MS).toBe(7 * DAY);
    vi.useFakeTimers({ toFake: ['Date'] });
    await suggest('list');
    const first = find('list').id;
    vi.setSystemTime(Date.now() + 7 * DAY);
    expect(await errorOf(suggest('list'))).toContain('still open');
    vi.setSystemTime(Date.now() + 1);
    expect(all()).toEqual([]);
    expect((await suggest('list')).isError).toBe(false);
    expect(find('list').id).not.toBe(first);
    expect(Object.keys(JSON.parse(String(stored.get(SUGGESTIONS_KEY))) as object)).toHaveLength(1);
  });

  it('count calls with errors too', async () => {
    for (let call = 0; call < MAX_UPDATES_PER_HOUR; call++) {
      expect(await errorOf(submit({}))).not.toBe(READ_LIMIT_TEXT);
    }
    expect(await errorOf(suggest('list'))).toBe(READ_LIMIT_TEXT);
  });
});

describe('the decision', () => {
  it('starts the next round with the new content, without the old comments', async () => {
    await suggest('list', { message: 'First' });
    const { id } = find('list');
    const stepComments = [{ step: 'a', text: 'Use POST' }];
    await decide('list', { state: 'changesRequested', comment: 'Almost', stepComments });
    expect(find('list')).toMatchObject({
      state: 'changesRequested',
      comment: 'Almost',
      stepComments,
    });
    const workflow = workflowWith('list', { title: 'Better' });
    await submit({ path: NEW, workflow }, 'opencode');
    const next = find('list');
    expect(next).toMatchObject({ id, round: 2, state: 'pending', workflow, agent: 'opencode' });
    for (const key of ['message', 'comment', 'stepComments']) {
      expect(next).not.toHaveProperty(key);
    }
  });

  it.each(['rejected', 'saved'] as const)('%s ends it: the next one is new', async (state) => {
    await suggest('list');
    await decide('list', { state });
    expect(find('list').state).toBe(state);
    const { text } = await suggest('list');
    expect(text).toContain('Round: 1 of at most 20.');
  });

  it('counts only once', async () => {
    await suggest('list');
    await decide('list', { state: 'rejected' });
    const before = find('list');
    await decide('list', { state: 'saved' });
    expect(find('list')).toEqual(before);
    const suggestions = getSuggestions(context);
    expect(decideSuggestion(suggestions, 'none', { state: 'saved' }, 1)).toBe(suggestions);
  });
});

describe('the stored suggestions', () => {
  const now = 1_000_000;
  const good: Suggestion = {
    id: 'one',
    environment: 'file:///env',
    agent: 'Claude Code',
    path: NEW,
    workflowId: 'list',
    workflow: workflowWith('list'),
    round: 1,
    state: 'pending',
    updatedAt: now,
  };

  it('are dropped when they are broken', () => {
    const wrong: object[] = [
      { state: 'approved' },
      { round: 0 },
      { round: '1' },
      { workflow: [] },
      { workflow: workflowWith('other') },
      { path: 1 },
      { agent: undefined },
      { updatedAt: null },
      { stepComments: [{ step: 'a' }] },
      { comment: 1 },
      { openapi: 1 },
      { blocked: 'yes' },
    ];
    const entries = wrong.map((change, index) => {
      const id = 'wrong' + String(index);
      return [id, { ...good, id, ...change }];
    });
    const value = { one: good, two: good, none: null, ...Object.fromEntries(entries) } as unknown;
    expect(readSuggestions(value, now)).toEqual({ one: good });
  });

  it.each([undefined, null, 'text', [good]])('are none for %j', (value) => {
    expect(readSuggestions(value, now)).toEqual({});
  });
});
