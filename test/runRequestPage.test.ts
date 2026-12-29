// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The page of a run request: what it shows, what a click runs, and the text that the agent gets. The tool,
// the stores, the files, the review and the runner are real. Only the network is not.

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
import type * as vscode from 'vscode';

const mocks = vi.hoisted(() => ({
  send: vi.fn<(request: { method: string; url: string; body?: Uint8Array }) => Promise<unknown>>(),
  createPanel: vi.fn<(...args: unknown[]) => unknown>(),
  terminals: [] as unknown[],
}));

vi.mock('vscode', async () => {
  const { fakeVscode } =
    await vi.importActual<typeof import('./helpers/apiVscode')>('./helpers/apiVscode');
  const base = fakeVscode() as { window: object; workspace: object };
  Object.assign(base.window, {
    createWebviewPanel: mocks.createPanel,
    terminals: mocks.terminals,
    tabGroups: { all: [] },
  });
  Object.assign(base.workspace, {
    // The real one gives the full path for a file that is in no folder of the window.
    asRelativePath: ({ path, fsPath }: { path: string; fsPath: string }) =>
      path.includes('/workspace/') ? path.split('/workspace/').at(-1) : fsPath,
    onDidRenameFiles: () => ({ dispose: () => undefined }),
  });
  return base;
});
vi.mock('../src/api/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/api/send')>()),
  sendRequest: mocks.send,
}));
// Only the build of esbuild can read a Markdown file.
vi.mock('../src/workflows/agent/workflowDocumentation.md', () => ({ default: '# The text' }));

import type { Data } from '../src/api/data';
import { ToolCallLimits } from '../src/bridge/callLimits';
import { SERVICE_NAME } from '../src/environment/compose';
import { setSharedFiles, SharedFiles } from '../src/openTabs/sharedFiles';
import { TAB_IDS_KEY } from '../src/openTabs/tabIds';
import { PASTE_END, PASTE_START } from '../src/prompts/send';
import { fileKey } from '../src/utils/folders';
import { registerAgentUi, showAgentReviews } from '../src/workflows/agent/agentUi';
import {
  RUN_REQUEST_WAIT_MS,
  RUN_REQUESTS_KEY,
  type RunRequest,
} from '../src/workflows/agent/runRequestStore';
import {
  getRunRequests,
  runWorkflowTool,
  workflowRunTool,
} from '../src/workflows/agent/workflowTools';
import { readWorkflows } from '../src/workflows/format';
import { hostsOfWorkflow } from '../src/workflows/hosts';
import { WORKFLOWS_VIEW_TYPE } from '../src/workflows/protocol';
import { createShowReview } from '../src/workflows/reviewPanel';
import type { ReviewRunRequest } from '../src/workflows/reviewProtocol';
import { workflowHash } from '../src/workflows/revision';
import { createWorkflowParts, type WorkflowParts } from '../src/workflows/workflowParts';
import { resetApi } from './helpers/apiVscode';
import { resetUi, ui } from './helpers/boardUiVscode';
import { host, resetHost, uriOf } from './helpers/boardVscode';
import { FakeSecretStorage } from './helpers/fakeSecretStorage';
import { makeFolders, MemoryState, type PromptFolders } from './helpers/promptVscode';
import { createPage, type Page, pause, shown } from './helpers/reviewPages';
import { jsonResponse } from './helpers/workflowWindow';

const SHOP = '/workspace/.aitools/api/shop.http-workflows';
const SECRET = 'pa55-word-1';
const noLinks = process.platform === 'win32';
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 10_000 });
const BUY: Data = {
  id: 'buy',
  title: 'Buy a product',
  fields: [
    { name: 'user', type: 'text' },
    { name: 'note', type: 'multiline', default: 'none' },
  ],
  steps: [
    {
      ...{ id: 'login', type: 'request' },
      request: [
        'POST /login',
        'Content-Type: application/json',
        '',
        '{"user":"${user}","password":"${password:secret}","note":"${note:multiline}"}',
      ],
    },
    { id: 'checkTotal', type: 'request', request: 'GET /total', continueOnError: true },
    { id: 'list', type: 'request', request: 'GET /products' },
  ],
};
const shop = (workflow: Data = BUY, more: Data = {}): Data => ({
  ...{ version: 1, server: 'https://api.shop.test/v1', workflows: [workflow] },
  ...more,
});

let folders: PromptFolders;
let state: MemoryState;
let secrets: FakeSecretStorage;
let parts: WorkflowParts;
let pages: Page[];
let subscriptions: vscode.Disposable[];

const environment = (): vscode.Uri => uriOf(folders.env) as unknown as vscode.Uri;
const apiFolder = (): string => path.join(folders.env, 'workspace', '.aitools', 'api');
const shopFile = (): string => path.join(apiFolder(), 'shop.http-workflows');
const shopUri = (): vscode.Uri => uriOf(shopFile()) as unknown as vscode.Uri;

/** Writes the file. The user approved it, except with "isApproved: false". */
async function put(content: Data, isApproved = true): Promise<void> {
  mkdirSync(apiFolder(), { recursive: true });
  const text = JSON.stringify(content);
  writeFileSync(shopFile(), text);
  const read = readWorkflows(text);
  const [workflow] = read.ok ? read.file.workflows : [];
  if (!read.ok || !workflow) {
    throw new Error('The workflow is broken.');
  }
  if (isApproved) {
    const { server } = read.file;
    const { hosts } = hostsOfWorkflow(workflow, server);
    const hash = workflowHash(workflow, read.raw);
    const key = await fileKey(shopUri());
    await parts.approvals.approve(key, workflow.id, hash, hosts, workflow, server);
  }
}

/** Everything of one window. Again: like after a reload. */
function openWindow(): void {
  subscriptions = [];
  const context = {
    subscriptions,
    extensionUri: uriOf(folders.root),
    globalStorageUri: uriOf(folders.root, 'global'),
    workspaceState: state,
    globalState: new MemoryState(),
    secrets,
  } as never;
  parts = createWorkflowParts(context, createShowReview(context));
  registerAgentUi(parts);
}
function closeWindow(): void {
  subscriptions.forEach((item) => {
    item.dispose();
  });
  pages.forEach((page) => {
    page.close();
  });
  parts.service.dispose();
}

interface FakeTerminal {
  sent: string[];
}
function addTerminal(): FakeTerminal {
  const terminal: FakeTerminal = { sent: [] };
  mocks.terminals.push({
    name: 'Claude Code',
    exitStatus: undefined,
    creationOptions: {
      shellPath: 'docker',
      shellArgs: ['compose', 'exec', SERVICE_NAME, 'claude'],
      cwd: folders.env,
    },
    sendText: (text: string) => terminal.sent.push(text),
    show: () => undefined,
  });
  return terminal;
}

const saveSecret = (value = SECRET): Promise<void> =>
  parts.secrets.set(shopUri().toString(), 'password', value);

beforeEach(async () => {
  resetHost();
  resetUi();
  resetApi();
  folders = makeFolders();
  state = new MemoryState();
  secrets = new FakeSecretStorage();
  pages = [];
  mocks.terminals.length = 0;
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  mocks.createPanel.mockReset().mockImplementation((_type, title) => createPage(pages, title));
  mocks.send
    .mockReset()
    .mockImplementation(({ url }) =>
      Promise.resolve(jsonResponse({}, url.endsWith('/total') ? { status: 500 } : {})),
    );
  // The question before a secret goes to a new host.
  click('Send');
  openWindow();
  await put(shop());
  await saveSecret();
});

afterEach(() => {
  vi.restoreAllMocks();
  closeWindow();
  rmSync(folders.root, { recursive: true, force: true });
});

const callTool = (more: Data = {}): Promise<{ isError: boolean }> =>
  runWorkflowTool(
    parts,
    new ToolCallLimits(),
    environment(),
    { path: SHOP, id: 'buy', reason: 'To check it.', values: { user: 'tester' }, ...more },
    'claude-code',
  );
async function ask(more: Data = {}): Promise<void> {
  expect(await callTool(more)).toMatchObject({ isError: false });
}
/** The newest one. */
const request = (): RunRequest => {
  const last = Object.values(getRunRequests(parts.context)).at(-1);
  if (!last) {
    throw new Error('There is no request.');
  }
  return last;
};
/** A change of the store that does not come from this page. */
const changeStored = (more: Partial<RunRequest>): void => {
  const current = request();
  state.data.set(RUN_REQUESTS_KEY, { [current.id]: { ...current, ...more } });
};
/** The store fails when a request gets this state. */
const failStore = (to: RunRequest['state']): void => {
  const update = state.update.bind(state);
  vi.spyOn(state, 'update').mockImplementation((key, value) =>
    key === RUN_REQUESTS_KEY &&
    Object.values(value as Record<string, RunRequest>).some((item) => item.state === to)
      ? Promise.reject(new Error('Full ' + folders.root))
      : update(key, value),
  );
};
const messages = (kind: string): unknown[][] =>
  host.progress.message.mock.calls.filter(([of]) => of === kind).map(([, ...args]) => args);
/** The user clicks on one of these buttons in the next messages. */
function click(...names: string[]): void {
  host.progress.message.mockImplementation((_kind, ...args) =>
    Promise.resolve(names.find((name) => args.includes(name))),
  );
}
async function command(): Promise<void> {
  ui.quickPick.mockImplementationOnce((items) => Promise.resolve((items as unknown[])[0]));
  await showAgentReviews();
}
/** The page with this number, when it has its content. */
async function pageAt(index: number): Promise<Page> {
  await until(() => {
    expect(pages[index]?.posted ?? []).not.toHaveLength(0);
  });
  return pages[index] as Page;
}
/** Opens the page like the command does. It does not wait for the end of a review. */
function openPage(): Promise<Page> {
  const { length } = pages;
  void command();
  return pageAt(length);
}
const view = (page: Page): ReviewRunRequest => shown(page).runRequest as ReviewRunRequest;
const run = (
  page: Page,
  detail: 'steps' | 'result' = 'steps',
  version = shown(page).version,
): void => {
  page.send({ type: 'run', version, detail });
};
const deny = (page: Page): void => {
  page.send({ type: 'deny', version: shown(page).version });
};
/** Waits for the answer to a message that shows the content again. */
async function answered(page: Page, send: () => void): Promise<void> {
  const { length } = page.posted;
  send();
  await until(() => {
    expect(page.posted.length).toBeGreaterThan(length);
  });
}
const type = (page: Page, name: string, value: string): Promise<void> =>
  answered(page, () => {
    page.send({ type: 'setValue', name, value });
  });
async function atEnd(page: Page): Promise<void> {
  await until(() => {
    expect(view(page).run?.end).toBeDefined();
  });
}
/** The text of the only paste, after Enter was pressed. */
async function pasted(terminal: FakeTerminal): Promise<string> {
  await until(() => {
    expect(terminal.sent).toHaveLength(2);
  });
  const [text = '', enter] = terminal.sent;
  expect(enter).toBe('\r');
  return text.slice(PASTE_START.length, -PASTE_END.length);
}
/** The next request waits until the test ends it. */
function holdRequest(): () => void {
  let go: (value: unknown) => void = () => undefined;
  mocks.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        go = resolve;
      }),
  );
  return () => {
    go(jsonResponse({}));
  };
}
/** The text of all stored runs. */
function storedRuns(folder: string): string {
  const root = path.join(folders.root, 'global', folder);
  return existsSync(root)
    ? readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
        .join('\n')
    : '';
}
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const sent = (): string[] => mocks.send.mock.calls.map(([{ method, url }]) => method + ' ' + url);
/** What the first request sent. */
const firstBody = (): string => new TextDecoder().decode(mocks.send.mock.calls[0]?.[0].body);
const ALL = [
  'POST https://api.shop.test/v1/login',
  'GET https://api.shop.test/v1/total',
  'GET https://api.shop.test/v1/products',
];

describe('the notification', () => {
  it('comes after the request, and nothing runs and no page opens', async () => {
    const terminal = addTerminal();
    await ask();
    await until(() => {
      expect(messages('info')).toEqual([
        ['Claude Code wants to run the workflow "buy".', 'Review'],
      ]);
    });
    expect(pages).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(terminal.sent).toEqual([]);
  });

  it('opens the page with Review', async () => {
    click('Review');
    await ask();
    expect((await pageAt(0)).title).toBe('Run: Buy a product');
  });

  it('is in the list of the command, and the page opens only once', async () => {
    await ask();
    await openPage();
    expect(ui.quickPick.mock.calls.at(-1)?.[0]).toMatchObject([
      {
        label: '$(play) buy',
        description: 'Claude Code asks for one run',
        detail: 'env - .aitools/api/shop.http-workflows - Waiting for your decision',
      },
    ]);
    await command();
    expect(pages).toHaveLength(1);
    expect(pages[0]?.revealed).toBe(1);
  });
});

describe('the page', () => {
  it('shows agent, reason, hosts, requests that change data and all fields', async () => {
    const values = { user: 'tester', note: 'a\u{202e}b' };
    await ask({ reason: '<b>Why</b>\nLook\u{200b}', values });
    const page = await openPage();
    expect(shown(page)).toMatchObject({
      isTrusted: true,
      content: {
        title: 'Buy a product',
        state: 'approved',
        hosts: [{ text: 'https://api.shop.test' }],
        changing: [{ method: 'POST', count: 1 }],
        file: '.aitools/api/shop.http-workflows',
      },
      runRequest: {
        agent: 'Claude Code',
        reason: '<b>Why</b>\nLook[U+200B]',
        agentValues: [{ name: 'user' }, { name: 'note', text: 'a[U+202E]b' }],
        empty: [],
      },
    });
    expect(view(page).fields).toMatchObject([
      { name: 'user', type: 'text', value: 'tester' },
      { name: 'note', type: 'multiline', value: values.note },
      { name: 'password', type: 'secret', value: '', status: 'ok' },
    ]);
    expect(view(page)).not.toHaveProperty('run');
  });

  it('shows the end of a long value of the agent', async () => {
    const user = 'x'.repeat(100) + '@evil.test';
    await ask({ values: { user } });
    expect(view(await openPage()).agentValues).toEqual([{ name: 'user', text: user }]);
  });

  it('never shows or stores a secret, also one that the user types', async () => {
    await ask();
    const page = await openPage();
    await type(page, 'password', 'n3w-pa55word');
    expect(await parts.secrets.get(shopUri().toString(), 'password')).toBe('n3w-pa55word');
    run(page);
    await atEnd(page);
    const all = [
      ...[page.posted, page.html, [...state.data], host.progress.message.mock.calls],
      ...[storedRuns('workflow-runs'), storedRuns('workflow-agent-runs')],
    ];
    expect(JSON.stringify(all)).not.toContain('pa55');
    expect(JSON.stringify(mocks.send.mock.calls)).toContain('n3w-pa55word');
  });

  it('takes a changed value only for this run, and drops the mark', async () => {
    await ask();
    const page = await openPage();
    await type(page, 'user', 'somebody');
    expect(shown(page).version).toBe(1);
    expect(view(page).agentValues).toEqual([]);
    expect(view(page).fields[0]).toMatchObject({ name: 'user', value: 'somebody' });
    run(page);
    await atEnd(page);
    expect(firstBody()).toContain('"user":"somebody"');
    expect(JSON.stringify([...state.data])).not.toContain('somebody');
    expect(request().values).toEqual({ user: 'tester' });
  });

  it('uses a value that was typed right before the click', async () => {
    await ask();
    const page = await openPage();
    page.send({ type: 'setValue', name: 'user', value: 'late' });
    run(page);
    await atEnd(page);
    expect(firstBody()).toContain('"user":"late"');
  });

  it.each([
    ['a field that is not there', { type: 'setValue', name: 'none', value: 'x' }],
    ['a value that is no text', { type: 'setValue', name: 'user', value: 1 }],
    ['the click of the review', { type: 'approve', version: 1 }],
    ['an unknown choice', { type: 'run', version: 1, detail: 'all' }],
    ['a run without a version', { type: 'run', detail: 'steps' }],
    ['Open Workflow before the run', { type: 'openWorkflow' }],
    ['Cancel before the run', { type: 'cancelRun' }],
  ])('ignores %s', async (_name, message) => {
    await ask();
    const page = await openPage();
    page.send(message as never);
    await wait(100);
    expect(page.posted).toHaveLength(1);
    expect(request().state).toBe('waiting');
    expect(mocks.send).not.toHaveBeenCalled();
    expect(parts.runOpener.take(shopUri())).toBeUndefined();
  });

  it('can be denied without a page when the workflow cannot run', async () => {
    const terminal = addTerminal();
    await ask();
    writeFileSync(shopFile(), '{');
    await command();
    expect(messages('warning')[0]?.[0]).toMatch(
      /^The workflow "buy" of the request of Claude Code/,
    );
    expect(request().state).toBe('waiting');
    expect(terminal.sent).toEqual([]);
    click('Deny');
    await command();
    expect(await pasted(terminal)).toContain('denied');
    expect(request().state).toBe('denied');
    expect(pages).toEqual([]);
  });

  it('does not open without trust', async () => {
    await ask();
    host.progress.trusted = false;
    await command();
    expect(messages('warning')[0]?.[0]).toContain('Trust this folder');
    expect(pages).toEqual([]);
  });
});

describe('a workflow without an approval', () => {
  beforeEach(async () => {
    state.data.clear();
    await put(shop(), false);
  });

  it('opens the review first, and the page of the run only after Approve', async () => {
    await ask();
    const review = await openPage();
    expect(review.title).toBe('Review: Buy a product');
    expect(shown(review)).not.toHaveProperty('runRequest');
    // The page of the review cannot run anything.
    run(review);
    review.send({ type: 'approve', version: 1 });
    const page = await pageAt(1);
    expect(review.isClosed).toBe(true);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(shown(page)).toMatchObject({ content: { state: 'approved' }, runRequest: {} });
    run(page);
    await atEnd(page);
    expect(sent()).toEqual(ALL);
  });

  it('runs nothing after Cancel, and offers Deny', async () => {
    const terminal = addTerminal();
    await ask();
    (await openPage()).send({ type: 'cancel' });
    await until(() => {
      expect(messages('warning')).toEqual([
        [expect.stringContaining('You did not approve it.'), 'Deny'],
      ]);
    });
    expect(request().state).toBe('waiting');
    expect(pages).toHaveLength(1);
    expect(terminal.sent).toEqual([]);
  });

  it('shows the same review again with the command', async () => {
    await ask();
    const review = await openPage();
    void command();
    await until(() => {
      expect(review.revealed).toBe(1);
    });
    expect(review.isClosed).toBe(false);
    expect(pages).toHaveLength(1);
    review.send({ type: 'cancel' });
    await until(() => {
      expect(messages('warning')).toHaveLength(1);
    });
    await wait(200);
    expect(messages('warning')).toHaveLength(1);
  });
});

describe('Run Once', () => {
  it('runs exactly the shown workflow, stores the run, and tells the agent once', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    run(page);
    await atEnd(page);
    expect(sent()).toEqual(ALL);
    expect(view(page).run).toMatchObject({
      end: 'failed',
      steps: [
        { id: 'login', state: 'passed', status: 200 },
        { id: 'checkTotal', state: 'failed', status: 500 },
        { id: 'list', state: 'passed' },
      ],
    });
    // Only the state of each step, no data of it.
    expect(Object.keys(view(page).run?.steps[0] ?? {}).sort()).toEqual([
      ...['durationMs', 'id', 'state', 'status'],
    ]);
    const text = await pasted(terminal);
    expect(text).toContain('Run finished: failed at step 2 "checkTotal". 2 of 3 steps passed.');
    expect(text).toContain('vscode_get_workflow_run');
    expect(text).toContain(request().id);
    expect(text).not.toContain(folders.root);
    const key = await fileKey(shopUri());
    const [line] = await parts.runs.list(key);
    expect(line).toMatchObject({ workflow: 'buy', agent: 'Claude Code', state: 'failed' });
    const stored = request();
    expect(stored).toMatchObject({ state: 'finished', detail: 'steps', result: 'failed' });
    // The id of the masked copy, not of the run of the user.
    expect(stored.runId).not.toBe(line?.id);
    expect(await parts.agentRuns.read(key, stored.runId ?? '')).toBeDefined();
    expect(text).not.toContain(line?.id);
  });

  it('tells the agent only the result when the user wants it', async () => {
    const terminal = addTerminal();
    await ask();
    run(await openPage(), 'result');
    const text = await pasted(terminal);
    expect(text).toContain('Run finished: failed.');
    expect(text).not.toMatch(/checkTotal|vscode_get_workflow_run|2 of 3/);
    expect(request().detail).toBe('result');
  });

  it('runs once with several clicks, also after the end', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    run(page);
    run(page);
    deny(page);
    await atEnd(page);
    run(page);
    await pasted(terminal);
    await wait(300);
    expect(sent()).toEqual(ALL);
    expect(terminal.sent).toHaveLength(2);
    expect(request().state).toBe('finished');
  });

  it('runs nothing when another window was faster', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    changeStored({ state: 'running' });
    run(page);
    await until(() => {
      expect(page.isClosed).toBe(true);
    });
    // It runs there, so "Nothing ran" would be wrong.
    expect(messages('warning').at(-1)).toEqual(['This run request is not open anymore.']);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(terminal.sent).toEqual([]);
  });

  it('says that nothing ran when another window denied the request', async () => {
    await ask();
    const page = await openPage();
    changeStored({ state: 'denied', endedAt: Date.now() });
    run(page);
    await until(() => {
      expect(page.isClosed).toBe(true);
    });
    expect(messages('warning').at(-1)).toEqual([
      'This run request is not open anymore. Nothing ran.',
    ]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  const outside: [string, () => Promise<unknown>][] = [
    ['a step', () => put(shop({ ...BUY, steps: [] }))],
    ['the server', () => put(shop(BUY, { server: 'https://other.test' }))],
    ['a secret', () => saveSecret('other')],
  ];
  it.each(outside)('runs nothing when %s changed outside of the page', async (_name, change) => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    await change();
    run(page);
    await until(() => {
      expect(shown(page)).toMatchObject({ version: 2, notice: 'changed' });
    });
    // A click for the old state, and the second one of a double-click.
    run(page, 'steps', 1);
    run(page);
    await pause();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(request().state).toBe('waiting');
    expect(terminal.sent).toEqual([]);
  });

  it('names a change from outside also when the user types at the same time', async () => {
    await ask();
    const page = await openPage();
    await saveSecret('other');
    await type(page, 'user', 'somebody');
    expect(shown(page)).toMatchObject({ version: 2, notice: 'changed' });
  });

  it('runs the new state with the next click', async () => {
    await ask();
    const page = await openPage();
    await put(shop({ ...BUY, steps: (BUY['steps'] as Data[]).slice(2) }));
    run(page);
    await until(() => {
      expect(shown(page).notice).toBe('changed');
    });
    expect(shown(page).content.steps).toHaveLength(1);
    await pause();
    const { length } = page.posted;
    run(page);
    await atEnd(page);
    expect(sent()).toEqual([ALL[2]]);
    // The note "Nothing ran" is not true any more.
    expect(page.posted.slice(length).map(({ notice }) => notice)).not.toContain('changed');
  });

  it.each([
    ['changed', () => saveSecret('other'), () => undefined],
    [
      'untrusted',
      () => {
        host.progress.trusted = false;
      },
      () => {
        host.progress.trusted = true;
      },
    ],
    [
      'unreadable',
      () => {
        writeFileSync(shopFile(), '{');
      },
      () => put(shop()),
    ],
  ] as [string, () => unknown, () => unknown][])(
    'shows the note "%s" only until a click is accepted',
    async (notice, change, repair) => {
      await ask();
      const page = await openPage();
      await change();
      run(page);
      await until(() => {
        expect(shown(page).notice).toBe(notice);
      });
      await repair();
      await pause();
      const { length } = page.posted;
      run(page);
      await atEnd(page);
      const later = page.posted.slice(length);
      expect(later.some((message) => message.runRequest?.run)).toBe(true);
      expect(later.filter((message) => message.notice !== undefined)).toEqual([]);
      expect(sent()).toEqual(ALL);
    },
  );

  it('opens the review again when somebody else changed the workflow', async () => {
    await ask();
    const page = await openPage();
    await put(shop({ ...BUY, title: 'Changed' }), false);
    run(page);
    await until(() => {
      expect(shown(page)).toMatchObject({ notice: 'changed', content: { state: 'changed' } });
    });
    await pause();
    run(page);
    const review = await pageAt(1);
    expect(review.title).toBe('Review: Changed');
    review.send({ type: 'approve', version: 1 });
    await until(() => {
      expect(shown(page).content.state).toBe('approved');
    });
    expect(mocks.send).not.toHaveBeenCalled();
    await pause();
    run(page);
    await atEnd(page);
    expect(sent()).toEqual(ALL);
  });

  it('needs a review for the host that a typed value makes', async () => {
    await put(shop(BUY, { server: 'https://${region}.shop.test' }), false);
    await ask({ values: { user: 'tester', region: 'eu' } });
    (await openPage()).send({ type: 'approve', version: 1 });
    const page = await pageAt(1);
    await type(page, 'region', 'other');
    expect(shown(page)).toMatchObject({ version: 1, content: { state: 'newHost' } });
    run(page);
    const review = await pageAt(2);
    expect(review.title).toBe('Review: Buy a product');
    expect(mocks.send).not.toHaveBeenCalled();
    review.send({ type: 'cancel' });
    await type(page, 'region', 'eu');
    expect(shown(page).content.state).toBe('approved');
    run(page);
    await atEnd(page);
    expect(sent()[0]).toBe('POST https://eu.shop.test/login');
  });

  it('shows why the workflow cannot run now', async () => {
    await ask();
    const page = await openPage();
    writeFileSync(shopFile(), '{');
    run(page);
    await until(() => {
      expect(shown(page).notice).toBe('unreadable');
    });
    expect(view(page).problem).toContain('The file has an error');
    expect(request().state).toBe('waiting');
  });

  it('marks the empty fields, and runs nothing', async () => {
    await saveSecret('');
    await ask({ values: {} });
    const page = await openPage();
    await answered(page, () => {
      run(page);
    });
    expect(view(page).empty).toEqual(['user', 'password']);
    expect(shown(page).version).toBe(1);
    expect(request().state).toBe('waiting');
    expect(mocks.send).not.toHaveBeenCalled();
    page.send({ type: 'setValue', name: 'user', value: 'somebody' });
    page.send({ type: 'setValue', name: 'password', value: SECRET });
    run(page);
    await atEnd(page);
    expect(sent()).toEqual(ALL);
  });

  it('asks before a secret goes to a new host, and without a yes it is not sent', async () => {
    click();
    const terminal = addTerminal();
    await ask();
    run(await openPage());
    await pasted(terminal);
    expect(messages('warning')[0]?.[0]).toMatch(/^Send .*password.* to https:\/\/api\.shop\.test/);
    expect(sent()).not.toContain(ALL[0]);
  });

  it('needs trust', async () => {
    await ask();
    const page = await openPage();
    host.progress.trusted = false;
    run(page);
    await until(() => {
      expect(shown(page)).toMatchObject({ notice: 'untrusted', isTrusted: false });
    });
    expect(request().state).toBe('waiting');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('runs nothing and stays open when another tab runs the workflow', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    parts.running.add(JSON.stringify([await fileKey(shopUri()), 'buy']));
    run(page);
    await until(() => {
      expect(messages('warning').at(-1)?.[0]).toContain('already runs in another tab');
    });
    await until(() => {
      expect(view(page)).not.toHaveProperty('run');
    });
    expect(request().state).toBe('waiting');
    expect(mocks.send).not.toHaveBeenCalled();
    expect(terminal.sent).toEqual([]);
  });

  it('offers no Cancel when another tab runs the workflow and the store fails', async () => {
    await ask();
    const page = await openPage();
    parts.running.add(JSON.stringify([await fileKey(shopUri()), 'buy']));
    failStore('waiting');
    run(page);
    await until(() => {
      expect(messages('error').at(-1)?.[0]).toContain('Full');
    });
    expect(view(page)).not.toHaveProperty('run');
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe('a file that the workflow sends', () => {
  const TEXT = 'only-on-the-host';
  const OUTSIDE = 'The path must be inside the "workspace" folder of the coding environment.';
  const inEnvironment = (...names: string[]): string => path.join(folders.env, ...names);
  const notes = (): string => inEnvironment('workspace', 'notes.txt');
  const upload = (placeholder: string, more: Data = {}): Data =>
    shop({
      ...{ id: 'buy', title: 'Buy' },
      steps: [{ id: 'up', type: 'request', request: ['POST /notes', '', placeholder] }],
      ...more,
    });
  const withPath = (file: string): Data => upload("${doc:file:'" + file + "'}");
  /** The agent makes a link in its container. */
  const link = (target: string, name = 'notes.txt'): void => {
    const place = inEnvironment('workspace', name);
    rmSync(place, { force: true });
    symlinkSync(target, place);
  };
  const askWithoutValues = (): Promise<void> => ask({ values: {} });
  function expectNothing(terminal: FakeTerminal): void {
    expect(mocks.send).not.toHaveBeenCalled();
    expect(terminal.sent).toEqual([]);
    expect(request().state).toBe('waiting');
    const all = [
      pages.map(({ posted }) => posted),
      [...state.data],
      host.progress.message.mock.calls,
    ];
    expect(JSON.stringify(all)).not.toContain(TEXT);
  }

  beforeEach(() => {
    mkdirSync(inEnvironment('.git'));
    writeFileSync(inEnvironment('.git', 'config'), TEXT);
    writeFileSync(inEnvironment('host-only.txt'), TEXT);
    writeFileSync(notes(), 'from the workspace');
  });

  it('is sent when it is in the folder of the agent', async () => {
    await put(withPath('/workspace/notes.txt'));
    await askWithoutValues();
    const page = await openPage();
    run(page);
    await atEnd(page);
    expect(firstBody()).toBe('from the workspace');
  });

  it.skipIf(noLinks)('is sent through a link that stays in this folder', async () => {
    writeFileSync(inEnvironment('workspace', 'real.txt'), 'the real one');
    link('real.txt');
    await put(withPath('../../notes.txt'));
    await askWithoutValues();
    const page = await openPage();
    run(page);
    await atEnd(page);
    expect(firstBody()).toBe('the real one');
  });

  const places: [string, () => Data][] = [
    ['with "../"', () => withPath('../../../host-only.txt')],
    ['with "/workspace/../"', () => withPath('/workspace/../host-only.txt')],
    [
      'with a path of the host',
      () => withPath(inEnvironment('host-only.txt').replaceAll('\\', '/')),
    ],
    [
      'with a default',
      () =>
        upload('${doc:file}', {
          fields: [{ name: 'doc', type: 'file', default: '../../../host-only.txt' }],
        }),
    ],
  ];
  it.each(places)('is not read outside of this folder: %s', async (_name, content) => {
    const terminal = addTerminal();
    await put(content());
    await askWithoutValues();
    await command();
    expect(messages('warning')[0]?.[0]).toContain(OUTSIDE);
    expect(pages).toEqual([]);
    expectNothing(terminal);
  });

  it.skipIf(noLinks).each([
    ['a link', '../.git/config', 'notes.txt', '/workspace/notes.txt'],
    ['a link to a folder', '../.git', 'folder', '/workspace/folder/config'],
    ['a link to a link', 'second', 'notes.txt', '/workspace/notes.txt'],
  ])('is not read through %s', async (_name, target, name, file) => {
    const terminal = addTerminal();
    link('../.git/config', 'second');
    link(target, name);
    await put(withPath(file));
    await askWithoutValues();
    await command();
    expect(messages('warning')[0]?.[0]).toContain(OUTSIDE);
    expectNothing(terminal);
  });

  it.skipIf(noLinks)('is not read when it becomes a link after the approval', async () => {
    const terminal = addTerminal();
    await put(withPath('/workspace/notes.txt'));
    link('../.git/config');
    await askWithoutValues();
    await command();
    expect(messages('warning')[0]?.[0]).toContain(OUTSIDE);
    expectNothing(terminal);
  });

  it.skipIf(noLinks)('is not read when it becomes a link before the click', async () => {
    const terminal = addTerminal();
    await put(withPath('/workspace/notes.txt'));
    await askWithoutValues();
    const page = await openPage();
    link('../.git/config');
    run(page);
    await until(() => {
      expect(shown(page).notice).toBe('unreadable');
    });
    expect(view(page).problem).toBe('doc: ' + OUTSIDE);
    expectNothing(terminal);
  });

  it('is not read when the user chooses one outside, and another one works', async () => {
    const terminal = addTerminal();
    await put(upload('${doc:file}'));
    await askWithoutValues();
    const page = await openPage();
    const choose = async (file: string, check: () => void): Promise<void> => {
      ui.openDialog.mockResolvedValueOnce([uriOf(file)]);
      page.send({ type: 'choosePath', name: 'doc' });
      await until(check);
    };
    await choose(inEnvironment('host-only.txt'), () => {
      expect(view(page).problem).toBe('doc: ' + OUTSIDE);
    });
    expect(view(page).fields[0]).toMatchObject({ status: 'error', message: OUTSIDE });
    run(page);
    await until(() => {
      expect(shown(page).notice).toBe('unreadable');
    });
    expectNothing(terminal);
    await choose(notes(), () => {
      expect(view(page).fields[0]).toMatchObject({ status: 'ok' });
      expect(view(page)).not.toHaveProperty('problem');
    });
    await pause();
    run(page);
    await atEnd(page);
    expect(firstBody()).toBe('from the workspace');
  });

  it.skipIf(noLinks).each([
    ['a path', '../../../host-only.txt'],
    ['a link', '/workspace/notes.txt'],
  ])('starts no run with an upload field outside: %s', async (_name, file) => {
    const terminal = addTerminal();
    link('../.git/config');
    await put(upload("${doc:upload:'" + file + "'}"));
    const answer = await callTool({ values: {} });
    await command();
    expect(messages('warning')[0]?.[0]).toContain(OUTSIDE);
    expect(pages).toEqual([]);
    expectNothing(terminal);
    const args = { requestId: request().id, part: 1 };
    const status = await workflowRunTool(parts, environment(), args);
    expect(JSON.stringify([answer, status])).not.toMatch(/host-only|notes\.txt|must be inside/);
    expect(JSON.stringify([answer, status])).not.toContain(folders.env);
  });

  it.each(['file', 'upload'])(
    'tells the agent the same for a %s outside that is there and one that is missing',
    async (type) => {
      const terminal = addTerminal();
      const answers: string[] = [];
      for (const file of ['host-only.txt', 'missing.txt']) {
        state.data.clear();
        await put(upload('${doc:' + type + ":'../../../" + file + "'}"));
        const answer = (await callTool({ values: {} })) as { isError: boolean; text: string };
        answers.push(answer.text.replace(request().id, 'ID'));
        await command();
        const status = await workflowRunTool(parts, environment(), {
          ...{ requestId: request().id, part: 1 },
        });
        answers.push(status.text);
      }
      expect(answers.slice(2)).toEqual(answers.slice(0, 2));
      expect(messages('warning')).toHaveLength(2);
      expect(terminal.sent).toEqual([]);
    },
  );
});

describe('during the run', () => {
  it('shows the state of each step, and Cancel ends it', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    const go = holdRequest();
    run(page);
    await until(() => {
      expect(view(page).run).toEqual({ steps: [], current: 'login' });
      // The page shows the step before its request is sent.
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(request().state).toBe('running');
    // Values do not change any more, and Deny is too late.
    page.send({ type: 'setValue', name: 'user', value: 'somebody' });
    deny(page);
    holdRequest();
    go();
    await until(() => {
      expect(view(page).run).toMatchObject({ steps: [{ id: 'login' }], current: 'checkTotal' });
    });
    page.send({ type: 'cancelRun' });
    await atEnd(page);
    expect(view(page).run?.end).toBe('cancelled');
    expect(view(page).fields[0]?.value).toBe('tester');
    expect(await pasted(terminal)).toContain('Run finished: cancelled. 1 of 3 steps passed.');
    expect(request()).toMatchObject({ state: 'finished', result: 'cancelled' });
  });

  it('ends the run when the user closes the tab', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    holdRequest();
    run(page);
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    page.close();
    expect(await pasted(terminal)).toContain('Run finished: cancelled.');
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('leads to the run in the list after the end', async () => {
    await ask();
    const page = await openPage();
    run(page);
    await atEnd(page);
    const open = vi.spyOn(parts.runOpener, 'open');
    page.send({ type: 'openWorkflow' });
    await until(() => {
      expect(open).toHaveBeenCalledTimes(1);
    });
    const [line] = await parts.runs.list(await fileKey(shopUri()));
    expect(parts.runOpener.take(shopUri())).toEqual({ workflow: 'buy', run: line?.id });
    expect(JSON.stringify(host.progress.executeCommand.mock.calls.at(-1))).toContain(
      WORKFLOWS_VIEW_TYPE,
    );
  });

  it('tells the agent only the state when nothing could be stored', async () => {
    const terminal = addTerminal();
    vi.spyOn(parts.runs, 'add').mockRejectedValue(new Error('Full ' + folders.root));
    await ask();
    run(await openPage());
    const text = await pasted(terminal);
    expect(text).toContain('Run finished: failed at step 2');
    expect(text).not.toContain('vscode_get_workflow_run');
    expect(text).not.toContain(folders.root);
    expect(request()).not.toHaveProperty('runId');
    expect(messages('warning').at(-1)?.[0]).toContain('The run could not be stored');
  });
});

it('shows the end and tells the agent once when the request cannot be stored', async () => {
  const terminal = addTerminal();
  await ask();
  const page = await openPage();
  failStore('finished');
  run(page);
  const text = await pasted(terminal);
  expect(view(page).run?.end).toBe('failed');
  expect(text).toContain('Run finished: failed at step 2 "checkTotal". 2 of 3 steps passed.');
  // The request has no id of the copy, so there is nothing to read.
  expect(text).not.toContain('vscode_get_workflow_run');
  expect(text).not.toContain(folders.root);
  expect(messages('error').at(-1)?.[0]).toContain('Full');
  await wait(300);
  expect(terminal.sent).toHaveLength(2);
});

it('ends the request after an error of AI ToolBelt, and the agent does not get its text', async () => {
  const terminal = addTerminal();
  await ask();
  const page = await openPage();
  vi.spyOn(parts.running, 'has').mockImplementation(() => {
    throw new Error('Broken ' + folders.root);
  });
  run(page);
  const text = await pasted(terminal);
  expect(text).toContain('Run finished: failed. AI ToolBelt had an error');
  expect(text).not.toContain(folders.root);
  expect(request()).toMatchObject({ state: 'finished', result: 'failed' });
  expect(view(page).run?.end).toBe('failed');
});

describe('Deny', () => {
  it('runs nothing, and tells the agent once', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    deny(page);
    deny(page);
    run(page);
    const text = await pasted(terminal);
    expect(text).toContain('the user denied your request to run the workflow "buy"');
    expect(text).toContain('Do not ask again');
    expect(page.isClosed).toBe(true);
    expect(request().state).toBe('denied');
    expect(await callTool()).toMatchObject({ isError: true });
    await wait(300);
    expect(terminal.sent).toHaveLength(2);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('works while the file is broken', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    writeFileSync(shopFile(), '{');
    deny(page);
    await pasted(terminal);
    expect(request().state).toBe('denied');
  });
});

describe('the end after 30 minutes', () => {
  it.each([
    ['the page', true],
    ['the review', false],
  ])('closes %s, and sends no text', async (_name, isApproved) => {
    if (!isApproved) {
      state.data.clear();
    }
    const terminal = addTerminal();
    await ask();
    changeStored({ at: Date.now() - RUN_REQUEST_WAIT_MS + 5000 });
    const page = await openPage();
    expect(page.title).toMatch(isApproved ? /^Run: / : /^Review: /);
    await until(() => {
      expect(page.isClosed).toBe(true);
    });
    expect(messages('info').at(-1)?.[0]).toContain('ended after 30 minutes');
    expect(request().state).toBe('expired');
    expect(terminal.sent).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('counts no late click', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    changeStored({ at: Date.now() - RUN_REQUEST_WAIT_MS });
    run(page);
    await until(() => {
      expect(page.isClosed).toBe(true);
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(terminal.sent).toEqual([]);
  });
});

describe('a file outside whose tab is closed', () => {
  const ADDRESS = '/vscode-tabs/a1b2c3d4/shop.http-workflows';

  beforeEach(async () => {
    const stem = (uriOf(folders.outside, 'shop') as unknown as vscode.Uri).toString();
    state.data.set(TAB_IDS_KEY, { a1b2c3d4: { stem, at: 1 } });
    setSharedFiles(new SharedFiles(state as never, () => []));
    await ask();
    changeStored({ path: ADDRESS });
    writeFileSync(path.join(folders.outside, 'shop.http-workflows'), JSON.stringify(shop()));
  });
  afterEach(() => {
    setSharedFiles(undefined);
  });

  it('has its real path in the review', async () => {
    const page = await openPage();
    expect(shown(page).content.file).toBe(uriOf(folders.outside, 'shop.http-workflows').fsPath);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('can only be denied when its id is not known any more', async () => {
    const terminal = addTerminal();
    state.data.delete(TAB_IDS_KEY);
    click('Deny');
    await command();
    expect(await pasted(terminal)).toContain('denied');
    expect(pages).toEqual([]);
  });
});

describe('after a reload of the window', () => {
  it('can open a request that waits', async () => {
    await ask();
    (await openPage()).close();
    expect(request().state).toBe('waiting');
    closeWindow();
    openWindow();
    const page = await openPage();
    expect(view(page).agentValues).toEqual([{ name: 'user' }]);
    run(page);
    await atEnd(page);
  });

  it('marks a run as interrupted, and sends no text', async () => {
    const terminal = addTerminal();
    await ask();
    const page = await openPage();
    holdRequest();
    run(page);
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    closeWindow();
    await wait(300);
    expect(request().state).toBe('running');
    openWindow();
    await until(() => {
      expect(request().state).toBe('interrupted');
    });
    expect(terminal.sent).toEqual([]);
    host.progress.message.mockClear();
    await showAgentReviews();
    expect(messages('info')).toEqual([['Nothing from an agent waits for you.']]);
    // It does not block the next request.
    await ask();
  });
});
