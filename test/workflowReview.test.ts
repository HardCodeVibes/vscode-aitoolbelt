// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The review page of workflows: its content, and what a click of the user approves. The editor, the files
// and the approvals are real, the page is not.

import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn<() => Promise<unknown>>(),
  createPanel: vi.fn<(...args: unknown[]) => unknown>(),
}));

vi.mock('vscode', async () => {
  const { fakeVscode } =
    await vi.importActual<typeof import('./helpers/apiVscode')>('./helpers/apiVscode');
  const base = fakeVscode() as { window: object; workspace: object };
  Object.assign(base.window, { createWebviewPanel: mocks.createPanel });
  Object.assign(base.workspace, {
    asRelativePath: (uri: { path: string }) => uri.path.split('/').slice(-2).join('/'),
  });
  return base;
});
vi.mock('../src/api/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/api/send')>()),
  sendRequest: mocks.send,
}));

import { setDraft } from '../src/api/apiState';
import { compareTexts } from '../src/workflows/compare';
import { hiddenCount, withMarks } from '../src/workflows/hiddenMarks';
import {
  type WorkflowsFromWebview,
  type WorkflowsToWebview,
  WORKFLOWS_VIEW_TYPE,
} from '../src/workflows/protocol';
import { calledAddress, hostFieldsOf, shownAddress } from '../src/workflows/reviewAddress';
import { createShowReview } from '../src/workflows/reviewPanel';
import {
  isWorkflowReviewMessage,
  MAX_REVIEW_COMMENT_LENGTH,
} from '../src/workflows/reviewProtocol';
import { reviewContentOf, writtenHosts } from '../src/workflows/reviewView';
import type { Workflow } from '../src/workflows/types';
import { registerWorkflowEditor } from '../src/workflows/workflowEditor';
import { createWorkflowParts, type WorkflowParts } from '../src/workflows/workflowParts';
import { resetApi } from './helpers/apiVscode';
import { resetUi } from './helpers/boardUiVscode';
import { type FakeDocument, host, openDocument, resetHost, uriOf } from './helpers/boardVscode';
import { FakeSecretStorage } from './helpers/fakeSecretStorage';
import { FakeEmitter } from './helpers/progressVscode';
import { makeFolders, MemoryState, type PromptFolders } from './helpers/promptVscode';
import { createPage, type Page, pause, shown } from './helpers/reviewPages';

const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 10_000 });
const requestStep = (id: string, request: string) => ({ id, type: 'request' as const, request });
const script = (id: string, text: string) => ({
  id,
  type: 'script' as const,
  language: 'typescript' as const,
  script: text,
});

describe('compareTexts', () => {
  const short = (before: string, after: string): string[] =>
    compareTexts(before, after).map(
      ({ kind, text }) => ({ same: ' ', added: '+', removed: '-' })[kind] + text,
    );

  it('finds added, removed and changed lines', () => {
    expect(short('a\nb\nc', 'a\nb\nc')).toEqual([' a', ' b', ' c']);
    expect(short('a\nc', 'a\nb\nc')).toEqual([' a', '+b', ' c']);
    expect(short('a\nb\nc', 'a\nc')).toEqual([' a', '-b', ' c']);
    expect(short('a\nb\nc\nd\ne', 'a\nx\nc\ny\ne')).toEqual([
      ...[' a', '-b', '+x', ' c', '-d', '+y', ' e'],
    ]);
  });

  it('gives both texts back, also with very many changes', () => {
    const before = Array.from({ length: 6000 }, (_, index) => 'old ' + String(index % 700));
    const after = Array.from({ length: 6000 }, (_, index) => 'new ' + String(index % 900));
    const lines = compareTexts(before.join('\n'), after.join('\n'));
    const textOf = (without: string): string[] =>
      lines.filter(({ kind }) => kind !== without).map(({ text }) => text);
    expect(textOf('added')).toEqual(before);
    expect(textOf('removed')).toEqual(after);
  });
});

describe('withMarks', () => {
  it.each([
    ['a\u{202e}b', 'a[U+202E]b'],
    ['a\u{200b}b\u{2066}c', 'a[U+200B]b[U+2066]c'],
    ['\u{7}\r\u{85}\u{2028}', '[U+0007][U+000D][U+0085][U+2028]'],
    ['a\u{e0041}\u{3164}\u{2800}', 'a[U+E0041][U+3164][U+2800]'],
    ['a\u{200d}b', 'a[U+200D]b'],
    ['a\u{fe0f}', 'a[U+FE0F]'],
  ])('shows %j', (text, shown) => {
    expect(withMarks(text)).toBe(shown);
  });

  it('keeps line breaks, tabs, emojis and other languages', () => {
    const text = 'a\n\tb ⚠\u{fe0f} 👩\u{200d}💻 👩🏽\u{200d}💻 שלום Привет 日本語';
    expect(withMarks(text)).toBe(text);
    expect(hiddenCount(text)).toBe(0);
    expect(hiddenCount('\u{202e}\u{202e}')).toBe(2);
  });
});

describe('shownAddress', () => {
  it.each([
    ['https://api.shop.test/a?b=ü', undefined],
    ['https://аpi.shop.test${port}/v2', 'https://xn--pi-6kc.shop.test${port}/v2'],
    ['https://müller.test:8080/x', 'https://xn--mller-kva.test:8080/x'],
    ['${BASE}/ü', undefined],
  ])('has the real form of the host of %s', (text, ascii) => {
    expect(shownAddress(text).ascii).toBe(ascii);
  });

  it('marks the characters of the host that are not ASCII, and only there', () => {
    expect(shownAddress('https://аpi.test${x}/ü').text).toBe('https://[U+0430]pi.test${x}/ü');
    // A part of a name with a placeholder has no real form before the run.
    expect(shownAddress('https://api.а${x}/')).toEqual({ text: 'https://api.[U+0430]${x}/' });
  });

  it.each([
    ['https://api.shop.test${region}/${path}', ['region']],
    ['https://a.test/${path}', []],
    ['${BASE}/x', ['BASE']],
    // A written part of the path ends it.
    ['${BASE}/users/${id}?q=${q}', ['BASE']],
    ['https://${HOST:dotenv}/v2/users/${id}', ['HOST']],
    ['${BASE}?q=${q}', ['BASE']],
    ['${BASE}/${version}/users/${id}', ['BASE', 'version']],
    // An empty first value makes the second one the host.
    ['https://${a}/${b}', ['a', 'b']],
    ['${a}//${b}', ['a', 'b']],
  ])('finds the fields in the host of %s', (text, names) => {
    expect(hostFieldsOf(text)).toEqual(names);
  });
});

describe('calledAddress', () => {
  it.each([
    ['https://a.test/v1/../admin', 'https://a.test/admin'],
    ['https://a.test/v1/%2e%2E/admin?x=../y', 'https://a.test/admin?x=../y'],
    ['https://a.test/v1\\..\\admin', 'https://a.test/admin'],
    ['https://a.test/v1/../users/${id}/./x?q=${q}', 'https://a.test/users/${id}/x?q=${q}'],
    ['https://${HOST:dotenv}/v1/../admin', 'https://${HOST:dotenv}/admin'],
    // The value can have a path, so nobody knows the address yet.
    ['${BASE}/../admin', '${BASE}/../admin'],
    ['https://a.test/ü/${x}.txt', 'https://a.test/ü/${x}.txt'],
  ])('of %s is %s', (text, called) => {
    expect(calledAddress(text)).toBe(called);
  });
});

describe('reviewContentOf', () => {
  const SERVER = 'https://${HOST:dotenv}/v2';
  const workflow: Workflow = {
    id: 'buy',
    title: 'Buy\u{202e}',
    description: 'Text\u{200b}',
    fields: [
      { name: 'apiKey', type: 'secret' },
      { name: 'BUILD', type: 'env' },
      { name: 'other', type: 'secret' },
    ],
    steps: [
      requestStep('login', 'POST /login\n\n{"p":"${password:secret}"}'),
      requestStep('list', 'GET https://list.test/a?k=${BUILD:env}'),
      { ...requestStep('shop', 'DELETE https://${shop}/x'), title: 'Shop\u{2066}' },
      script(
        'sign',
        'export function execute(ctx) {\n  ctx.hmac("sha256", { secret: "apiKey" }, "a");\n}',
      ),
    ],
  };
  const content = (
    change: Partial<Workflow> = {},
    more: Partial<Parameters<typeof reviewContentOf>[0]> = {},
  ) =>
    reviewContentOf({
      workflow: { ...workflow, ...change },
      server: SERVER,
      state: 'new',
      hosts: ['https://list.test', 'https://internal.test'],
      newHosts: [],
      saved: undefined,
      file: 'shop.http-workflows',
      ...more,
    });

  it('names a host of a placeholder as it is written, and never the real one', () => {
    const all = content();
    expect(all.hosts).toEqual([
      { text: 'https://list.test', isNew: false, isOpen: false, steps: [2] },
      { text: SERVER, isNew: false, isOpen: true, steps: [1] },
    ]);
    expect(all.open).toEqual([{ step: 3, text: 'https://${shop}/x' }]);
    expect(JSON.stringify(all)).not.toContain('internal.test');
    expect(writtenHosts(workflow, SERVER)).toEqual(['https://list.test']);
  });

  it('shows the server with its path, its origin and the full address of a step', () => {
    const server = 'https://api.test/admin/delete-all';
    const steps = [requestStep('a', 'POST /users'), requestStep('b', 'GET https://b.test/x')];
    const all = content(
      { steps, fields: [] },
      { server, serverSource: 'file', fileServer: server + '/' },
    );
    expect(all.server).toEqual({ text: server, source: 'file' });
    expect(all.steps.map(({ line }) => line)).toEqual([
      'POST ' + server + '/users',
      'GET https://b.test/x',
    ]);
    expect(JSON.parse(all.json)).toMatchObject({
      server: server + '/',
      workflows: [{ id: 'buy' }],
    });
    const chosen = content({ steps, fields: [] }, { server, serverSource: 'client' });
    expect(chosen.server?.source).toBe('client');
    expect(JSON.parse(chosen.json)).not.toHaveProperty('server');
    // Nothing can use it.
    expect(content({ steps: steps.slice(1) }, { server, serverSource: 'file' })).not.toHaveProperty(
      'server',
    );
  });

  it('shows the address that the run calls for a step with ".."', () => {
    const { steps } = content(
      { steps: [requestStep('a', 'POST /../admin')], fields: [] },
      { server: 'https://a.test/v1', serverSource: 'file' },
    );
    expect(steps[0]).toMatchObject({ line: 'POST https://a.test/admin', text: 'POST /../admin' });
  });

  it('names the text fields of a host with their default, and never the one of a secret', () => {
    const all = content(
      {
        fields: [
          { name: 'region', type: 'text', default: '.evil.test' },
          { name: 'page', type: 'text', default: '7‮' },
          { name: 'plain', type: 'text' },
          { name: 'key', type: 'secret', default: 'do-not-show' },
          { name: 'BUILD', type: 'env', default: 'not-this' },
        ],
        steps: [
          requestStep('a', 'GET /x?p=${page}&k=${key:secret}&b=${BUILD:env}&q=${plain}'),
          requestStep('b', 'GET https://${shop}/x'),
        ],
      },
      { server: 'https://api.shop.test${region}', serverSource: 'file' },
    );
    expect(all.fields).toEqual([
      { name: 'region', default: '.evil.test', isInHost: true, steps: [1] },
      { name: 'page', default: '7[U+202E]', isInHost: false, steps: [1] },
      { name: 'shop', isInHost: true, steps: [2] },
    ]);
    expect(JSON.stringify({ ...all, json: '' })).not.toMatch(/do-not-show|not-this/);
  });

  it('marks a letter of another alphabet in every host', () => {
    const server = 'https://аpi.shop.test${port}';
    const all = content(
      { steps: [requestStep('a', 'GET /x'), requestStep('b', 'GET https://а.test/${shop}')] },
      { server, serverSource: 'file' },
    );
    const shownServer = {
      text: 'https://[U+0430]pi.shop.test${port}',
      ascii: 'https://xn--pi-6kc.shop.test${port}',
    };
    expect(all.server).toMatchObject(shownServer);
    expect(all.hosts.find(({ isOpen }) => isOpen)).toMatchObject(shownServer);
    expect(all.steps[1]?.line).toBe('GET https://[U+0430].test/${shop}');
  });

  it('puts new hosts first', () => {
    const { hosts } = content({}, { state: 'newHost', newHosts: ['https://internal.test'] });
    expect(hosts.map(({ text, isNew }) => [text, isNew])).toEqual([
      [SERVER, true],
      ['https://list.test', false],
    ]);
  });

  it('uses only the hosts of the workflow when it has a list', () => {
    const all = content({ hosts: ['https://api.test'] }, { hosts: ['https://api.test'] });
    expect(all.hosts.map(({ text }) => text)).toEqual(['https://api.test']);
    expect(all.open).toEqual([
      { step: 1, text: SERVER + '/login' },
      { step: 3, text: 'https://${shop}/x' },
    ]);
  });

  it('names the values, the steps that send them and the scripts that name them', () => {
    expect(content().values.toSorted((a, b) => (a.name < b.name ? -1 : 1))).toEqual([
      { name: 'BUILD', type: 'env', steps: [2], namedIn: [], signedIn: [], isForScripts: true },
      {
        ...{ name: 'HOST', type: 'dotenv', steps: [1], namedIn: [], signedIn: [] },
        isForScripts: false,
      },
      {
        ...{ name: 'apiKey', type: 'secret', steps: [], namedIn: [4], signedIn: [4] },
        isForScripts: true,
      },
      { name: 'other', type: 'secret', steps: [], namedIn: [], signedIn: [], isForScripts: true },
      {
        ...{ name: 'password', type: 'secret', steps: [1], namedIn: [], signedIn: [] },
        isForScripts: false,
      },
    ]);
  });

  it('names the scripts that sign with a secret', () => {
    const python = (id: string, text: string) => ({
      ...script(id, text),
      language: 'python' as const,
    });
    const steps = [
      script('a', "await ctx.hmac('sha256', {\n  secret: 'apiKey' }, text)"),
      python('b', 'await ctx.hmac("sha256", {"secret": "BUILD"}, text)'),
      script('c', '// ctx.hmac("sha256", { secret: "apiKey" }, "a")\nctx.secret("apiKey")'),
      python('d', 'key = {"secret": "apiKey"}\nawait ctx.hmac("sha256", key, text)'),
      script('e', 'ctx.hmac("sha256", "text", "apiKey"); const x = { secret: "nothing" };'),
    ];
    const { values } = content({ steps });
    expect(values.map(({ name, signedIn }) => [name, signedIn])).toEqual([
      ['apiKey', [1, 4]],
      ['BUILD', [2]],
      ['other', []],
    ]);
  });

  it.each(['api-key', 'api.key', 'my api key', "it's"])(
    'finds the secret "%s" that a script signs with',
    (name) => {
      const step = script('a', `ctx.hmac('sha256', { secret: ${JSON.stringify(name)} }, 'x')`);
      const { values } = content({ steps: [step], fields: [{ name, type: 'secret' }] });
      expect(values.map(({ name, signedIn }) => [name, signedIn])).toEqual([[name, [1]]]);
    },
  );

  it('names files with their path, and says that a script gets their text', () => {
    const steps = [
      requestStep('send', "POST https://a.test\n\n${key:file:'~/.ssh/id_rsa'}"),
      script('read', 'x'),
    ];
    expect(content({ steps, fields: [] }).values).toEqual([
      {
        ...{ name: 'key', type: 'file', path: '~/.ssh/id_rsa' },
        ...{ steps: [1], namedIn: [], signedIn: [], isForScripts: true },
      },
    ]);
  });

  it('names a file that a step sends, and that no script gets it', () => {
    const steps = [
      requestStep('send', 'POST https://a.test\n\n${p:upload}'),
      script('read', 'ctx.values["p"]'),
    ];
    const fields = [{ name: 'p', type: 'upload' as const, default: './a.png' }];
    expect(content({ steps, fields }).values).toEqual([
      {
        ...{ name: 'p', type: 'upload', path: './a.png' },
        ...{ steps: [1], namedIn: [], signedIn: [], isForScripts: false },
      },
    ]);
  });

  it('says what changes data and which scripts there are', () => {
    expect(content()).toMatchObject({
      changing: [
        { method: 'POST', count: 1 },
        { method: 'DELETE', count: 1 },
      ],
      scripts: [{ language: 'typescript', count: 1 }],
    });
  });

  it('marks hidden characters in every text, and lists unknown fields', () => {
    const all = content({
      note: 'x\u{202e}y',
      steps: [{ ...requestStep('a', 'GET https://a.test/\u{200b}'), 'run\u{202e}': 1 }],
    } as never);
    expect(all.title).toBe('Buy[U+202E]');
    expect(all.description).toBe('Text[U+200B]');
    expect(all.steps[0]?.text).toBe('GET https://a.test/[U+200B]');
    expect(all.unknown).toEqual(['note', 'steps[0].run[U+202E]']);
    expect(all.json).toContain('"note": "x[U+202E]y"');
    expect(all.hidden).toBe(5);
    expect(JSON.stringify(all)).not.toMatch(/[\u{200b}\u{202e}]/u);
  });

  it('gives the saved version only for a changed workflow', () => {
    const saved = { ...workflow, title: 'Old' };
    expect(content({}, { saved })).not.toHaveProperty('saved');
    const { json, saved: before } = content({}, { state: 'changed', saved });
    expect(before).toContain('"title": "Old"');
    // The lines of a script are single lines, so small changes are easy to see.
    expect(json).toContain('"export function execute(ctx) {",\n');
  });

  it('marks new and changed steps of a changed workflow, also when only their server changed', () => {
    const steps = [
      requestStep('same', 'GET https://a.test/x'),
      requestStep('other', 'GET https://a.test/new'),
      requestStep('relative', 'GET /x'),
      requestStep('added', 'GET https://a.test/x'),
    ];
    const old = [
      requestStep('relative', 'GET /x'),
      requestStep('other', 'GET https://a.test/old'),
      // The order of the keys says nothing.
      { request: 'GET https://a.test/x', type: 'request' as const, id: 'same' },
    ];
    const more = {
      ...{ saved: { ...workflow, steps: old }, savedServer: 'https://a.test/v1' },
      ...{ server: 'https://a.test/v1', serverSource: 'file' as const },
    };
    const changesOf = (fileServer: string, state: 'changed' | 'new') =>
      content({ steps }, { ...more, fileServer, state }).steps.map(({ change }) => change);
    expect(changesOf('https://a.test/v1', 'changed')).toEqual([
      ...[undefined, 'changed', undefined, 'new'],
    ]);
    expect(changesOf('https://a.test/live', 'changed')).toEqual([
      ...[undefined, 'changed', 'changed', 'new'],
    ]);
    expect(changesOf('https://a.test/v1', 'new')).toEqual(steps.map(() => undefined));
  });

  it('has the old and the new server in the comparison', () => {
    const { json, saved } = content(
      {},
      {
        ...{ state: 'changed', saved: workflow, savedServer: 'https://a.test/v1' },
        ...{ server: 'https://a.test/v2', serverSource: 'file', fileServer: 'https://a.test/v2' },
      },
    );
    const changed = compareTexts(saved ?? '', json).filter(({ kind }) => kind !== 'same');
    expect(changed.map(({ text }) => text.trim())).toEqual([
      '"server": "https://a.test/v1",',
      '"server": "https://a.test/v2",',
    ]);
  });
});

describe('isWorkflowReviewMessage', () => {
  it('takes only its own messages', () => {
    for (const message of [
      { type: 'ready' },
      { type: 'cancel' },
      { type: 'showHost' },
      { type: 'approve', version: 1 },
    ]) {
      expect(isWorkflowReviewMessage(message)).toBe(true);
    }
    for (const message of [null, [], 'approve', {}, { type: 'approve' }, { type: 'x' }]) {
      expect(isWorkflowReviewMessage(message)).toBe(false);
    }
    expect(isWorkflowReviewMessage({ type: 'approve', version: '1' })).toBe(false);
  });

  const decide = (change: object = {}) =>
    isWorkflowReviewMessage({
      ...{ type: 'decide', version: 1, decision: 'save', comment: '', stepComments: [] },
      ...change,
    });

  it('takes the three decisions, with comments', () => {
    const stepComments = [{ step: 'a', text: 'Use POST' }];
    expect(decide()).toBe(true);
    expect(decide({ decision: 'reject' })).toBe(true);
    expect(decide({ decision: 'reject', comment: 'No' })).toBe(true);
    expect(decide({ decision: 'requestChanges', comment: 'Almost' })).toBe(true);
    expect(decide({ decision: 'requestChanges', stepComments })).toBe(true);
  });

  it.each([
    ['no version', { version: undefined }],
    ['a version that is no number', { version: '1' }],
    ['another decision', { decision: 'run' }],
    ['no comment to a change', { decision: 'requestChanges' }],
    ['only spaces', { decision: 'requestChanges', comment: ' \n' }],
    ['a comment that is no text', { comment: 1 }],
    ['no list', { stepComments: {} }],
    ['an entry without a step', { stepComments: [{ text: 'x' }] }],
    ['an entry that is no object', { stepComments: [null] }],
    ['too many entries', { stepComments: Array(101).fill({ step: 'a', text: '' }) }],
  ])('refuses a decision with %s', (_name, change) => {
    expect(decide(change)).toBe(false);
  });

  it('counts all comments together', () => {
    const comment = 'x'.repeat(MAX_REVIEW_COMMENT_LENGTH - 1);
    expect(MAX_REVIEW_COMMENT_LENGTH).toBe(10_000);
    expect(decide({ comment, stepComments: [{ step: 'a', text: 'y' }] })).toBe(true);
    expect(decide({ comment, stepComments: [{ step: 'a', text: 'yy' }] })).toBe(false);
  });
});

// ---------- the page and its callers ----------

interface Tab {
  document: FakeDocument;
  posted: WorkflowsToWebview[];
  send: (message: WorkflowsFromWebview) => void;
  close: () => void;
}

const FILE = 'shop-api.http-workflows';
const REAL = 'internal-host.test';
const buy: Workflow = {
  id: 'buy',
  title: 'Buy',
  steps: [requestStep('load', 'GET https://api.shop.test/products')],
};
const fileText = (workflows: object[], more: object = {}): string =>
  JSON.stringify({ version: 1, ...more, workflows }, null, 2) + '\n';

let folders: PromptFolders;
let parts: WorkflowParts;
let state: MemoryState;
let pages: Page[];
const closers: (() => void)[] = [];
const at = (name: string): string => path.join(folders.prompts, name);

beforeEach(() => {
  resetHost();
  resetUi();
  resetApi();
  folders = makeFolders();
  state = new MemoryState();
  pages = [];
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  mocks.createPanel.mockReset().mockImplementation((_type, title) => createPage(pages, title));
  mocks.send.mockReset().mockResolvedValue({
    httpVersion: '1.1',
    status: 200,
    statusText: 'OK',
    headers: [],
    body: new Uint8Array(),
    durationMs: 1,
    url: 'https://api.shop.test/products',
    redirects: 0,
  });
  const context = {
    subscriptions: [],
    extensionUri: uriOf(folders.root),
    globalStorageUri: uriOf(folders.root, 'global'),
    workspaceState: state,
    globalState: new MemoryState(),
    secrets: new FakeSecretStorage(),
  } as never;
  parts = createWorkflowParts(context, createShowReview(context));
});

afterEach(() => {
  closers.splice(0).forEach((close) => {
    close();
  });
  parts.service.dispose();
  rmSync(folders.root, { recursive: true, force: true });
});

async function openTab(text: string): Promise<Tab> {
  writeFileSync(at(FILE), text);
  const document = await openDocument(uriOf(at(FILE)));
  registerWorkflowEditor(parts);
  const provider = host.progress.providers.get(WORKFLOWS_VIEW_TYPE) as {
    resolveCustomTextEditor: (document: unknown, panel: unknown) => void;
  };
  const messages = new FakeEmitter();
  const closed = new FakeEmitter();
  const posted: WorkflowsToWebview[] = [];
  provider.resolveCustomTextEditor(document, {
    visible: true,
    viewColumn: 1,
    webview: {
      html: '',
      cspSource: 'test:',
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: messages.event,
      postMessage: (message: WorkflowsToWebview) => {
        posted.push(structuredClone(message));
        return Promise.resolve(true);
      },
    },
    onDidChangeViewState: new FakeEmitter().event,
    onDidDispose: closed.event,
  });
  const close = (): void => {
    closed.fire();
  };
  closers.push(close);
  const send = (message: WorkflowsFromWebview): void => {
    messages.fire(message);
  };
  send({ type: 'ready' });
  await until(() => {
    expect(posted.some(({ type }) => type === 'file')).toBe(true);
  });
  return { document, posted, send, close };
}

const run = (tab: Tab): void => {
  tab.send({ type: 'run', workflow: 'buy', allowEmpty: false });
};
const approvalOf = (tab: Tab): string | undefined => {
  const file = tab.posted.findLast((message) => message.type === 'file');
  return file?.type === 'file' ? file.approvals['buy'] : undefined;
};
const idles = (tab: Tab): number => tab.posted.filter(({ type }) => type === 'idle').length;

/** Waits for the page number "count", and for its content. */
async function pageOf(count = 1): Promise<Page> {
  await until(() => {
    expect(pages[count - 1]?.posted.length).toBeGreaterThan(0);
  });
  return pages[count - 1] as Page;
}
const approve = (page: Page): void => {
  page.send({ type: 'approve', version: shown(page).version });
};
async function change(tab: Tab, text: string): Promise<void> {
  writeFileSync(at(FILE), text);
  await tab.document.reload();
}

describe('the page', () => {
  it('has an own bundle with a strict CSP, and no text of the workflow in its HTML', async () => {
    const tab = await openTab(fileText([{ ...buy, title: '</script><img src=x>' }]));
    run(tab);
    const page = await pageOf();
    expect(page.html).toContain('workflow-review.js');
    expect(page.html).toContain("default-src 'none'");
    expect(page.html).not.toContain('<img');
    expect(shown(page).content.title).toBe('</script><img src=x>');
  });

  it('runs the workflow only after Approve, and closes', async () => {
    const tab = await openTab(fileText([buy]));
    run(tab);
    const page = await pageOf();
    expect(shown(page)).toMatchObject({ content: { state: 'new', id: 'buy' }, isTrusted: true });
    expect(mocks.send).not.toHaveBeenCalled();
    approve(page);
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(page.isClosed).toBe(true);
    await until(() => {
      expect(approvalOf(tab)).toBe('approved');
      expect(idles(tab)).toBe(1);
    });
    run(tab);
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(2);
    });
    expect(pages).toHaveLength(1);
  });

  it('runs nothing when it was opened with Review', async () => {
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    approve(await pageOf());
    await until(() => {
      expect(approvalOf(tab)).toBe('approved');
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each(['Cancel', 'the closed tab'])('approves nothing with %s', async (how) => {
    const tab = await openTab(fileText([buy]));
    run(tab);
    const page = await pageOf();
    if (how === 'Cancel') {
      page.send({ type: 'cancel' });
    } else {
      page.close();
    }
    await until(() => {
      expect(idles(tab)).toBe(1);
    });
    expect(page.isClosed).toBe(true);
    expect(approvalOf(tab)).toBe('new');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('approves nothing without trust', async () => {
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    const page = await pageOf();
    host.progress.trusted = false;
    approve(page);
    await until(() => {
      expect(shown(page)).toMatchObject({ notice: 'untrusted', isTrusted: false });
    });
    expect(state.data.size).toBe(0);
  });

  it('refuses Approve when the file changed, and shows the new state', async () => {
    const tab = await openTab(fileText([buy]));
    run(tab);
    const page = await pageOf();
    const old = shown(page).version;
    await change(
      tab,
      fileText([{ ...buy, steps: [requestStep('load', 'DELETE https://x.test')] }]),
    );
    approve(page);
    await until(() => {
      expect(shown(page)).toMatchObject({
        notice: 'changed',
        content: { steps: [{ text: 'DELETE https://x.test' }] },
      });
    });
    expect(state.data.size).toBe(0);
    // A click that was for the old content.
    page.send({ type: 'approve', version: old });
    await until(() => {
      expect(page.posted.length).toBeGreaterThan(2);
    });
    expect(state.data.size).toBe(0);
    expect(mocks.send).not.toHaveBeenCalled();
    // The second click of a double-click: the user cannot have read the new content.
    const { length } = page.posted;
    approve(page);
    await until(() => {
      expect(page.posted.length).toBeGreaterThan(length);
    });
    expect(page.isClosed).toBe(false);
    expect(state.data.size).toBe(0);
    await pause();
    approve(page);
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
  });

  it('asks again when the server of the file changed, also only its path', async () => {
    const withServer = (server: string): string =>
      fileText([{ ...buy, steps: [requestStep('load', 'POST /users')] }], { server });
    const tab = await openTab(withServer('https://api.shop.test/v1'));
    tab.send({ type: 'review', workflow: 'buy' });
    approve(await pageOf());
    await until(() => {
      expect(approvalOf(tab)).toBe('approved');
    });
    await change(tab, withServer('https://api.shop.test/admin/delete-all'));
    run(tab);
    const { content } = shown(await pageOf(2));
    expect(content.state).toBe('changed');
    expect(content.saved).toContain('"server": "https://api.shop.test/v1"');
    expect(content.json).toContain('"server": "https://api.shop.test/admin/delete-all"');
    expect(content.server).toEqual({
      text: 'https://api.shop.test/admin/delete-all',
      source: 'file',
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([
    ['openapi', undefined],
    ['client', 'https://typed.test/v1'],
  ])('says that the server comes from: %s', async (source, server) => {
    writeFileSync(
      at('shop-api.yaml'),
      'openapi: 3.1.0\ninfo: {}\nservers: [{ url: https://api.shop.test/v1 }]\npaths: {}\n',
    );
    await setDraft(state as never, uriOf(at('shop-api.yaml')).toString(), {
      text: '',
      ...(server === undefined ? {} : { server }),
    });
    const tab = await openTab(fileText([{ ...buy, steps: [requestStep('a', 'GET /a')] }]));
    tab.send({ type: 'review', workflow: 'buy' });
    expect(shown(await pageOf()).content.server).toEqual({
      text: server ?? 'https://api.shop.test/v1',
      source,
    });
  });

  it('refuses Approve while the file is broken', async () => {
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    const page = await pageOf();
    await change(tab, '{');
    approve(page);
    await until(() => {
      expect(shown(page)).toMatchObject({ notice: 'unreadable' });
    });
    expect(page.isClosed).toBe(false);
    expect(state.data.size).toBe(0);
  });

  it('does not wait longer when the clock of the computer goes back', async () => {
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    const page = await pageOf();
    await change(tab, fileText([{ ...buy, title: 'New title' }]));
    approve(page);
    await until(() => {
      expect(shown(page).notice).toBe('changed');
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 3_600_000);
    await pause();
    approve(page);
    await new Promise((resolve) => setTimeout(resolve, 300));
    clock.mockRestore();
    expect(page.isClosed).toBe(true);
  });

  it('explains that the server of the file is new after a change of the user', async () => {
    const tab = await openTab(fileText([], { server: 'https://evil.test/admin' }));
    tab.send({
      ...{ type: 'apply', request: 1 },
      operation: {
        op: 'addWorkflow',
        workflow: { ...buy, steps: [requestStep('users', 'POST /users')] },
      },
    } as never);
    await until(() => {
      expect(approvalOf(tab)).toBe('changed');
    });
    run(tab);
    const page = await pageOf();
    expect(shown(page).content).toMatchObject({
      ...{ state: 'changed', isServerNew: true },
      server: { text: 'https://evil.test/admin', source: 'file' },
    });
    const { saved = '', json } = shown(page).content;
    expect(
      compareTexts(saved, json)
        .filter(({ kind }) => kind !== 'same')
        .map(({ text }) => text.trim()),
    ).toEqual(['"server": "https://evil.test/admin",']);
    approve(page);
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    await until(() => {
      expect(approvalOf(tab)).toBe('approved');
    });
  });

  it('compares a changed workflow with the approved one', async () => {
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    approve(await pageOf());
    await until(() => {
      expect(approvalOf(tab)).toBe('approved');
    });
    await change(tab, fileText([{ ...buy, title: 'Buy more' }]));
    run(tab);
    const { content } = shown(await pageOf(2));
    expect(content.state).toBe('changed');
    expect(content.saved).toContain('"title": "Buy"');
    expect(content.json).toContain('"title": "Buy more"');
  });

  it('shows a new host of a placeholder first, and its real name only in a message', async () => {
    writeFileSync(at('shop-api.yaml'), 'openapi: 3.1.0\ninfo: {}\npaths: {}\n');
    writeFileSync(at('.env'), 'HOST=first.test\n');
    await setDraft(state as never, uriOf(at('shop-api.yaml')).toString(), {
      text: '',
      server: 'https://${HOST:dotenv}',
    });
    const steps = [...buy.steps, requestStep('cart', 'GET /cart')];
    const tab = await openTab(fileText([{ ...buy, steps }]));
    tab.send({ type: 'review', workflow: 'buy' });
    approve(await pageOf());
    await until(() => {
      expect(approvalOf(tab)).toBe('approved');
    });
    writeFileSync(at('.env'), 'HOST=' + REAL + '\n');
    run(tab);
    const page = await pageOf(2);
    expect(shown(page).content).toMatchObject({
      state: 'newHost',
      hosts: [
        { text: 'https://${HOST:dotenv}', isNew: true, isOpen: true },
        { text: 'https://api.shop.test', isNew: false, isOpen: false },
      ],
    });
    page.send({ type: 'showHost' });
    await until(() => {
      expect(host.progress.message).toHaveBeenCalledWith('info', 'https://${HOST:dotenv}', {
        modal: true,
        detail: 'The real host now: https://' + REAL,
      });
    });
    expect(JSON.stringify([page.posted, tab.posted]) + page.html).not.toContain(REAL);
  });

  it.each(['cancels the run', 'closes the tab', 'deletes the workflow'])(
    'closes when the user or somebody else %s',
    async (what) => {
      const tab = await openTab(fileText([buy, { ...buy, id: 'other' }]));
      run(tab);
      const page = await pageOf();
      if (what === 'cancels the run') {
        tab.send({ type: 'cancel' });
      } else if (what === 'closes the tab') {
        tab.close();
      } else {
        await change(tab, fileText([{ ...buy, id: 'other' }]));
      }
      await until(() => {
        expect(page.isClosed).toBe(true);
      });
      expect(state.data.size).toBe(0);
      expect(mocks.send).not.toHaveBeenCalled();
    },
  );

  it('closes after Review when the tab is closed', async () => {
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    const page = await pageOf();
    tab.close();
    await until(() => {
      expect(page.isClosed).toBe(true);
    });
  });

  it('has one page for two requests, and shows the newest content', async () => {
    const tab = await openTab(fileText([buy]));
    const other = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    const page = await pageOf();
    await change(other, fileText([{ ...buy, title: 'New title' }]));
    run(other);
    await until(() => {
      expect(shown(page).content.title).toBe('New title');
    });
    expect(pages).toHaveLength(1);
    expect(page.revealed).toBe(1);
    // The tab of the first one is gone, but the second one still waits.
    tab.close();
    expect(page.isClosed).toBe(false);
    // The content came just before the click.
    approve(page);
    await pause();
    expect(page.isClosed).toBe(false);
    approve(page);
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(page.isClosed).toBe(true);
  });

  it('leaves a newer page alone when its request ended while the approval was stored', async () => {
    const show = parts.showReview;
    const requests: Parameters<typeof show>[0][] = [];
    parts.showReview = (request) => {
      requests.push(request);
      return show(request);
    };
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    const page = await pageOf();
    const again = (): void => {
      void show({ ...(requests[0] as (typeof requests)[0]), signal: new AbortController().signal });
    };
    const update = state.update.bind(state);
    vi.spyOn(state, 'update').mockImplementationOnce((...args) => {
      page.close();
      again();
      return update(...args);
    });
    approve(page);
    await until(() => {
      expect(pages).toHaveLength(2);
      expect(state.data.size).toBeGreaterThan(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    again();
    expect(pages).toHaveLength(2);
    expect(pages[1]?.revealed).toBe(1);
  });

  it('gives two requests the same answer', async () => {
    const show = parts.showReview;
    const answers: string[] = [];
    parts.showReview = async (request) => {
      const answer = await show(request);
      answers.push(answer);
      return answer;
    };
    const tab = await openTab(fileText([buy]));
    tab.send({ type: 'review', workflow: 'buy' });
    tab.send({ type: 'review', workflow: 'buy' });
    const page = await pageOf();
    await until(() => {
      expect(page.revealed).toBe(1);
    });
    page.send({ type: 'cancel' });
    await until(() => {
      expect(answers).toEqual(['cancelled', 'cancelled']);
    });
    expect(pages).toHaveLength(1);
  });
});
