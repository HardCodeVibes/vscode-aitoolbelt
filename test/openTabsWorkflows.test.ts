// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Workflow files that agents use because of an open tab: reading, suggestions and runs. The tools, the
// stores, the files, the pages and the runner are real. Only the network is not.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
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
    await vi.importActual<typeof import('./helpers/tabsVscode')>('./helpers/tabsVscode');
  const base = fakeVscode() as { window: object; workspace: object };
  Object.assign(base.window, {
    createWebviewPanel: mocks.createPanel,
    terminals: mocks.terminals,
  });
  Object.assign(base.workspace, { asRelativePath: (uri: { path: string }) => uri.path });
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
import type { CallResponse } from '../src/bridge/protocol';
import { SERVICE_NAME } from '../src/environment/compose';
import { closedTabText, setSharedFiles, SharedFiles } from '../src/openTabs/sharedFiles';
import { MAX_TAB_IDS } from '../src/openTabs/tabIds';
import { registerAgentUi, showAgentReviews } from '../src/workflows/agent/agentUi';
import { GET_RUN_FAILED_TEXT, noWorkflowsText } from '../src/workflows/agent/toolTexts';
import { agentPlaceOf } from '../src/workflows/agent/workflowFiles';
import {
  getRunRequests,
  getSuggestions,
  runWorkflowTool,
  submitWorkflowTool,
  workflowRunTool,
  workflowsTool,
} from '../src/workflows/agent/workflowTools';
import { readWorkflows } from '../src/workflows/format';
import { hostsOfWorkflow } from '../src/workflows/hosts';
import { createShowReview } from '../src/workflows/reviewPanel';
import { workflowHash } from '../src/workflows/revision';
import { createWorkflowParts, type WorkflowParts } from '../src/workflows/workflowParts';
import { fileKey } from '../src/utils/folders';
import { ui } from './helpers/boardUiVscode';
import { host, uriOf } from './helpers/boardVscode';
import { FakeSecretStorage } from './helpers/fakeSecretStorage';
import { makeFolders, MemoryState, type PromptFolders } from './helpers/promptVscode';
import { createPage, type Page, shown } from './helpers/reviewPages';
import { closeTab, openTab, resetTabs, settings, tabEvents } from './helpers/tabsVscode';
import { jsonResponse } from './helpers/workflowWindow';

const noLinks = process.platform === 'win32';
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 10_000 });
const API =
  'openapi: 3.1.0\ninfo: { title: Shop }\nservers: [{ url: https://api.shop.test }]\npaths: {}\n';
const workflow: Data = {
  id: 'list',
  title: 'List the products',
  steps: [{ id: 'load', type: 'request', request: 'GET /products' }],
};
const fileOf = (item: Data = workflow, more: Data = {}): Data => ({
  ...{ version: 1, workflows: [item] },
  ...more,
});

let folders: PromptFolders;
let outsideFolder: string;
let outsideApi: vscode.Uri;
let outsideWorkflows: vscode.Uri;
let environment: vscode.Uri;
let state: MemoryState;
let shared: SharedFiles;
let parts: WorkflowParts;
let subscriptions: vscode.Disposable[];
let pages: Page[];
/** What the agent got: answers of tools, and texts in its terminal. */
let forAgent: string[];
let apiAddress: string;
let workflowsAddress: string;

const uri = (...names: [string, ...string[]]): vscode.Uri => uriOf(...names) as never;
const inWorkspace = (...names: string[]): vscode.Uri => uri(folders.env, 'workspace', ...names);
function put(file: vscode.Uri, content: unknown): void {
  mkdirSync(path.dirname(file.fsPath), { recursive: true });
  writeFileSync(file.fsPath, typeof content === 'string' ? content : JSON.stringify(content));
}
const addressOf = async (file: vscode.Uri): Promise<string> =>
  (await shared.addressOf(environment, file)) ?? '';

beforeEach(async () => {
  resetTabs();
  folders = makeFolders();
  outsideFolder = path.join(folders.outside, 'docs');
  outsideApi = uri(outsideFolder, 'shop.yaml');
  outsideWorkflows = uri(outsideFolder, 'shop.http-workflows');
  environment = uri(folders.env);
  put(outsideApi, API);
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  state = new MemoryState();
  subscriptions = [];
  pages = [];
  forAgent = [];
  mocks.terminals.length = 0;
  mocks.terminals.push({
    name: 'Claude Code',
    exitStatus: undefined,
    creationOptions: {
      shellPath: 'docker',
      shellArgs: ['compose', 'exec', SERVICE_NAME, 'claude'],
      cwd: folders.env,
    },
    sendText: (text: string) => forAgent.push(text),
    show: () => undefined,
  });
  mocks.createPanel.mockReset().mockImplementation((_type, title) => createPage(pages, title));
  mocks.send.mockReset().mockImplementation(() => Promise.resolve(jsonResponse({})));
  const context = {
    subscriptions,
    extensionUri: uriOf(folders.root),
    globalStorageUri: uriOf(folders.root, 'global'),
    workspaceState: state,
    globalState: new MemoryState(),
    secrets: new FakeSecretStorage(),
  } as never;
  parts = createWorkflowParts(context, createShowReview(context));
  registerAgentUi(parts);
  // Like extension.ts.
  shared = new SharedFiles(state as never, () =>
    [...Object.values(getSuggestions(context)), ...Object.values(getRunRequests(context))].map(
      (item) => item.path,
    ),
  );
  setSharedFiles(shared);
  openTab(outsideApi, { viewType: 'aitoolbelt.apiClient' });
  apiAddress = await addressOf(outsideApi);
  workflowsAddress = apiAddress.replace('.yaml', '.http-workflows');
  expect(workflowsAddress).toMatch(/^[/]vscode-tabs[/][0-9a-f]{8}[/]shop[.]http-workflows$/);
});

afterEach(() => {
  // Each test: nothing that the agent got has a path of the host.
  expect(forAgent.join('\n').toLowerCase()).not.toContain(folders.root.toLowerCase());
  vi.restoreAllMocks();
  pages.forEach((page) => {
    page.close();
  });
  subscriptions.forEach((item) => {
    item.dispose();
  });
  shared.dispose();
  setSharedFiles(undefined);
  parts.service.dispose();
  rmSync(folders.root, { recursive: true, force: true });
});

async function answer(call: Promise<CallResponse>): Promise<CallResponse> {
  const result = await call;
  forAgent.push(result.text);
  return result;
}
const get = (args: { path?: string; id?: string } = {}): Promise<CallResponse> =>
  answer(workflowsTool(parts, environment, args));
const submit = (args: Data, from = environment): Promise<CallResponse> =>
  answer(submitWorkflowTool(parts, new ToolCallLimits(), from, args, 'claude-code'));
const askRun = (args: Data = {}): Promise<CallResponse> =>
  answer(
    runWorkflowTool(
      parts,
      new ToolCallLimits(),
      environment,
      { path: workflowsAddress, id: 'list', reason: 'To check it.', ...args },
      'claude-code',
    ),
  );
const readRun = (requestId: string): Promise<CallResponse> =>
  answer(workflowRunTool(parts, environment, { requestId, part: 1 }));
const suggestions = () => Object.values(getSuggestions(parts.context));
const requests = () => Object.values(getRunRequests(parts.context));

/** The user opens what waits for them, and the page has its content. */
async function openPage(): Promise<Page> {
  ui.quickPick.mockImplementationOnce((items) => Promise.resolve((items as unknown[])[0]));
  const { length } = pages;
  await showAgentReviews();
  await until(() => {
    expect(pages[length]?.posted ?? []).not.toHaveLength(0);
  });
  return pages[length] as Page;
}
async function clickSave(page?: Page): Promise<void> {
  const target = page ?? (await openPage());
  const { version } = shown(target);
  target.send({ type: 'decide', version, decision: 'save', comment: '', stepComments: [] });
  await until(() => {
    expect(suggestions()[0]?.state).toBe('saved');
  });
}
async function clickRun(page: Page): Promise<void> {
  page.send({ type: 'run', version: shown(page).version, detail: 'steps' });
  await until(() => {
    expect(requests()[0]?.state).toBe('finished');
    // The text and Enter.
    expect(forAgent.at(-1)).toBe('\r');
  });
}
const warnings = (): string[] =>
  host.progress.message.mock.calls.flatMap(([kind, text]) =>
    kind === 'warning' ? [String(text)] : [],
  );
/** Writes the file with one workflow that the user approved. */
async function putApproved(file: vscode.Uri, content: Data, server: string): Promise<void> {
  put(file, content);
  const read = readWorkflows(JSON.stringify(content));
  const [item] = read.ok ? read.file.workflows : [];
  if (!read.ok || !item) {
    throw new Error('The workflow is broken.');
  }
  const { hosts } = hostsOfWorkflow(item, server);
  const hash = workflowHash(item, read.raw);
  await parts.approvals.approve(await fileKey(file), item.id, hash, hosts, item, read.file.server);
}

describe('vscode_get_workflows', () => {
  it('lists a file outside after the ones of .aitools, and reads it', async () => {
    put(inWorkspace('.aitools', 'api', 'own.http-workflows'), fileOf());
    put(outsideWorkflows, fileOf());
    const line = 'list "List the products" steps:1';
    const own = '/workspace/.aitools/api/own.http-workflows';
    expect((await get()).text).toBe(
      [own, line, '', workflowsAddress + ' (open tab)', line].join('\n'),
    );
    expect(await get({ path: workflowsAddress })).toEqual({
      isError: false,
      text: workflowsAddress + '\n' + line,
    });
    expect((await get({ path: workflowsAddress, id: 'list' })).text).toContain('Revision: ');
  });

  it('marks also a file that cannot be read', async () => {
    put(outsideWorkflows, '{');
    expect((await get()).text).toContain(workflowsAddress + ' (open tab) cannot be read');
  });

  it('lists a file below workspace with its real path, and each file once', async () => {
    const docs = inWorkspace('docs', 'team.http-workflows');
    const own = inWorkspace('.aitools', 'api', 'own.http-workflows');
    for (const file of [docs, own]) {
      put(file, fileOf());
      openTab(file);
    }
    const paths = (await get()).text.split('\n').filter((text) => text.startsWith('/'));
    expect(paths).toEqual([
      '/workspace/.aitools/api/own.http-workflows',
      '/workspace/docs/team.http-workflows (open tab)',
    ]);
  });

  it('gives no content when the tab closes during the read', async () => {
    put(outsideWorkflows, fileOf());
    const closed = { isError: true, text: closedTabText(workflowsAddress) };
    const close = (): void => {
      closeTab(outsideApi);
    };
    host.beforeRead = close;
    expect(await get({ path: workflowsAddress })).toEqual(closed);
    expect(await get({ path: workflowsAddress })).toEqual(closed);
    openTab(outsideApi);
    // Only the workflow file is read during the list: the API file is known.
    await get();
    host.beforeRead = close;
    expect((await get()).text).toBe(noWorkflowsText(true));
  });

  it.skipIf(noLinks)('gives no content when a link takes the place of the file', async () => {
    const docs = inWorkspace('docs', 'team.http-workflows');
    put(docs, fileOf());
    openTab(docs);
    const secret = uri(outsideFolder, 'secret.http-workflows');
    put(secret, fileOf({ ...workflow, title: 'Private' }));
    host.beforeRead = () => {
      rmSync(docs.fsPath);
      symlinkSync(secret.fsPath, docs.fsPath);
    };
    for (let count = 0; count < 2; count++) {
      const { isError, text } = await get({ path: '/workspace/docs/team.http-workflows' });
      expect(isError).toBe(true);
      expect(text).not.toContain('Private');
    }
  });

  it('has only the files of .aitools when sharing is off', async () => {
    put(outsideWorkflows, fileOf());
    settings.set('aitoolbelt.openTabs.share', false);
    const answer = (await get()).text;
    expect(answer).toBe(noWorkflowsText(false));
    expect(answer).toContain('There are no workflows in /workspace/.aitools.');
    expect(answer).not.toContain('tab');
    const { isError, text } = await get({ path: workflowsAddress });
    expect(isError).toBe(true);
    expect(text).not.toContain('tab of this file');
  });
});

describe('a suggestion', () => {
  it('makes the new file beside the OpenAPI file, also when the tab closed before the click', async () => {
    const { isError } = await submit({ path: workflowsAddress, openapi: apiAddress, workflow });
    expect(isError).toBe(false);
    closeTab(outsideApi);
    await clickSave();
    const text = readFileSync(path.join(outsideFolder, 'shop.http-workflows'), 'utf8');
    expect(JSON.parse(text)).toMatchObject({
      openapi: 'shop.yaml',
      workflows: [{ id: workflow['id'] }],
    });
  });

  /** Moves files into another folder in one event, like VS Code. */
  function move(folder: string, ...names: string[]): void {
    mkdirSync(folder, { recursive: true });
    const files = names.map((name) => ({
      oldUri: uri(outsideFolder, name),
      newUri: uri(folder, name),
    }));
    for (const { oldUri, newUri } of files) {
      renameSync(oldUri.fsPath, newUri.fsPath);
    }
    tabEvents.renamed.fire({ files });
  }

  it('keeps its place when only another file with the same name moves', async () => {
    put(uri(outsideFolder, 'shop.json'), '{"openapi":"3.1.0"}');
    await submit({ path: workflowsAddress, openapi: apiAddress, workflow });
    const other = path.join(folders.outside, 'b');
    move(other, 'shop.json');
    await clickSave();
    expect(existsSync(outsideWorkflows.fsPath)).toBe(true);
    expect(existsSync(path.join(other, 'shop.http-workflows'))).toBe(false);
  });

  it('moves with the OpenAPI file and its workflow file', async () => {
    put(outsideWorkflows, fileOf());
    await submit({ path: workflowsAddress, workflow: { ...workflow, id: 'new' } });
    const other = path.join(folders.outside, 'b');
    move(other, 'shop.yaml', 'shop.http-workflows');
    await clickSave();
    expect(readFileSync(path.join(other, 'shop.http-workflows'), 'utf8')).toContain('"new"');
    expect(existsSync(outsideWorkflows.fsPath)).toBe(false);
  });

  it('is refused after the tab closed, without a text to try it again', async () => {
    closeTab(outsideApi);
    expect(await submit({ path: workflowsAddress, workflow })).toEqual({
      isError: true,
      text: closedTabText(workflowsAddress),
    });
  });

  it('is refused when the tab closes during the read', async () => {
    put(outsideWorkflows, fileOf());
    host.beforeRead = () => {
      closeTab(outsideApi);
    };
    // The workflow is there already: the answer must not say it.
    expect((await submit({ path: workflowsAddress, workflow })).text).toBe(
      closedTabText(workflowsAddress),
    );
    expect(suggestions()).toEqual([]);
  });

  it('shows the user the real path, and the agent only the address', async () => {
    await submit({ path: workflowsAddress, openapi: apiAddress, workflow });
    const page = await openPage();
    expect(shown(page).content.file).toBe(outsideWorkflows.fsPath);
    const [item] = ui.quickPick.mock.calls.at(-1)?.[0] as vscode.QuickPickItem[];
    expect(item?.detail).toContain(outsideWorkflows.fsPath);
    await clickSave(page);
    await until(() => {
      expect(forAgent.at(-1)).toBe('\r');
    });
    // "afterEach" checks that there is no path of the host.
    expect(forAgent.at(-2)).toContain('saved it in ' + workflowsAddress + '.');
  });

  it('makes a file beside an open OpenAPI file below workspace', async () => {
    const docs = inWorkspace('docs', 'users.yaml');
    put(docs, API);
    openTab(docs);
    const target = '/workspace/docs/users.http-workflows';
    const { isError } = await submit({
      ...{ path: target, openapi: '/workspace/docs/users.yaml', workflow },
    });
    expect(isError).toBe(false);
    closeTab(docs);
    await clickSave();
    const text = readFileSync(inWorkspace('docs', 'users.http-workflows').fsPath, 'utf8');
    expect(JSON.parse(text)).toMatchObject({ openapi: 'users.yaml' });
  });

  it('links only to the OpenAPI file with the same id', async () => {
    const inside = '/workspace/.aitools/api/shop.http-workflows';
    put(inWorkspace('shop.yaml'), API);
    const other = uri(folders.outside, 'other', 'users.yaml');
    put(other, API);
    openTab(other);
    for (const args of [
      { path: inside, openapi: apiAddress },
      { path: workflowsAddress, openapi: '/workspace/shop.yaml' },
      { path: workflowsAddress, openapi: await addressOf(other) },
    ]) {
      const { isError, text } = await submit({ ...args, workflow });
      expect(isError).toBe(true);
      expect(text).toContain(
        args.openapi + ' does not exist, or it is outside of /workspace. Nothing was sent',
      );
    }
    // The file has the same id, but the user did not open it.
    put(uri(outsideFolder, 'shop.json'), '{"openapi":"3.1.0"}');
    const closed = apiAddress.replace('.yaml', '.json');
    expect((await submit({ path: workflowsAddress, openapi: closed, workflow })).text).toBe(
      closedTabText(closed),
    );
    expect(suggestions()).toEqual([]);
  });

  it.skipIf(noLinks)(
    'is not saved after an agent put a link in the place of the file',
    async () => {
      const docs = inWorkspace('docs', 'team.http-workflows');
      put(docs, fileOf());
      openTab(docs);
      const secret = uri(outsideFolder, 'secret.http-workflows');
      put(secret, fileOf());
      const before = readFileSync(secret.fsPath, 'utf8');
      await submit({
        ...{ path: '/workspace/docs/team.http-workflows', workflow: { ...workflow, id: 'new' } },
      });
      const [suggestion] = suggestions();
      expect(suggestion).toBeDefined();
      rmSync(docs.fsPath);
      symlinkSync(secret.fsPath, docs.fsPath);
      const result = await parts.service.saveSuggestion(docs, suggestion?.workflow ?? {}, null, []);
      expect(result).toMatchObject({ ok: false });
      expect(readFileSync(secret.fsPath, 'utf8')).toBe(before);
    },
  );

  it('keeps its id when 200 other files get one', async () => {
    await submit({ path: workflowsAddress, openapi: apiAddress, workflow });
    for (let index = 0; index < MAX_TAB_IDS; index++) {
      const file = uri(folders.outside, 'many', String(index) + '.http-workflows');
      put(file, '{}');
      openTab(file, { column: 2 });
      await addressOf(file);
      closeTab(file, 2);
    }
    expect(shared.uriOf(workflowsAddress)?.toString()).toBe(outsideWorkflows.toString());
    closeTab(outsideApi);
    await clickSave();
    expect(existsSync(outsideWorkflows.fsPath)).toBe(true);
  });
});

describe('a run', () => {
  const upload = (file: string): Data => ({
    ...workflow,
    steps: [
      {
        ...{ id: 'load', type: 'request' },
        request: ['POST https://api.shop.test/', '', "${doc:file:'" + file + "'}"],
      },
    ],
  });

  it('uses the server and the .env of the OpenAPI file, and hides the value', async () => {
    writeFileSync(path.join(outsideFolder, '.env'), 'TOKEN=t0ken-of-the-user\n');
    const request = ['GET /products', 'Authorization: Bearer ${TOKEN:dotenv}'];
    const steps = [{ id: 'load', type: 'request', request }];
    await putApproved(outsideWorkflows, fileOf({ ...workflow, steps }), 'https://api.shop.test');
    host.progress.message.mockImplementation((_kind, ...args) =>
      Promise.resolve(args.includes('Send') ? 'Send' : undefined),
    );
    expect((await askRun()).isError).toBe(false);
    const page = await openPage();
    expect(shown(page).content.file).toBe(outsideWorkflows.fsPath);
    // The user decides, so the tab can be closed. The agent can read the run that it asked for.
    closeTab(outsideApi);
    await clickRun(page);
    expect(mocks.send.mock.calls[0]?.[0].url).toBe('https://api.shop.test/products');
    expect(JSON.stringify(mocks.send.mock.calls)).toContain('t0ken-of-the-user');
    const id = requests()[0]?.id ?? '';
    const { isError, text } = await readRun(id);
    expect(isError).toBe(false);
    expect(text).toContain('Run finished: passed.');
    const details = await answer(
      workflowRunTool(parts, environment, { requestId: id, step: 'load', part: 1 }),
    );
    expect(details.text).toContain('https://api.shop.test/products');
    expect(forAgent.join('\n')).not.toContain('t0ken');
  });

  it('is refused after the tab closed, also during the read', async () => {
    put(outsideWorkflows, fileOf());
    host.beforeRead = () => {
      closeTab(outsideApi);
    };
    const closed = { isError: true, text: closedTabText(workflowsAddress) };
    // Without the check after the read, the answer would say that the workflow is not there.
    expect(await askRun({ id: 'none' })).toEqual(closed);
    expect(await askRun()).toEqual(closed);
    expect(requests()).toEqual([]);
  });

  it('needs a file that is there', async () => {
    const { isError, text } = await askRun();
    expect(isError).toBe(true);
    expect(text).toContain(workflowsAddress + ' does not exist.');
  });

  it('sends no file from outside of workspace, also when it is beside the workflows', async () => {
    writeFileSync(path.join(outsideFolder, 'notes.txt'), 'only-on-the-host');
    const file = path.join(outsideFolder, 'notes.txt').replaceAll('\\', '/');
    await putApproved(outsideWorkflows, fileOf(upload(file)), '');
    await askRun();
    ui.quickPick.mockImplementationOnce((items) => Promise.resolve((items as unknown[])[0]));
    await showAgentReviews();
    expect(warnings()[0]).toContain('The path must be inside the "workspace" folder');
    expect(pages).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('uses no OpenAPI file outside of workspace after an agent deleted .aitools', async () => {
    writeFileSync(path.join(folders.env, 'private.yaml'), API);
    const docs = inWorkspace('docs', 'team.http-workflows');
    put(docs, fileOf(workflow, { openapi: '../../private.yaml' }));
    openTab(docs);
    host.progress.message.mockImplementation((_kind, ...args) =>
      Promise.resolve(args.includes('Review') ? 'Review' : undefined),
    );
    rmSync(inWorkspace('.aitools').fsPath, { recursive: true });
    await askRun({ path: '/workspace/docs/team.http-workflows' });
    await until(() => {
      expect(warnings()[0]).toContain('but there is no server');
    });
    expect(pages).toEqual([]);
  });

  it('can only be denied when its id is not known any more', async () => {
    put(outsideWorkflows, fileOf());
    await askRun();
    state.data.delete('aitoolbelt.openTabs.ids');
    host.progress.message.mockImplementation((_kind, ...args) =>
      Promise.resolve(args.includes('Deny') ? 'Deny' : undefined),
    );
    ui.quickPick.mockImplementationOnce((items) => Promise.resolve((items as unknown[])[0]));
    await showAgentReviews();
    expect(pages).toEqual([]);
    expect(requests()[0]?.state).toBe('denied');
  });

  it('cannot be read when its id is not known any more', async () => {
    await putApproved(outsideWorkflows, fileOf(), 'https://api.shop.test');
    await askRun();
    await clickRun(await openPage());
    state.data.delete('aitoolbelt.openTabs.ids');
    expect(await readRun(requests()[0]?.id ?? '')).toEqual({
      isError: true,
      text: GET_RUN_FAILED_TEXT,
    });
  });
});

describe('agentPlaceOf', () => {
  const isUsable = async (file: vscode.Uri, mustBeOpen?: boolean): Promise<boolean> =>
    (await agentPlaceOf(file, mustBeOpen)) !== undefined;

  it('needs the open tab, and for a click of the user only a known file', async () => {
    expect([await isUsable(outsideWorkflows), await isUsable(outsideWorkflows, false)]).toEqual([
      ...[true, true],
    ]);
    closeTab(outsideApi);
    expect([await isUsable(outsideWorkflows), await isUsable(outsideWorkflows, false)]).toEqual([
      ...[false, true],
    ]);
    // Nobody ever opened it.
    expect(await isUsable(uri(outsideFolder, 'other.http-workflows'), false)).toBe(false);
  });

  it.skipIf(noLinks)(
    'refuses a folder that became a link before a new file is written',
    async () => {
      const docs = inWorkspace('docs');
      put(inWorkspace('docs', 'shop.yaml'), API);
      openTab(inWorkspace('docs', 'shop.yaml'));
      const place = await agentPlaceOf(inWorkspace('docs', 'shop.http-workflows'), false);
      await expect(place?.createFolder()).resolves.toBeUndefined();
      rmSync(docs.fsPath, { recursive: true });
      symlinkSync(outsideFolder, docs.fsPath);
      await expect(place?.createFolder()).rejects.toThrow('cannot be used');
    },
  );

  it.skipIf(noLinks)(
    'refuses links on the way to a file of .aitools, as without tabs',
    async () => {
      mkdirSync(inWorkspace('docs').fsPath);
      symlinkSync(inWorkspace('docs').fsPath, inWorkspace('.aitools', 'link').fsPath);
      const file = inWorkspace('.aitools', 'link', 'shop.http-workflows');
      put(file, fileOf());
      openTab(file);
      expect([await isUsable(file), await isUsable(file, false)]).toEqual([false, false]);
    },
  );
});
