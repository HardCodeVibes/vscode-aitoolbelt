// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// What the editor of workflows posts, asks, writes, sends and stores. Files, runs and .env files are real,
// the network and the script engine are not.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn<(request: unknown, options: { signal: AbortSignal }) => Promise<unknown>>(),
  script:
    vi.fn<(file: string, job: unknown, host: unknown, signal: AbortSignal) => Promise<unknown>>(),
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
vi.mock('../src/workflows/agent/workflowDocumentation.md', () => ({ default: '# The text' }));

import { setDraft } from '../src/api/apiState';
import type { ApiRequest } from '../src/api/build';
import type { ApiResponse } from '../src/api/types';
import { createWorkflowsFile, openWorkflowsAsJson } from '../src/commands/workflowCommands';
import { fileKey } from '../src/utils/folders';
import {
  type WorkflowsFromWebview,
  type WorkflowsToWebview,
  WORKFLOWS_VIEW_TYPE,
} from '../src/workflows/protocol';
import { executeRun, type FinishedRun } from '../src/workflows/runExecution';
import type { Workflow, WorkflowOperation } from '../src/workflows/types';
import { registerWorkflowEditor } from '../src/workflows/workflowEditor';
import { fieldsOfWorkflow } from '../src/workflows/workflowFields';
import {
  createWorkflowParts,
  type ReviewRequest,
  type WorkflowParts,
} from '../src/workflows/workflowParts';
import { api, resetApi } from './helpers/apiVscode';
import { resetUi, TabInputCustom, ui } from './helpers/boardUiVscode';
import { type FakeDocument, host, openDocument, resetHost, uriOf } from './helpers/boardVscode';
import { FakeSecretStorage } from './helpers/fakeSecretStorage';
import { FakeEmitter } from './helpers/progressVscode';
import { makeFolders, MemoryState, type PromptFolders } from './helpers/promptVscode';

vi.setConfig({ testTimeout: 30_000 });
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 10_000 });

const SECRET = 'top-secret-token';
const DOTENV_HOST = 'internal-host.test';
const SPEC = `openapi: 3.1.0
info: { title: Shop, version: "2" }
servers:
  - url: https://api.shop.test
  - url: https://staging.shop.test
paths: {}
`;
const requestStep = (id: string, request: string) => ({ id, type: 'request' as const, request });
const buy: Workflow = { id: 'buy', title: 'Buy', steps: [requestStep('load', 'GET /products')] };
const withToken: Workflow = {
  id: 'buy',
  title: 'Buy',
  steps: [requestStep('load', 'GET /products\nAuthorization: Bearer ${token:secret}')],
};
const fileText = (workflows: object[], more: object = {}): string =>
  JSON.stringify({ version: 1, ...more, workflows }, null, 2) + '\n';

let folders: PromptFolders;
let folder: string;
let state: MemoryState;
let secrets: FakeSecretStorage;
let context: never;
let parts: WorkflowParts;
const showReview = vi.fn<(request: ReviewRequest) => Promise<'approved' | 'cancelled'>>();
const closers: (() => void)[] = [];

const at = (name: string): string => path.join(folder, name);
const responseOf = (body: string, change: Partial<ApiResponse> = {}): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', 'application/json']],
  body: new TextEncoder().encode(body),
  durationMs: 4,
  url: 'https://api.shop.test/products',
  redirects: 0,
  ...change,
});

/** The user approves what the review shows. */
async function approve(request: ReviewRequest): Promise<'approved'> {
  const { key, workflow, hash, hosts } = request;
  await parts.approvals.approve(key, workflow.id, hash, hosts, workflow);
  return 'approved';
}

beforeEach(() => {
  resetHost();
  resetUi();
  resetApi();
  folders = makeFolders();
  folder = folders.prompts;
  state = new MemoryState();
  secrets = new FakeSecretStorage();
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  // "Yes" to every modal question.
  host.progress.message.mockImplementation((_kind, _text, options, button) =>
    Promise.resolve(typeof options === 'object' && options !== null ? button : undefined),
  );
  mocks.send.mockReset().mockImplementation(() => Promise.resolve(responseOf('{"id":1}')));
  mocks.script.mockReset().mockResolvedValue({ ok: true, value: null });
  showReview.mockReset().mockImplementation(approve);
  context = {
    subscriptions: [],
    extensionUri: uriOf(folders.root),
    globalStorageUri: uriOf(folders.root, 'global'),
    workspaceState: state,
    globalState: new MemoryState(),
    secrets,
  } as never;
  parts = createWorkflowParts(context, showReview);
});

afterEach(() => {
  closers.splice(0).forEach((close) => {
    close();
  });
  parts.service.dispose();
  rmSync(folders.root, { recursive: true, force: true });
});

type Message<T extends WorkflowsToWebview['type']> = Extract<WorkflowsToWebview, { type: T }>;

interface Tab {
  document: FakeDocument;
  html: string;
  posted: WorkflowsToWebview[];
  send: (message: WorkflowsFromWebview) => void;
  close: () => void;
  last: <T extends WorkflowsToWebview['type']>(type: T) => Message<T> | undefined;
}

/** Opens the file of the test, and selects the workflow "buy". */
async function openTab(text: string, name = 'shop-api.http-workflows'): Promise<Tab> {
  writeFileSync(at(name), text);
  const document = await openDocument(uriOf(at(name)));
  registerWorkflowEditor(parts);
  const provider = host.progress.providers.get(WORKFLOWS_VIEW_TYPE) as {
    resolveCustomTextEditor: (document: unknown, panel: unknown) => void;
  };
  const messages = new FakeEmitter();
  const closed = new FakeEmitter();
  const posted: WorkflowsToWebview[] = [];
  const webview = {
    html: '',
    cspSource: 'test:',
    asWebviewUri: (uri: unknown) => uri,
    onDidReceiveMessage: messages.event,
    postMessage: (message: WorkflowsToWebview) => {
      posted.push(structuredClone(message));
      return Promise.resolve(true);
    },
  };
  provider.resolveCustomTextEditor(document, {
    visible: true,
    viewColumn: 1,
    webview,
    onDidChangeViewState: new FakeEmitter().event,
    onDidDispose: closed.event,
  });
  host.progress.activeInput = new TabInputCustom(document.uri, WORKFLOWS_VIEW_TYPE);
  const close = (): void => {
    closed.fire();
  };
  closers.push(close);
  const tab: Tab = {
    document,
    html: webview.html,
    posted,
    close,
    send: (message) => {
      messages.fire(message);
    },
    last: (type) => posted.findLast((message) => message.type === type) as never,
  };
  tab.send({ type: 'ready' });
  tab.send({ type: 'select', workflow: 'buy' });
  await until(() => {
    expect(posted.some(({ type }) => ['runs', 'broken'].includes(type))).toBe(true);
  });
  return tab;
}

const count = (tab: Tab, type: WorkflowsToWebview['type']): number =>
  tab.posted.filter((message) => message.type === type).length;

/** Runs and waits until it is done or stopped. */
async function runNow(
  tab: Tab,
  more: { workflow?: string; upTo?: string; allowEmpty?: boolean } = {},
): Promise<void> {
  const before = count(tab, 'idle');
  tab.send({ type: 'run', workflow: 'buy', allowEmpty: false, ...more });
  await until(() => {
    expect(count(tab, 'idle')).toBe(before + 1);
  });
}

let requests = 0;
async function apply(
  tab: Tab,
  operation: WorkflowOperation,
  base?: string,
): Promise<Message<'applied'>> {
  const request = ++requests;
  tab.send({ type: 'apply', request, operation, ...(base === undefined ? {} : { base }) });
  let answer: Message<'applied'> | undefined;
  await until(() => {
    answer = tab.posted.find(
      (message): message is Message<'applied'> =>
        message.type === 'applied' && message.request === request,
    );
    expect(answer).toBeDefined();
  });
  return answer as Message<'applied'>;
}

async function setValue(tab: Tab, name: string, value: string): Promise<void> {
  tab.send({ type: 'setValue', name, value });
  await until(() => {
    expect(fieldOf(tab, name)?.status).toBe('ok');
  });
}

const fieldOf = (tab: Tab, name: string) =>
  tab.last('fields')?.fields.find((field) => field.name === name);
const revisionsOf = (tab: Tab, id = 'buy') => {
  const revisions = tab.last('file')?.revisions[id];
  if (!revisions) {
    throw new Error('The workflow has no revision.');
  }
  return revisions;
};
const disk = (name = 'shop-api.http-workflows'): string => readFileSync(at(name), 'utf8');
const stepOnDisk = (index = 0): Record<string, unknown> =>
  (JSON.parse(disk()) as { workflows: { steps: Record<string, unknown>[] }[] }).workflows[0]?.steps[
    index
  ] ?? {};
const sentUrls = (): string[] =>
  mocks.send.mock.calls.map(([request]) => (request as ApiRequest).url);
const messages = (): string[] => host.progress.message.mock.calls.map(([, text]) => String(text));
const storedRuns = async () =>
  parts.runs.list(await fileKey(uriOf(at('shop-api.http-workflows')) as never));
const texts = (change: { request?: string; title?: string }): WorkflowOperation => ({
  op: 'updateStep',
  workflow: 'buy',
  id: 'load',
  change,
});

describe('the file', () => {
  it('shows the workflows, their approvals and their revisions in the page of the client', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    const tab = await openTab(fileText([buy]));
    expect(tab.html).toContain('data-mode="workflows"');
    expect(tab.html).toContain('api.js');
    expect(tab.last('file')).toEqual({
      type: 'file',
      name: 'shop-api.http-workflows',
      workflows: [buy],
      approvals: { buy: 'new' },
      revisions: {
        buy: {
          workflow: expect.stringMatching(/^[\da-f]{16}$/) as string,
          steps: { load: expect.stringMatching(/^[\da-f]{16}$/) as string },
        },
      },
      server: 'https://api.shop.test',
      trusted: true,
    });
    expect(tab.last('fields')).toEqual({
      type: 'fields',
      workflow: 'buy',
      fields: [],
      problems: [],
    });
    expect(tab.last('runs')).toEqual({ type: 'runs', lines: [] });
  });

  it('goes to a run that another page wants to show, once', async () => {
    const uri = uriOf(at('shop-api.http-workflows')) as never;
    const goTos = (tab: Tab): unknown[] =>
      (tab.posted as { type: string }[]).filter(({ type }) => type === 'goToRun');
    // The editor is new: the run comes after the file, else the page does not know the workflow.
    await parts.runOpener.open(uri, { workflow: 'buy', run: 'run-1' });
    expect(host.progress.executeCommand).toHaveBeenCalledWith(
      ...['vscode.openWith', uri, WORKFLOWS_VIEW_TYPE],
    );
    const tab = await openTab(fileText([buy]));
    expect(goTos(tab)).toEqual([{ type: 'goToRun', workflow: 'buy', id: 'run-1' }]);
    const types = tab.posted.map(({ type }) => type as string);
    expect(types.indexOf('goToRun')).toBeGreaterThan(types.indexOf('file'));
    // The editor is open already, and the run could not be stored.
    await parts.runOpener.open(uri, { workflow: 'buy', run: '' });
    expect(goTos(tab).slice(1)).toEqual([{ type: 'goToRun', workflow: 'buy' }]);
  });

  it('says why a file is broken', async () => {
    const tab = await openTab('{ "version": 1, x }');
    expect(tab.last('broken')).toMatchObject({ reason: 'broken', problem: { line: 1 } });
  });

  it('is read-only while the file has unsaved typing, and shows the typed text', async () => {
    const tab = await openTab(fileText([buy]));
    tab.document.type(fileText([{ ...buy, title: 'Typed' }]));
    await until(() => {
      expect(tab.last('file')).toMatchObject({
        readOnly: 'typing',
        workflows: [{ title: 'Typed' }],
      });
    });
    await tab.document.save();
    await until(() => {
      expect(tab.last('file')).not.toHaveProperty('readOnly');
    });
  });

  it('shows the file without trust, but does not change it', async () => {
    host.progress.trusted = false;
    const tab = await openTab(fileText([buy]));
    expect(tab.last('file')).toMatchObject({ trusted: false, workflows: [{ id: 'buy' }] });
    expect(
      await apply(tab, { op: 'addStep', workflow: 'buy', step: requestStep('b', 'GET /b') }),
    ).toHaveProperty('error');
    expect(disk()).toBe(fileText([buy]));
  });

  it('opens the file as JSON', async () => {
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'openJson' });
    await until(() => {
      expect(host.progress.executeCommand).toHaveBeenCalledWith(
        'vscode.openWith',
        tab.document.uri,
        'default',
        1,
      );
    });
  });
});

describe('server', () => {
  it('uses the server of the file, then the choice of the client, then the first one', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    const own = await openTab(fileText([buy], { server: 'https://own.shop.test' }));
    expect(own.last('file')?.server).toBe('https://own.shop.test');
    own.close();

    const key = uriOf(at('shop-api.yaml')).toString();
    await setDraft(state as never, key, { text: '', server: 'https://staging.shop.test' });
    host.documents.clear();
    const chosen = await openTab(fileText([buy]));
    expect(chosen.last('file')?.server).toBe('https://staging.shop.test');
    await runNow(chosen);
    expect(sentUrls()).toEqual(['https://staging.shop.test/products']);
    chosen.close();

    await setDraft(state as never, key, { text: '' });
    host.documents.clear();
    const first = await openTab(fileText([buy]));
    expect(first.last('file')?.server).toBe('https://api.shop.test');
  });

  it.each(['shop-api.yaml', 'shop-api.yml', 'shop-api.json'])(
    'finds %s by its name',
    async (name) => {
      const json = {
        openapi: '3.1.0',
        info: {},
        servers: [{ url: 'https://api.shop.test' }],
        paths: {},
      };
      writeFileSync(at(name), name.endsWith('json') ? JSON.stringify(json) : SPEC);
      const tab = await openTab(fileText([buy]));
      expect(tab.last('file')?.server).toBe('https://api.shop.test');
    },
  );

  it('uses the link of the file first', async () => {
    mkdirSync(path.join(folder, '..', 'docs'));
    writeFileSync(path.join(folder, '..', 'docs', 'api.yaml'), SPEC);
    writeFileSync(at('shop-api.yaml'), SPEC.replaceAll('shop.test', 'other.test'));
    const tab = await openTab(fileText([buy], { openapi: '../docs/api.yaml' }));
    expect(tab.last('file')?.server).toBe('https://api.shop.test');
  });

  it('reads no OpenAPI file outside of the environment, also not through a link', async () => {
    writeFileSync(path.join(folders.outside, 'api.yaml'), SPEC);
    const direct = await openTab(fileText([buy], { openapi: '../../../outside/api.yaml' }));
    expect(direct.last('file')).not.toHaveProperty('server');
    direct.close();
    host.documents.clear();
    symlinkSync(path.join(folders.outside, 'api.yaml'), at('shop-api.yaml'));
    const linked = await openTab(fileText([buy]));
    expect(linked.last('file')).not.toHaveProperty('server');
  });

  it('checks, changes and runs with the filled in server, asks for it, and never shows its value', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    writeFileSync(at('.env'), `HOST=${DOTENV_HOST}\n`);
    const key = uriOf(at('shop-api.yaml')).toString();
    await setDraft(state as never, key, { text: '', server: 'https://${HOST:dotenv}/v2' });
    mocks.send.mockResolvedValue(responseOf('{}', { url: `https://${DOTENV_HOST}/v2/products` }));
    const tab = await openTab(fileText([buy]));
    expect(tab.last('file')?.server).toBe('https://${HOST:dotenv}/v2');
    await runNow(tab);
    expect(showReview.mock.calls[0]?.[0].hosts).toEqual([`https://${DOTENV_HOST}`]);
    expect(messages()).toContain(`Send \${HOST:dotenv} to https://${DOTENV_HOST}?`);
    expect(sentUrls()).toEqual([`https://${DOTENV_HOST}/v2/products`]);
    await until(() => {
      expect(tab.last('file')?.approvals).toEqual({ buy: 'approved' });
    });

    // A change in the view keeps the approval, because it knows the same host.
    const change = texts({ request: 'GET /carts' });
    expect(await apply(tab, change, revisionsOf(tab).steps['load'])).not.toHaveProperty('error');
    expect(tab.last('file')?.approvals).toEqual({ buy: 'approved' });
    await runNow(tab);
    expect(showReview).toHaveBeenCalledTimes(1);

    writeFileSync(at('.env'), 'HOST=other-host.test\n');
    await runNow(tab);
    expect(showReview.mock.calls[1]?.[0]).toMatchObject({ state: 'newHost' });
    expect(JSON.stringify(tab.posted)).not.toMatch(/internal-host|other-host/);
  });
});

describe('changes', () => {
  it('keeps the approval of a new workflow whose first steps use a server with a placeholder', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    writeFileSync(at('.env'), `HOST=${DOTENV_HOST}\n`);
    await setDraft(state as never, uriOf(at('shop-api.yaml')).toString(), {
      text: '',
      server: 'https://${HOST:dotenv}',
    });
    const tab = await openTab(fileText([buy]));
    const states = (id: string) => tab.last('file')?.approvals[id];
    const add = (id: string, more: object = {}) =>
      apply(tab, { op: 'addWorkflow', workflow: { id, title: id, steps: [], ...more } });
    const addStep = (id: string) =>
      apply(
        tab,
        { op: 'addStep', workflow: id, step: requestStep('list', 'GET /products') },
        revisionsOf(tab, id).workflow,
      );

    expect(await add('mine')).not.toHaveProperty('error');
    expect(states('mine')).toBe('approved');
    expect(await addStep('mine')).not.toHaveProperty('error');
    expect(states('mine')).toBe('approved');
    // The run uses the same server, so no review opens.
    await runNow(tab, { workflow: 'mine' });
    expect(showReview).not.toHaveBeenCalled();
    expect(sentUrls()).toEqual([`https://${DOTENV_HOST}/products`]);
    expect(JSON.stringify(tab.posted)).not.toContain(DOTENV_HOST);

    // Without its last step, the workflow does not use the server for a moment.
    const { workflow } = revisionsOf(tab, 'mine');
    await apply(tab, { op: 'deleteStep', workflow: 'mine', id: 'list' }, workflow);
    await addStep('mine');
    expect(states('mine')).toBe('approved');
  });

  it.each([
    ['https://${HOST:dotenv}', 'HOST', DOTENV_HOST],
    ['${HOST:dotenv}', 'HOST', `https://${DOTENV_HOST}`],
  ])(
    'asks once for the new server %s in the file, then keeps the approval',
    async (server, name, value) => {
      writeFileSync(at('shop-api.yaml'), SPEC);
      writeFileSync(at('.env'), `${name}=${value}\n`);
      mocks.send.mockResolvedValue(responseOf('{}', { url: `https://${DOTENV_HOST}/products` }));
      const tab = await openTab(fileText([], { server }));
      const approval = () => tab.last('file')?.approvals['buy'];
      await apply(tab, { op: 'addWorkflow', workflow: { ...buy, steps: [] } });
      expect(approval()).toBe('approved');
      const step = requestStep('load', 'GET /products');
      const answer = await apply(
        tab,
        { op: 'addStep', workflow: 'buy', step },
        revisionsOf(tab).workflow,
      );
      expect(answer).not.toHaveProperty('error');
      // Somebody else can have written the server of the file.
      expect(approval()).toBe('changed');
      expect(tab.last('file')?.server).toBe(server);
      showReview.mockImplementation(approve);
      await runNow(tab);
      expect(showReview).toHaveBeenCalledTimes(1);
      await until(() => {
        expect(approval()).toBe('approved');
      });
      await apply(
        tab,
        { op: 'updateWorkflow', id: 'buy', change: { title: 'More' } },
        revisionsOf(tab).workflow,
      );
      expect(approval()).toBe('approved');
      expect(messages()).toContain(`Send \${HOST:dotenv} to https://${DOTENV_HOST}?`);
      expect(sentUrls()).toEqual([`https://${DOTENV_HOST}/products`]);
      expect(tab.last('run')?.line.state).toBe('passed');
      expect(JSON.stringify(tab.posted)).not.toContain(DOTENV_HOST);
      expect(disk()).not.toContain(DOTENV_HOST);
    },
  );

  it('uses the defaults that the workflow has after the change', async () => {
    const tab = await openTab(fileText([buy], { server: 'https://${host}' }));
    const fields = [{ name: 'host', type: 'text' as const, default: 'own.shop.test' }];
    const steps = [requestStep('list', 'GET /products')];
    await apply(tab, { op: 'addWorkflow', workflow: { id: 'mine', title: 'M', steps, fields } });
    // The server of the file is new for the user.
    expect(tab.last('file')?.approvals['mine']).toBe('changed');
    showReview.mockImplementation(approve);
    await runNow(tab, { workflow: 'mine' });
    expect(showReview.mock.calls.map(([{ hosts }]) => hosts)).toEqual([['https://own.shop.test']]);
    await until(() => {
      expect(tab.last('file')?.approvals['mine']).toBe('approved');
    });
    expect(sentUrls()).toEqual(['https://own.shop.test/products']);
  });

  it('writes a change and answers after the new file', async () => {
    const tab = await openTab(fileText([buy]));
    const answer = await apply(tab, texts({ title: 'Load' }), revisionsOf(tab).steps['load']);
    expect(answer).toEqual({ type: 'applied', request: answer.request });
    expect(stepOnDisk()).toMatchObject({ title: 'Load' });
    const index = tab.posted.findIndex((message) => message === answer);
    expect(tab.posted.slice(0, index).findLast(({ type }) => type === 'file')).toMatchObject({
      workflows: [{ steps: [{ title: 'Load' }] }],
    });
  });

  it('takes several quick changes with the same old revision', async () => {
    const tab = await openTab(fileText([buy]));
    const { workflow, steps } = revisionsOf(tab);
    const answers = await Promise.all([
      apply(tab, texts({ title: 'One' }), steps['load']),
      apply(tab, { op: 'updateWorkflow', id: 'buy', change: { title: 'Shop' } }, workflow),
      apply(tab, texts({ request: 'GET /b' }), steps['load']),
      // Back to an old text: its revision is one that was there before.
      apply(tab, texts({ title: '' }), steps['load']),
      apply(tab, texts({ request: 'GET /products' }), steps['load']),
      apply(tab, texts({ title: 'Last' }), steps['load']),
      apply(tab, { ...texts({}), change: { id: 'first' } } as WorkflowOperation, workflow),
      apply(tab, { op: 'copyStep', workflow: 'buy', id: 'first' }, workflow),
    ]);
    expect(answers.filter((answer) => answer.error !== undefined)).toEqual([]);
    expect(stepOnDisk()).toMatchObject({ id: 'first', title: 'Last', request: ['GET /products'] });
    expect(stepOnDisk(1)).toMatchObject({ id: 'first2' });
  });

  it('finds a change of somebody else, also between two own changes', async () => {
    const tab = await openTab(fileText([buy]));
    const base = revisionsOf(tab).steps['load'];
    await apply(tab, texts({ title: 'Mine' }), base);
    writeFileSync(at('shop-api.http-workflows'), disk().replace('GET /products', 'GET /agent'));
    await tab.document.reload();
    const answer = await apply(tab, texts({ request: 'GET /mine' }), base);
    expect(answer).toMatchObject({ stale: true, error: expect.any(String) as string });
    expect(stepOnDisk()).toMatchObject({ request: 'GET /agent' });
  });

  it('names the scripts that still use an old step id', async () => {
    const script = { id: 'check', type: 'script', language: 'python', script: 'ctx.steps["load"]' };
    const tab = await openTab(fileText([{ ...buy, steps: [...buy.steps, script] }]));
    const operation = { ...texts({}), change: { id: 'list' } } as WorkflowOperation;
    expect(await apply(tab, operation, revisionsOf(tab).workflow)).toMatchObject({
      scripts: ['check'],
    });
  });

  it('asks before it deletes', async () => {
    const tab = await openTab(fileText([buy]));
    const remove: WorkflowOperation = { op: 'deleteWorkflow', id: 'buy' };
    host.progress.message.mockResolvedValue(undefined);
    expect(await apply(tab, remove, revisionsOf(tab).workflow)).toMatchObject({ cancelled: true });
    expect(disk()).toBe(fileText([buy]));
    host.progress.message.mockImplementation((_kind, _text, _options, button) =>
      Promise.resolve(button),
    );
    await apply(tab, remove, revisionsOf(tab).workflow);
    expect(tab.last('file')?.workflows).toEqual([]);
  });

  it('gives the approval back after undo and redo, and saves them', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    const tab = await openTab(fileText([buy]));
    await runNow(tab);
    await apply(tab, texts({ request: 'GET /b' }), revisionsOf(tab).steps['load']);
    tab.document.undo();
    await until(() => {
      expect(stepOnDisk()).toMatchObject({ request: 'GET /products' });
      expect(tab.last('file')).toMatchObject({
        approvals: { buy: 'approved' },
        workflows: [{ steps: [{ request: 'GET /products' }] }],
      });
    });
    tab.document.redo();
    await until(() => {
      expect(JSON.stringify(stepOnDisk())).toContain('GET /b');
      expect(tab.last('file')?.approvals).toEqual({ buy: 'approved' });
    });
  });

  it('does not save an undo to a text that was never in the file', async () => {
    const tab = await openTab(fileText([buy]));
    tab.document.type(fileText([{ ...buy, title: 'Typed 1' }]));
    tab.document.type(fileText([{ ...buy, title: 'Typed 2' }]));
    tab.document.undo();
    await until(() => {
      expect(tab.last('file')).toMatchObject({ workflows: [{ title: 'Typed 1' }] });
    });
    expect(disk()).toBe(fileText([buy]));
  });
});

describe('undo and redo in the tab', () => {
  it('does not save a redo of a text that the user typed and never saved', async () => {
    const tab = await openTab(fileText([buy]));
    const typed = fileText([{ ...buy, title: 'Typed' }]);
    tab.document.type(typed);
    tab.document.undo();
    await until(() => {
      expect(tab.last('file')).toMatchObject({ workflows: [{ title: 'Buy' }] });
    });
    tab.document.redo();
    await until(() => {
      expect(tab.last('file')).toMatchObject({
        readOnly: 'typing',
        workflows: [{ title: 'Typed' }],
      });
    });
    expect(disk()).toBe(fileText([buy]));
  });

  it('saves an undo and a redo over the step of a formatter', async () => {
    const flat = (text: string): string => JSON.stringify(JSON.parse(text));
    writeFileSync(at('shop-api.yaml'), SPEC);
    const tab = await openTab(fileText([buy]));
    host.save.mockImplementation((document) => {
      if (flat(document.getText()) !== document.getText()) {
        document.type(flat(document.getText()));
      }
      return Promise.resolve(true);
    });
    host.progress.executeCommand.mockImplementation(async (command: unknown) => {
      if (command === 'undo' || command === 'redo') {
        tab.document[command]();
      }
      if (command === 'workbench.action.files.saveWithoutFormatting') {
        host.save.mockResolvedValueOnce(true);
        await tab.document.save();
      }
    });
    await apply(tab, texts({ title: 'New' }), revisionsOf(tab).steps['load']);
    const changed = disk();
    expect(changed).toBe(flat(changed));
    for (let round = 0; round < 2; round++) {
      tab.document.undo();
      await until(() => {
        expect(disk()).toBe(fileText([buy]));
        expect(tab.document.isDirty).toBe(false);
      });
      tab.document.redo();
      await until(() => {
        expect(disk()).toBe(changed);
        expect(tab.document.isDirty).toBe(false);
      });
    }
  });
});

describe('fields', () => {
  const workflow: Workflow = {
    ...buy,
    fields: [
      { name: 'user', type: 'text', description: 'Who buys', default: 'me' },
      { name: 'note', type: 'file', default: './note.txt' },
      { name: 'REGION', type: 'env', default: 'eu' },
    ],
    steps: [
      requestStep(
        'load',
        'POST https://api.shop.test/${user}\nX-Region: ${REGION:env}\n\n${note:file}',
      ),
    ],
  };

  it('uses the default until the user types a value', async () => {
    writeFileSync(at('note.txt'), 'hello');
    const tab = await openTab(fileText([workflow]));
    expect(fieldOf(tab, 'user')).toMatchObject({
      value: 'me',
      usedDefault: true,
      description: 'Who buys',
    });
    expect(fieldOf(tab, 'note')).toMatchObject({ status: 'ok', path: './note.txt', fixed: false });
    // The value of a variable is never shown, also not a default.
    expect(fieldOf(tab, 'REGION')).toMatchObject({ value: '', status: 'ok' });
    await runNow(tab);
    const request = mocks.send.mock.calls[0]?.[0] as ApiRequest;
    expect(request.url).toBe('https://api.shop.test/me');
    expect(new TextDecoder().decode(request.body)).toBe('hello');
    expect(request.headers).toContainEqual(['X-Region', 'eu']);

    tab.send({ type: 'setValue', name: 'user', value: 'you' });
    await until(() => {
      expect(fieldOf(tab, 'user')?.value).toBe('you');
    });
    expect(fieldOf(tab, 'user')).not.toHaveProperty('usedDefault');
  });

  it('lets the user choose a file', async () => {
    writeFileSync(at('other.txt'), 'other');
    ui.openDialog.mockResolvedValue([uriOf(at('other.txt'))]);
    const tab = await openTab(fileText([workflow]));
    tab.send({ type: 'choosePath', name: 'note' });
    await until(() => {
      expect(fieldOf(tab, 'note')).toMatchObject({ path: './other.txt', status: 'ok' });
    });
  });

  it('stores secrets for the workflow file, and copies only the one that the user clicked', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    const apiKey = uriOf(at('shop-api.yaml')).toString();
    await parts.secrets.set(apiKey, 'token', SECRET);
    await parts.secrets.set(apiKey, 'other', 'other-secret');
    const two = withToken.steps[0]?.type === 'request' ? withToken.steps[0].request : '';
    const tab = await openTab(
      fileText([{ ...buy, steps: [requestStep('load', two + '\nX-Other: ${other:secret}')] }]),
    );
    expect(fieldOf(tab, 'token')).toMatchObject({ status: 'empty', sameSecret: 'shop-api.yaml' });
    tab.send({ type: 'useSecret', name: 'token' });
    await until(() => {
      expect(fieldOf(tab, 'token')).toMatchObject({ status: 'ok', value: '' });
    });
    expect(fieldOf(tab, 'token')).not.toHaveProperty('sameSecret');
    expect(fieldOf(tab, 'other')).toMatchObject({ status: 'empty' });
    const own = tab.document.uri.toString();
    expect(await parts.secrets.get(own, 'token')).toBe(SECRET);
    expect(await parts.secrets.get(own, 'other')).toBeUndefined();
    await setValue(tab, 'other', 'typed-secret');
    expect(await parts.secrets.get(own, 'other')).toBe('typed-secret');
    expect(await parts.secrets.get(apiKey, 'other')).toBe('other-secret');
    expect(JSON.stringify(tab.posted)).not.toMatch(/top-secret|other-secret|typed-secret/);
    expect(JSON.stringify([...state.data])).not.toMatch(/top-secret|typed-secret/);
  });
});

describe('run', () => {
  beforeEach(() => {
    writeFileSync(at('shop-api.yaml'), SPEC);
  });

  it('stores the run and shows it, without the secret', async () => {
    mocks.send.mockResolvedValue(responseOf(`{"token":"${SECRET}","id":1}`));
    const tab = await openTab(fileText([withToken]));
    await setValue(tab, 'token', SECRET);
    await runNow(tab);
    expect(messages()).toContain('Send ${token:secret} to https://api.shop.test?');
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      headers: [['Authorization', `Bearer ${SECRET}`]],
    });
    const run = tab.last('run');
    expect(run).toMatchObject({
      line: { workflow: 'buy', state: 'passed' },
      workflow: withToken,
      steps: [
        {
          id: 'load',
          state: 'passed',
          status: 200,
          head: expect.stringContaining('200 OK') as string,
          body: { kind: 'json', pretty: expect.stringContaining('"id": 1') as string },
          bodyEnding: '.json',
        },
      ],
    });
    expect(run?.steps[0]).not.toHaveProperty('response');
    expect(tab.last('runs')?.lines).toEqual([run?.line]);
    expect(await storedRuns()).toEqual([run?.line]);
    expect(count(tab, 'running')).toBeGreaterThan(1);
    // The view can load the file again after the review, so "idle" is not always the last message.
    const states = tab.posted.filter(({ type }) => type === 'running' || type === 'idle');
    expect(states.at(-1)).toEqual({ type: 'idle' });
    expect(JSON.stringify(tab.posted)).not.toContain(SECRET);
  });

  it('sends each body only once while it runs, and all of it to a new page', async () => {
    let end = (): void => undefined;
    mocks.send.mockResolvedValueOnce(responseOf('{"id":1}')).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          end = () => {
            resolve(responseOf('{}'));
          };
        }),
    );
    const tab = await openTab(
      fileText([{ ...buy, steps: [...buy.steps, requestStep('b', 'GET /b')] }]),
    );
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(2);
    });
    const bodies = (): number =>
      tab.posted.filter((item) => item.type === 'running' && item.steps[0]?.body).length;
    expect(bodies()).toBe(1);
    expect(tab.last('running')).toMatchObject({
      workflow: 'buy',
      current: 'b',
      steps: [{ status: 200 }, { id: 'b' }],
    });
    tab.send({ type: 'ready' });
    await until(() => {
      expect(bodies()).toBe(2);
    });
    end();
    await until(() => {
      expect(tab.last('idle')).toBeDefined();
    });
  });

  it('does nothing without trust', async () => {
    host.progress.trusted = false;
    const tab = await openTab(fileText([buy]));
    await runNow(tab);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(showReview).not.toHaveBeenCalled();
    expect(tab.last('run')).toBeUndefined();
  });

  it('stops with the problem of a field', async () => {
    const steps = [requestStep('load', 'GET /products\nX-A: ${a}\nX-B: ${a:secret}')];
    const tab = await openTab(fileText([{ ...buy, steps }]));
    await runNow(tab);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(tab.last('fields')?.problems).toMatchObject([{ step: 'load', line: 3 }]);
    expect(messages().at(-1)).toMatch(/^Step "load", line 3: /);
    expect(await storedRuns()).toEqual([]);
  });

  it('stops without a server, and says what to add', async () => {
    rmSync(at('shop-api.yaml'));
    const tab = await openTab(fileText([buy]));
    await runNow(tab);
    expect(showReview).not.toHaveBeenCalled();
    expect(messages().at(-1)).toContain('"server"');
  });

  it('stops for a value of an .env file without an OpenAPI file', async () => {
    rmSync(at('shop-api.yaml'));
    writeFileSync(at('.env'), 'KEY=value-of-env\n');
    const steps = [requestStep('load', 'GET https://api.shop.test/\nX-Key: ${KEY:dotenv}')];
    const tab = await openTab(fileText([{ ...buy, steps }]));
    expect(fieldOf(tab, 'KEY')?.status).toBe('error');
    await runNow(tab);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(messages().at(-1)).toContain('"openapi"');
  });

  it('stops for empty fields, and goes on when the user says so', async () => {
    const steps = [requestStep('load', 'GET /products?q=${query}')];
    const tab = await openTab(fileText([{ ...buy, steps }]));
    await runNow(tab);
    expect(tab.last('emptyFields')).toEqual({ type: 'emptyFields', names: ['query'] });
    expect(mocks.send).not.toHaveBeenCalled();
    await runNow(tab, { allowEmpty: true });
    expect(sentUrls()).toEqual(['https://api.shop.test/products?q=']);
  });

  it('opens the review for a workflow that is not approved, and does not run it after a No', async () => {
    showReview.mockResolvedValue('cancelled');
    const tab = await openTab(fileText([buy]));
    await runNow(tab);
    expect(showReview.mock.calls[0]?.[0]).toMatchObject({
      state: 'new',
      workflow: buy,
      hosts: ['https://api.shop.test'],
      server: 'https://api.shop.test',
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(await storedRuns()).toEqual([]);
  });

  it('does not run a workflow that changes during its review', async () => {
    showReview.mockImplementation(async (request) => {
      await approve(request);
      writeFileSync(
        at('shop-api.http-workflows'),
        fileText([{ ...buy, steps: [requestStep('load', 'DELETE /all')] }]),
      );
      host.documents.clear();
      return 'approved';
    });
    const tab = await openTab(fileText([buy]));
    await runNow(tab);
    expect(showReview).toHaveBeenCalledTimes(1);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('runs the same workflow only once at a time, also in two tabs', async () => {
    let end = (): void => undefined;
    mocks.send.mockImplementation(
      () =>
        new Promise((resolve) => {
          end = () => {
            resolve(responseOf('{}'));
          };
        }),
    );
    const tab = await openTab(fileText([buy]));
    const other = await openTab(fileText([buy]));
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    await runNow(other);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    end();
    await until(() => {
      expect(tab.last('run')).toBeDefined();
    });
    expect(await storedRuns()).toHaveLength(1);
  });

  it('opens only one review of a workflow at a time, also in two tabs', async () => {
    let decide = (): void => undefined;
    showReview.mockImplementation(
      () =>
        new Promise((resolve) => {
          decide = () => {
            resolve('cancelled');
          };
        }),
    );
    const tab = await openTab(fileText([buy]));
    const other = await openTab(fileText([buy]));
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    await until(() => {
      expect(showReview).toHaveBeenCalledTimes(1);
    });
    await runNow(other);
    expect(messages().at(-1)).toBe('This workflow already runs in another tab.');
    expect(showReview).toHaveBeenCalledTimes(1);
    decide();
    await until(() => {
      expect(tab.last('idle')).toBeDefined();
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('says that another workflow of the tab still runs', async () => {
    let end = (): void => undefined;
    mocks.send.mockImplementation(
      () =>
        new Promise((resolve) => {
          end = () => {
            resolve(responseOf('{}'));
          };
        }),
    );
    const tab = await openTab(fileText([buy, { ...buy, id: 'other' }]));
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    const before = messages().length;
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    tab.send({ type: 'run', workflow: 'other', allowEmpty: false });
    await until(() => {
      expect(messages().slice(before)).toEqual([
        'Another workflow is running. Wait for its end, or cancel it.',
      ]);
    });
    expect(tab.last('running')?.workflow).toBe('buy');
    end();
    await until(() => {
      expect(tab.last('run')).toBeDefined();
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('keeps the workflow of its start when the file changes', async () => {
    const steps = [...buy.steps, requestStep('second', 'GET /second')];
    mocks.send.mockImplementationOnce(async () => {
      writeFileSync(at('shop-api.http-workflows'), disk().replace('GET /second', 'GET /changed'));
      await tab.document.reload();
      return responseOf('{}');
    });
    const tab = await openTab(fileText([{ ...buy, steps }]));
    await runNow(tab);
    expect(sentUrls()).toEqual(['https://api.shop.test/products', 'https://api.shop.test/second']);
    expect(tab.last('run')?.workflow.steps).toEqual(steps);
    await until(() => {
      expect(tab.last('file')?.approvals).toEqual({ buy: 'changed' });
    });
  });

  it('cancels the run when the user says so, and when the tab is closed', async () => {
    mocks.send.mockImplementation(
      (_request, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    tab.send({ type: 'cancel' });
    await until(() => {
      expect(tab.last('run')?.line.state).toBe('cancelled');
    });
    tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(2);
    });
    tab.close();
    await vi.waitFor(async () => {
      expect((await storedRuns()).map((line) => line.state)).toEqual(['cancelled', 'cancelled']);
    });
  });

  it('gives a script to the Worker of the extension', async () => {
    const script = {
      id: 'check',
      type: 'script' as const,
      language: 'python' as const,
      script: 'x',
    };
    mocks.script.mockResolvedValue({ ok: true, value: { ok: true } });
    const tab = await openTab(fileText([{ ...buy, steps: [script] }]));
    await runNow(tab, { upTo: 'check' });
    // Like VS Code, `fsPath` has a small drive letter on Windows.
    expect(mocks.script.mock.calls[0]?.[0]).toBe(
      uriOf(folders.root, 'dist', 'scriptWorker.mjs').fsPath,
    );
    expect(tab.last('run')?.steps).toMatchObject([{ id: 'check', result: { ok: true } }]);
  });

  it('shows a run that cannot be stored', async () => {
    vi.spyOn(parts.runs, 'add').mockRejectedValue(new Error('too big'));
    const tab = await openTab(fileText([buy]));
    await runNow(tab);
    expect(messages().at(-1)).toContain('too big');
    expect(tab.last('run')).toMatchObject({
      line: { id: '', state: 'passed' },
      steps: [{ status: 200 }],
    });
    const before = count(tab, 'run');
    tab.send({ type: 'ready' });
    await until(() => {
      expect(count(tab, 'run')).toBe(before + 1);
    });
  });
});

describe('stored runs', () => {
  it('protects the OpenAPI files beside a file that is broken from the start', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    const first = await openTab(fileText([buy]));
    await runNow(first);
    const id = first.last('run')?.line.id ?? '';
    first.close();

    const tab = await openTab('{');
    expect(tab.last('broken')).toBeDefined();
    for (const name of ['shop-api.yaml', 'shop-api.yml', 'Shop-API.json']) {
      const before = messages().length;
      api.saveDialog.mockResolvedValue(uriOf(at(name)));
      tab.send({ type: 'saveResponse', id, step: 'load', choice: 'body' });
      await until(() => {
        expect(messages().length).toBe(before + 1);
      });
      expect(messages().at(-1)).toContain('This file belongs to the workflows.');
    }
    expect(disk('shop-api.yaml')).toBe(SPEC);
    expect(existsSync(at('shop-api.yml'))).toBe(false);
    expect(existsSync(at('Shop-API.json'))).toBe(false);
  });

  it('opens, saves and deletes them', async () => {
    writeFileSync(at('shop-api.yaml'), SPEC);
    const tab = await openTab(fileText([buy]));
    await runNow(tab);
    const id = tab.last('run')?.line.id ?? '';

    api.saveDialog.mockResolvedValue(uriOf(at('run.json')));
    tab.send({ type: 'saveRun', id });
    await until(() => {
      expect(JSON.parse(disk('run.json'))).toMatchObject({
        id,
        steps: [{ response: { body: { id: 1 } } }],
      });
    });
    api.saveDialog.mockResolvedValue(uriOf(at('body.json')));
    tab.send({ type: 'saveResponse', id, step: 'load', choice: 'body' });
    await until(() => {
      expect(disk('body.json')).toBe('{"id":1}');
    });
    tab.send({ type: 'openResponse', id, step: 'load' });
    await until(() => {
      expect(api.untitled).toHaveBeenCalledWith({ content: '{\n  "id": 1\n}', language: 'json' });
    });
    // Never over the files that belong to the workflows.
    for (const name of ['shop-api.http-workflows', 'shop-api.yaml']) {
      const before = messages().length;
      api.saveDialog.mockResolvedValue(uriOf(at(name)));
      tab.send({ type: 'saveResponse', id, step: 'load', choice: 'body' });
      await until(() => {
        expect(messages().length).toBe(before + 1);
      });
    }
    expect(disk()).toBe(fileText([buy]));
    expect(disk('shop-api.yaml')).toBe(SPEC);

    // Also when the file is broken by then: the last known OpenAPI file counts.
    const good = disk();
    writeFileSync(at('shop-api.http-workflows'), '{');
    await tab.document.reload();
    await until(() => {
      expect(tab.last('broken')).toBeDefined();
    });
    const count2 = messages().length;
    api.saveDialog.mockResolvedValue(uriOf(at('shop-api.yaml')));
    tab.send({ type: 'saveResponse', id, step: 'load', choice: 'body' });
    await until(() => {
      expect(messages().length).toBe(count2 + 1);
    });
    expect(disk('shop-api.yaml')).toBe(SPEC);
    writeFileSync(at('shop-api.http-workflows'), good);
    await tab.document.reload();

    const before = count(tab, 'run');
    tab.send({ type: 'openRun', id });
    await until(() => {
      expect(count(tab, 'run')).toBe(before + 1);
    });
    tab.send({ type: 'deleteRun', id });
    await until(() => {
      expect(tab.last('runs')?.lines).toEqual([]);
    });
    await runNow(tab);
    tab.send({ type: 'clearRuns' });
    await until(() => {
      expect(tab.last('runs')?.lines).toEqual([]);
    });
    expect(await storedRuns()).toEqual([]);
  });
});

describe('stored runs of an agent', () => {
  it('deletes the copy for the agent together with the run of the user', async () => {
    const key = await fileKey(uriOf(at('shop-api.http-workflows')) as never);
    const tab = await openTab(fileText([buy], { server: 'https://api.shop.test' }));
    const add = async (): Promise<string> => {
      const { run } = (await executeRun(
        parts,
        tab.document.uri as never,
        {
          input: {
            ...{ workflow: buy, hosts: [], values: {}, uploads: new Map() },
            fields: fieldsOfWorkflow(buy, undefined),
          },
          environment: undefined,
        },
        { agent: 'pi', signal: new AbortController().signal, progress: () => undefined },
      )) as FinishedRun;
      return run.id;
    };
    const first = await add();
    await add();
    await add();
    expect(await parts.agentRuns.list(key)).toHaveLength(3);
    tab.send({ type: 'deleteRun', id: first });
    await until(() => {
      expect(tab.last('runs')?.lines).toHaveLength(2);
    });
    expect(tab.last('runs')?.lines).toMatchObject([{ agent: 'pi' }, { agent: 'pi' }]);
    expect(await parts.agentRuns.list(key)).toHaveLength(2);

    // A run without a copy never deletes the other copies.
    await runNow(tab);
    tab.send({ type: 'deleteRun', id: tab.last('run')?.line.id ?? '' });
    await until(() => {
      expect(tab.last('runs')?.lines).toHaveLength(2);
    });
    expect(await parts.agentRuns.list(key)).toHaveLength(2);

    tab.send({ type: 'clearRuns' });
    await until(() => {
      expect(tab.last('runs')?.lines).toEqual([]);
    });
    expect(await parts.agentRuns.list(key)).toEqual([]);
  });
});

describe('commands', () => {
  it('creates a file, opens it, and never replaces one', async () => {
    host.progress.folders = [{ uri: uriOf(folders.outside), name: 'outside' }];
    ui.openDialog.mockResolvedValue([uriOf(folder)]);
    ui.inputBox.mockResolvedValue('smoke');
    await createWorkflowsFile();
    expect(JSON.parse(disk('smoke.http-workflows'))).toEqual({ version: 1, workflows: [] });
    expect(host.progress.executeCommand).toHaveBeenCalledWith(
      'vscode.openWith',
      uriOf(at('smoke.http-workflows')),
      WORKFLOWS_VIEW_TYPE,
    );
    writeFileSync(at('smoke.http-workflows'), 'mine');
    await expect(createWorkflowsFile()).rejects.toThrow('smoke.http-workflows');
    expect(disk('smoke.http-workflows')).toBe('mine');
    expect(readdirSync(folder)).toEqual(['smoke.http-workflows']);
  });

  it('checks the name', async () => {
    ui.openDialog.mockResolvedValue([uriOf(folder)]);
    for (const name of ['../up', 'a/b', 'con', ' ']) {
      ui.inputBox.mockResolvedValue(name);
      await createWorkflowsFile();
    }
    expect(readdirSync(folder)).toEqual([]);
    expect(existsSync(path.join(folder, '..', 'up.http-workflows'))).toBe(false);
  });

  it('opens the JSON of a workflows file only', async () => {
    await openWorkflowsAsJson(uriOf(at('a.http-workflows')));
    expect(host.progress.executeCommand).toHaveBeenCalledWith(
      'vscode.openWith',
      uriOf(at('a.http-workflows')),
      'default',
      1,
    );
    host.progress.executeCommand.mockClear();
    await openWorkflowsAsJson(uriOf(at('a.json')));
    expect(host.progress.executeCommand).not.toHaveBeenCalled();
  });
});
