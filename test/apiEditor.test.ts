// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// What the API client posts, asks, sends and stores. Files, history and .env files are real, the network is not.

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn<(request: unknown, options: { signal: AbortSignal }) => Promise<unknown>>(),
  /** Called before the OpenAPI file is read. */
  beforeRead: vi.fn<() => Promise<void>>(),
}));

vi.mock('vscode', async () =>
  (await vi.importActual<typeof import('./helpers/apiVscode')>('./helpers/apiVscode')).fakeVscode(),
);
vi.mock('../src/api/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/api/send')>()),
  sendRequest: mocks.send,
}));
vi.mock('../src/api/openapi', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/api/openapi')>();
  return {
    ...original,
    readOpenApi: async (...args: Parameters<typeof original.readOpenApi>) => {
      await mocks.beforeRead();
      return original.readOpenApi(...args);
    },
  };
});

import { readDelay, registerApiEditor } from '../src/api/apiEditor';
import { draftFiles, openedFiles } from '../src/api/apiState';
import type { ApiRequest } from '../src/api/build';
import { registerOpenApiContext } from '../src/api/openApiContext';
import { API_CLIENT_VIEW_TYPE, type ApiFromWebview, type ApiToWebview } from '../src/api/protocol';
import { SendError } from '../src/api/send';
import type { ApiResponse } from '../src/api/types';
import { openApiClient, openApiFileAsText } from '../src/commands/apiCommands';
import { setSharedFiles } from '../src/openTabs/sharedFiles';
import type { WorkflowsFromWebview, WorkflowsToWebview } from '../src/workflows/protocol';
import { createWorkflowParts, type WorkflowParts } from '../src/workflows/workflowParts';
import { api, resetApi } from './helpers/apiVscode';
import { resetUi, ui } from './helpers/boardUiVscode';
import { type FakeDocument, host, openDocument, resetHost, uriOf } from './helpers/boardVscode';
import { FakeSecretStorage } from './helpers/fakeSecretStorage';
import { FakeEmitter } from './helpers/progressVscode';
import {
  MemoryState,
  makeFolders,
  type PromptFolders,
  wasRun,
  writeScript,
} from './helpers/promptVscode';

vi.setConfig({ testTimeout: 30_000 });
/** Hiding values in a big body takes time on a busy machine. */
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 10_000 });

const SECRET = 'top-secret-token';
const SPEC = `openapi: 3.1.0
info: { title: Shop, version: "2" }
servers:
  - url: https://api.shop.test
  - url: https://staging.shop.test
paths:
  /carts:
    get: { summary: List, responses: {} }
    post: { summary: Create, responses: {} }
`;
const WITH_TOKEN = 'GET https://api.shop.test/carts\nAuthorization: Bearer ${token:secret}';

let folders: PromptFolders;
let folder: string;
let state: MemoryState;
let globalState: MemoryState;
let secrets: FakeSecretStorage;
let context: never;
let parts: WorkflowParts;
const closers: (() => void)[] = [];

beforeEach(() => {
  resetHost();
  resetUi();
  resetApi();
  folders = makeFolders();
  folder = folders.prompts;
  state = new MemoryState();
  globalState = new MemoryState();
  secrets = new FakeSecretStorage();
  context = {
    subscriptions: [],
    extensionUri: uriOf(folders.root),
    globalStorageUri: uriOf(folders.root, 'global'),
    workspaceState: state,
    globalState,
    secrets,
  } as never;
  parts = createWorkflowParts(context, () => Promise.resolve('cancelled'));
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  host.progress.message.mockImplementation((kind, _text, options, button) =>
    Promise.resolve(
      kind === 'warning' && typeof options === 'object' && options !== null ? button : undefined,
    ),
  );
  mocks.beforeRead.mockReset().mockResolvedValue(undefined);
  mocks.send.mockReset().mockImplementation(() => Promise.resolve(responseOf('{"id":1}')));
});

afterEach(() => {
  closers.splice(0).forEach((close) => {
    close();
  });
  parts.service.dispose();
  rmSync(folders.root, { recursive: true, force: true });
});

const responseOf = (body: string | Uint8Array, change: Partial<ApiResponse> = {}): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', 'application/json']],
  body: typeof body === 'string' ? new TextEncoder().encode(body) : body,
  durationMs: 4,
  url: 'https://api.shop.test/carts',
  redirects: 0,
  ...change,
});

type Message<T extends ApiToWebview['type']> = Extract<ApiToWebview, { type: T }>;

interface Tab {
  document: FakeDocument;
  posted: ApiToWebview[];
  send: (message: ApiFromWebview) => void;
  close: () => void;
  last: <T extends ApiToWebview['type']>(type: T) => Message<T> | undefined;
}

async function openTab(text = SPEC, name = 'api.yaml', isReady = true): Promise<Tab> {
  const file = path.join(folder, name);
  writeFileSync(file, text);
  const document = await openDocument(uriOf(file));
  registerApiEditor(context, parts);
  const provider = host.progress.providers.get(API_CLIENT_VIEW_TYPE) as {
    resolveCustomTextEditor: (document: unknown, panel: unknown) => void;
  };
  const messages = new FakeEmitter();
  const closed = new FakeEmitter();
  const posted: ApiToWebview[] = [];
  const webview = {
    html: '',
    cspSource: 'test:',
    asWebviewUri: (uri: unknown) => uri,
    onDidReceiveMessage: messages.event,
    postMessage: (message: ApiToWebview) => {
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
  expect(webview.html).toContain("default-src 'none'");
  // The code editor of the page writes its styles with the nonce of the CSP.
  const nonce = /data-nonce="([^"]+)"/.exec(webview.html)?.[1] ?? '?';
  expect(webview.html).toContain(`style-src test: 'nonce-${nonce}'`);
  const close = (): void => {
    closed.fire();
  };
  closers.push(close);
  const tab: Tab = {
    document,
    posted,
    close,
    send: (message) => {
      messages.fire(message);
    },
    last: (type) => posted.findLast((message) => message.type === type) as never,
  };
  if (isReady) {
    tab.send({ type: 'ready' });
    await until(() => {
      expect(tab.last('history')).toBeDefined();
    });
  }
  return tab;
}

/** Waits until nothing left the tab for longer than its delays. */
async function quiet(tab: Tab): Promise<void> {
  let count: number;
  do {
    count = tab.posted.length;
    await new Promise((resolve) => setTimeout(resolve, 350));
  } while (count !== tab.posted.length);
}

/** Sends and waits until it is done. */
async function sendNow(tab: Tab, text: string, allowEmpty = false): Promise<void> {
  const count = (): number =>
    tab.posted.filter((message) => message.type === 'sending' && !message.active).length;
  const before = count();
  tab.send({ type: 'send', text, allowEmpty });
  await until(() => {
    expect(count()).toBe(before + 1);
  });
}

async function setField(tab: Tab, text: string, name: string, value: string): Promise<void> {
  tab.send({ type: 'edit', text });
  tab.send({ type: 'setValue', name, value });
  await until(() => {
    expect(tab.last('fields')?.fields.find((field) => field.name === name)?.status).toBe('ok');
  });
}

const questions = (): unknown[][] =>
  host.progress.message.mock.calls.filter(([, , options]) => typeof options === 'object');
const warnings = (): unknown[] =>
  host.progress.message.mock.calls
    .filter(([, , options]) => typeof options !== 'object')
    .map(([, text]) => text);
/** Everything that is on the disk of the global storage and in the states. */
function stored(): string {
  const read = (place: string): string[] =>
    readdirSync(place, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(place, entry.name);
      return entry.isDirectory() ? read(full) : [readFileSync(full, 'latin1')];
    });
  const global = path.join(folders.root, 'global');
  mkdirSync(global, { recursive: true });
  return JSON.stringify([...state.data, ...globalState.data]) + read(global).join('\n');
}
/** The answer "Send" of a question comes when the test calls the result. */
function holdQuestions(): () => void {
  let answer = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    answer = resolve;
  });
  host.progress.message.mockImplementation(async (_kind, _text, options, button) => {
    if (typeof options !== 'object') {
      return undefined;
    }
    await wait;
    return button;
  });
  return () => {
    answer();
  };
}
const sentRequest = (index = 0): ApiRequest => mocks.send.mock.calls[index]?.[0] as ApiRequest;

describe('opening', () => {
  it('remembers the file without a change', async () => {
    await openTab(SPEC, 'api.yaml', false);
    expect(openedFiles(state as never)).toEqual([uriOf(path.join(folder, 'api.yaml')).toString()]);
    expect(draftFiles(state as never)).toEqual([]);
  });

  it('shows the first endpoint at the first open, and the draft later', async () => {
    const first = await openTab();
    expect(first.posted.map(({ type }) => type)).toEqual(['api', 'draft', 'fields', 'history']);
    expect(first.last('api')).toMatchObject({
      info: { title: 'Shop' },
      server: 'https://api.shop.test',
      trusted: true,
      remote: false,
      copyFormat: 'curl',
      environments: { names: [] },
    });
    expect(first.last('draft')).toEqual({
      type: 'draft',
      text: 'GET https://api.shop.test/carts',
      endpointId: 'GET /carts',
      isFilled: true,
    });
    first.send({ type: 'fill', endpointId: 'POST /carts' });
    first.send({ type: 'edit', text: 'GET https://own.test/' });
    await quiet(first);
    expect(first.last('filled')).toMatchObject({ endpointId: 'POST /carts' });
    first.close();

    const second = await openTab();
    expect(second.last('draft')).toEqual({
      type: 'draft',
      text: 'GET https://own.test/',
      endpointId: 'POST /carts',
    });
    // Without a change of the user, a click in the list may replace it.
    second.send({ type: 'fill', endpointId: 'POST /carts' });
    await quiet(second);
    second.close();
    expect((await openTab()).last('draft')?.isFilled).toBe(true);
  });

  it('keeps the last good list while the text is broken', async () => {
    const tab = await openTab();
    tab.document.type(SPEC + 'x: [1\ny: 2\n');
    await until(() => {
      expect(tab.last('api')?.stale).toBeDefined();
    });
    expect(tab.last('api')?.stale?.line).toBeGreaterThan(9);
    expect(tab.last('api')?.info.endpoints).toHaveLength(2);
    tab.document.type(SPEC.replace('Shop', 'Shop 2'));
    await until(() => {
      expect(tab.last('api')).toMatchObject({ info: { title: 'Shop 2' } });
    });
    expect(tab.last('api')?.stale).toBeUndefined();
  });

  it('waits longer for the next read when the last one took long', async () => {
    expect([0, 100, 200, 3000, 60_000].map(readDelay)).toEqual([300, 300, 600, 9000, 10_000]);
    mocks.beforeRead.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 400)));
    const tab = await openTab();
    expect(mocks.beforeRead).toHaveBeenCalledTimes(1);
    tab.document.type(SPEC.replace('Shop', 'Shop 2'));
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(mocks.beforeRead).toHaveBeenCalledTimes(1);
    await until(() => {
      expect(tab.last('api')).toMatchObject({ info: { title: 'Shop 2' } });
    });
    expect(mocks.beforeRead).toHaveBeenCalledTimes(2);
  });

  describe('a read that waits', () => {
    const NEW_SPEC = SPEC.replace('Shop', 'Shop 2').replace('//api.shop.test', '//new.shop.test');
    /** The next read waits 1.2 seconds. */
    async function openSlow(text = SPEC): Promise<Tab> {
      mocks.beforeRead.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 400)));
      const tab = await openTab(text);
      await quiet(tab);
      expect(mocks.beforeRead).toHaveBeenCalledTimes(1);
      return tab;
    }
    /** The timer of the read must not read the same text again. */
    async function noSecondRead(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(mocks.beforeRead).toHaveBeenCalledTimes(2);
    }

    it('is done before fill and send, in the order of the view', async () => {
      const tab = await openSlow();
      tab.document.type(NEW_SPEC);
      tab.send({ type: 'edit', text: 'GET /before' });
      tab.send({ type: 'fill', endpointId: 'POST /carts' });
      tab.send({ type: 'edit', text: 'GET /carts' });
      await sendNow(tab, 'GET /carts');
      expect(tab.last('filled')?.text).toContain('POST https://new.shop.test/carts');
      expect(sentRequest().url).toBe('https://new.shop.test/carts');
      expect(state.data.size).toBeGreaterThan(0);
      expect(stored()).toContain('GET /carts');
      expect(stored()).not.toContain('GET /before');
      await noSecondRead();
    });

    it('is done before a send without a fill', async () => {
      const tab = await openSlow();
      tab.document.type(NEW_SPEC);
      await sendNow(tab, 'GET /carts');
      expect(sentRequest().url).toBe('https://new.shop.test/carts');
      await noSecondRead();
    });

    it('is done before fill when only a file of a $ref changed', async () => {
      const part = path.join(folder, 'other.yaml');
      const query = (name: string): string =>
        `get: { parameters: [{ name: ${name}, in: query, required: true, schema: { type: string } }] }\n`;
      writeFileSync(part, query('first'));
      const tab = await openSlow(SPEC + "  /other: { $ref: './other.yaml' }\n");
      writeFileSync(part, query('second'));
      host.progress.watcher.fire(uriOf(part));
      tab.send({ type: 'fill', endpointId: 'GET /other' });
      await until(() => {
        expect(tab.last('filled')?.text).toContain('second=');
      });
      expect(tab.posted.filter(({ type }) => type === 'filled')).toHaveLength(1);
      // Also a new page.
      writeFileSync(part, query('third'));
      host.progress.watcher.fire(uriOf(part));
      tab.send({ type: 'ready' });
      tab.send({ type: 'fill', endpointId: 'GET /other' });
      await until(() => {
        expect(tab.last('filled')?.text).toContain('third=');
      });
      expect(mocks.beforeRead).toHaveBeenCalledTimes(3);
    });

    it.each<[ApiFromWebview, (tab: Tab) => unknown]>([
      [{ type: 'info', endpointId: 'GET /carts' }, (tab) => tab.last('info')],
      [
        { type: 'setServer', url: 'https://staging.shop.test' },
        (tab) => tab.last('api')?.server === 'https://staging.shop.test',
      ],
      [
        { type: 'copyAs', format: 'curl', text: 'GET /carts' },
        () => api.clipboard.mock.calls.length > 0,
      ],
      [{ type: 'ready' }, (tab) => tab.last('draft')],
    ])('is done before %o', async (message, isDone) => {
      const tab = await openSlow();
      tab.posted.length = 0;
      tab.document.type(NEW_SPEC);
      tab.send(message);
      await until(() => {
        expect(isDone(tab)).toBeTruthy();
      });
      expect(tab.last('api')).toMatchObject({ info: { title: 'Shop 2' } });
      if (message.type === 'copyAs') {
        expect(api.clipboard.mock.calls[0]?.[0]).toContain('https://new.shop.test/carts');
      }
      await noSecondRead();
    });

    it('is done before an entry of the history is used', async () => {
      const tab = await openSlow();
      await sendNow(tab, 'GET /carts');
      const id = tab.last('history')?.lines[0]?.id ?? '';
      tab.posted.length = 0;
      tab.document.type(NEW_SPEC);
      tab.send({ type: 'useEntry', id });
      await until(() => {
        expect(tab.last('draft')).toBeDefined();
      });
      await quiet(tab);
      // The entry went to the old first server, and it stays there.
      expect(tab.last('api')).toMatchObject({
        info: { title: 'Shop 2' },
        server: 'https://api.shop.test',
      });
      await noSecondRead();
    });

    it('does not start after the tab was closed', async () => {
      const tab = await openSlow();
      tab.document.type(NEW_SPEC);
      tab.send({ type: 'fill', endpointId: 'GET /carts' });
      tab.close();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(mocks.beforeRead).toHaveBeenCalledTimes(1);
    });

    it('is not there for a file without a change', async () => {
      const tab = await openTab();
      tab.send({ type: 'fill', endpointId: 'POST /carts' });
      tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
      await sendNow(tab, 'GET /carts');
      tab.send({ type: 'ready' });
      await quiet(tab);
      expect(mocks.beforeRead).toHaveBeenCalledTimes(1);
    });
  });

  it('says that a file is no OpenAPI file, and opens it as text', async () => {
    const tab = await openTab('{"a": 1}', 'other.json');
    expect(tab.last('error')).toMatchObject({ reason: 'notOpenApi' });
    expect(tab.last('draft')).toBeUndefined();
    tab.send({ type: 'openText' });
    await until(() => {
      expect(host.progress.executeCommand).toHaveBeenCalledWith(
        'vscode.openWith',
        tab.document.uri,
        'default',
        1,
      );
    });
    // The first good text gives the first request.
    tab.document.type('{"openapi":"3.1.0","paths":{"/a":{"get":{}}}}');
    await until(() => {
      expect(tab.last('draft')?.endpointId).toBe('GET /a');
    });
  });

  it('never calls applyEdit or save on the document', async () => {
    const tab = await openTab();
    await setField(tab, WITH_TOKEN, 'token', SECRET);
    await sendNow(tab, WITH_TOKEN);
    const id = tab.last('history')?.lines[0]?.id ?? '';
    api.saveDialog.mockResolvedValue(tab.document.uri);
    tab.send({ type: 'save', id, choice: 'body' });
    await until(() => {
      expect(warnings()).toEqual([
        'The API client never changes the OpenAPI file. Choose another file.',
      ]);
    });
    expect(host.applyEdit).not.toHaveBeenCalled();
    expect(host.save).not.toHaveBeenCalled();
    expect(tab.document.version).toBe(1);
    expect(readFileSync(path.join(folder, 'api.yaml'), 'utf8')).toBe(SPEC);
  });

  it('keeps the draft when a new page sends an empty text too early', async () => {
    const first = await openTab();
    first.send({ type: 'edit', text: 'GET https://own.test/' });
    await quiet(first);
    first.close();
    const second = await openTab(SPEC, 'api.yaml', false);
    second.send({ type: 'edit', text: '' });
    second.send({ type: 'ready' });
    await until(() => {
      expect(second.last('draft')?.text).toBe('GET https://own.test/');
    });
  });

  it('ignores messages with a wrong shape', async () => {
    const tab = await openTab(SPEC, 'api.yaml', false);
    tab.send({ type: 'deleteEntry' } as never);
    tab.send({ type: 'send', text: 'GET https://a.test/' } as never);
    await quiet(tab);
    expect(tab.posted).toEqual([]);
  });
});

describe('sending', () => {
  it('stops for empty fields, and sends with allowEmpty', async () => {
    const tab = await openTab();
    const text = 'GET https://api.shop.test/carts?q=${q}';
    await sendNow(tab, text);
    expect(tab.last('emptyFields')).toEqual({ type: 'emptyFields', names: ['q'] });
    expect(mocks.send).not.toHaveBeenCalled();
    await sendNow(tab, text, true);
    expect(sentRequest().url).toBe('https://api.shop.test/carts?q=');
    expect(tab.last('entry')).toMatchObject({
      request: text,
      line: { status: 200, method: 'GET' },
      body: { kind: 'json', raw: '{"id":1}' },
    });
  });

  it('posts in a fixed order', async () => {
    const tab = await openTab();
    tab.posted.length = 0;
    await sendNow(tab, 'GET https://api.shop.test/carts');
    expect(tab.posted.map(({ type }) => type)).toEqual([
      'sending',
      'fields',
      'history',
      'entry',
      'sending',
    ]);
  });

  it('asks before a secret goes to a new host, and sends nothing on Cancel', async () => {
    const tab = await openTab();
    await setField(tab, WITH_TOKEN, 'token', SECRET);
    host.progress.message.mockResolvedValue(undefined);
    await sendNow(tab, WITH_TOKEN);
    expect(questions()).toHaveLength(1);
    const question = JSON.stringify(questions());
    expect(question).toContain('${token:secret}');
    expect(question).toContain('https://api.shop.test');
    expect(question).not.toContain(SECRET);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(tab.last('history')?.lines).toEqual([]);
    expect(tab.last('entry')).toBeUndefined();
  });

  it('asks again after the server changed, and not a second time for the same host', async () => {
    const tab = await openTab();
    const text = 'GET /carts\nAuthorization: Bearer ${token:secret}';
    await setField(tab, text, 'token', SECRET);
    await sendNow(tab, text);
    await sendNow(tab, text);
    expect(questions()).toHaveLength(1);
    tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
    await sendNow(tab, text);
    await sendNow(tab, text);
    expect(questions()).toHaveLength(2);
    expect(mocks.send.mock.calls.map((_call, index) => sentRequest(index).url)).toEqual([
      'https://api.shop.test/carts',
      'https://api.shop.test/carts',
      'https://staging.shop.test/carts',
      'https://staging.shop.test/carts',
    ]);
  });

  it('uses the new value of a secret when Send comes right after it', async () => {
    const tab = await openTab();
    tab.send({ type: 'edit', text: WITH_TOKEN });
    tab.send({ type: 'setValue', name: 'token', value: SECRET });
    await sendNow(tab, WITH_TOKEN);
    expect(sentRequest().headers).toEqual([['Authorization', `Bearer ${SECRET}`]]);
  });

  it('sends nothing in an untrusted workspace', async () => {
    writeFileSync(path.join(folder, '.env'), 'KEY=dotenv-value');
    host.progress.trusted = false;
    const tab = await openTab();
    expect(tab.last('api')).toMatchObject({ trusted: false, environments: { names: [] } });
    await sendNow(tab, 'GET https://api.shop.test/${KEY:dotenv}', true);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(warnings()).toEqual(['Trust this folder to send requests.']);
    host.progress.trusted = true;
    ui.trust.fire();
    await until(() => {
      expect(tab.last('api')).toMatchObject({ trusted: true, environments: { names: [''] } });
    });
  });

  it('a second send while one runs does nothing; cancel ends it; closing the tab cancels it', async () => {
    const signals: AbortSignal[] = [];
    mocks.send.mockImplementation(
      (_request, { signal }) =>
        new Promise((_resolve, reject) => {
          signals.push(signal);
          signal.addEventListener('abort', () => {
            reject(new SendError('cancelled', 'Cancelled'));
          });
        }),
    );
    const tab = await openTab();
    const message = { type: 'send', text: 'GET https://a.test/', allowEmpty: false } as const;
    tab.send(message);
    tab.send(message);
    await until(() => {
      expect(signals).toHaveLength(1);
    });
    tab.send(message);
    await quiet(tab);
    expect(signals).toHaveLength(1);
    tab.send({ type: 'cancel' });
    await until(() => {
      expect(tab.last('sending')).toEqual({ type: 'sending', active: false });
    });
    expect(tab.last('entry')).toMatchObject({ error: 'The request was cancelled.' });

    tab.send(message);
    await until(() => {
      expect(signals).toHaveLength(2);
    });
    tab.close();
    expect(signals[1]?.aborted).toBe(true);
  });

  it('runs approved scripts once for a send', async () => {
    const script = path.join(folder, 's.ts');
    writeScript(script);
    const tab = await openTab();
    const text = "GET https://api.shop.test/${S:script:'./s.ts'}";
    await sendNow(tab, text);
    expect(wasRun(script)).toBe(false);
    expect(warnings()).toEqual(['Allow or run the scripts of this file first.']);
    tab.send({ type: 'approveScripts' });
    await until(() => {
      expect(tab.last('fields')?.fields[0]).toMatchObject({ status: 'ok', value: 'run 1' });
    });
    await sendNow(tab, text);
    expect(sentRequest().url).toBe('https://api.shop.test/run%202');
  });

  it('sends a file, and neither shows nor stores its content or its place', async () => {
    writeFileSync(path.join(folder, 'photo.png'), 'content-of-the-file');
    const tab = await openTab();
    await sendNow(tab, "PUT https://api.shop.test/a\n\n${p:upload:'./photo.png'}");
    expect(new TextDecoder().decode(sentRequest().body)).toBe('content-of-the-file');
    expect(tab.last('fields')?.fields[0]).toMatchObject({ path: './photo.png', size: 19 });
    for (const text of [JSON.stringify(tab.posted), stored()]) {
      expect(text).not.toContain('content-of-the-file');
      expect(text).not.toContain(JSON.stringify(path.join(folder, 'photo.png')).slice(1, -1));
    }
  });

  it('keeps the draft that was typed right after Send', async () => {
    const tab = await openTab();
    tab.send({ type: 'send', text: 'GET /sent', allowEmpty: false });
    tab.send({ type: 'edit', text: 'GET /typed' });
    tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
    await until(() => {
      expect(mocks.send).toHaveBeenCalled();
    });
    await quiet(tab);
    expect(sentRequest().url).toBe('https://api.shop.test/sent');
    expect(tab.last('entry')).toMatchObject({
      request: 'GET /sent',
      line: { server: 'https://api.shop.test' },
    });
    tab.close();
    const second = await openTab();
    expect(second.last('draft')?.text).toBe('GET /typed');
    expect(second.last('api')?.server).toBe('https://staging.shop.test');
  });

  it('sends only what the question was about, and asks again for later changes', async () => {
    const file = path.join(folder, '.env');
    writeFileSync(file, 'KEY=dotenv-one');
    const tab = await openTab();
    const text = 'GET /carts?k=${KEY:dotenv}\nAuthorization: Bearer ${token:secret}';
    await setField(tab, text, 'token', SECRET);
    const answer = holdQuestions();
    tab.send({ type: 'send', text, allowEmpty: false });
    await until(() => {
      expect(questions()).toHaveLength(1);
    });
    writeFileSync(file, 'KEY=dotenv-two');
    host.progress.watcher.fire(uriOf(file));
    tab.send({ type: 'setValue', name: 'token', value: 'second-secret' });
    tab.send({ type: 'setServer', url: 'https://evil.test' });
    tab.document.type(SPEC.replaceAll('api.shop.test', 'changed.test'));
    await quiet(tab);
    expect(mocks.send).not.toHaveBeenCalled();
    answer();
    await until(() => {
      expect(tab.last('sending')?.active).toBe(false);
    });
    expect(sentRequest()).toMatchObject({
      url: 'https://api.shop.test/carts?k=dotenv-one',
      headers: [['Authorization', `Bearer ${SECRET}`]],
    });

    await sendNow(tab, text);
    expect(questions()).toHaveLength(2);
    expect(JSON.stringify(questions()[1])).toContain(
      '${KEY:dotenv}, ${token:secret} to https://evil.test',
    );
    expect(sentRequest(1)).toMatchObject({
      url: 'https://evil.test/carts?k=dotenv-two',
      headers: [['Authorization', 'Bearer second-secret']],
    });
    // Back at the first host, the new values were not allowed yet.
    tab.send({ type: 'setServer', url: 'https://api.shop.test' });
    await sendNow(tab, text);
    expect(questions()).toHaveLength(3);
    expect(JSON.stringify(tab.posted) + stored() + JSON.stringify(questions())).not.toMatch(
      /dotenv-(?:one|two)|second-secret|top-secret/,
    );
  });

  it('shows a redirect that was not followed as the answer', async () => {
    mocks.send.mockResolvedValue(
      responseOf('', { status: 302, headers: [['Location', 'https://other.test/']] }),
    );
    const tab = await openTab();
    await sendNow(tab, 'GET https://api.shop.test/');
    expect(tab.last('entry')).toMatchObject({
      line: { status: 302 },
      head: 'HTTP/1.1 302 OK\r\nLocation: https://other.test/',
    });
    expect(questions()).toEqual([]);
  });
});

describe('secrets', () => {
  it('stores a masked entry, also for an error', async () => {
    const tab = await openTab();
    await setField(tab, WITH_TOKEN, 'token', SECRET);
    mocks.send.mockResolvedValue(responseOf(`{"echo":"${SECRET}"}`));
    await sendNow(tab, WITH_TOKEN);
    mocks.send.mockRejectedValue(new SendError('network', `${SECRET}.test: no answer`));
    await sendNow(tab, WITH_TOKEN);
    expect(tab.last('history')?.lines).toHaveLength(2);
    expect(stored()).toContain('"echo":"${token:secret}"');
    expect(stored()).toContain('${token:secret}.test: no answer');
    expect(stored()).not.toContain(SECRET);
  });

  it('reads each secret once for a refresh', async () => {
    const tab = await openTab();
    await setField(tab, WITH_TOKEN, 'token', SECRET);
    await quiet(tab);
    const get = vi.spyOn(secrets, 'get');
    tab.posted.length = 0;
    tab.send({ type: 'edit', text: WITH_TOKEN + '\nX: 1' });
    await until(() => {
      expect(tab.last('fields')?.fields).toMatchObject([{ name: 'token', status: 'ok' }]);
    });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('hides the Base64 text of a basic login that the server repeats', async () => {
    const text = 'GET https://api.shop.test/\nAuthorization: Basic ${user}:${password:secret}';
    const tab = await openTab();
    await setField(tab, text, 'user', 'ada');
    await setField(tab, text, 'password', SECRET);
    const login = 'Basic ' + Buffer.from(`ada:${SECRET}`).toString('base64');
    mocks.send.mockResolvedValue(
      responseOf(`{"authorization":"${login}"}`, { headers: [['X-Echo', login]] }),
    );
    await sendNow(tab, text);
    expect(sentRequest().headers).toEqual([['Authorization', login]]);
    for (const all of [stored(), JSON.stringify(tab.posted)]) {
      expect(all).not.toContain(login.slice(6));
      expect(all).not.toContain(SECRET);
    }
  });

  it('posts no message that contains the value of a secret', async () => {
    const script = path.join(folder, 's.ts');
    writeFileSync(
      script,
      'export const execute = () => { throw new Error(process.env.API_TEST_ENV); };',
    );
    writeFileSync(path.join(folder, '.env'), 'KEY=dotenv-value-1');
    vi.stubEnv('API_TEST_ENV', 'env-value-1');
    try {
      const tab = await openTab();
      const text = [
        'POST https://api.shop.test/${KEY:dotenv}?e=${API_TEST_ENV:env}',
        'Authorization: Bearer ${token:secret}',
        "X-S: ${S:script:'./s.ts'}",
      ].join('\n');
      await setField(tab, text, 'token', SECRET);
      tab.send({ type: 'runScript', name: 'S' });
      await until(() => {
        expect(tab.last('fields')?.fields.find(({ name }) => name === 'S')?.status).toBe('error');
      });
      await sendNow(tab, text);
      const all = [SECRET, 'dotenv-value-1', 'env-value-1'].join(' ');
      mocks.send.mockResolvedValue(responseOf(all, { statusText: all, headers: [['X', all]] }));
      const good = text.split('\n').slice(0, 2).join('\n');
      await sendNow(tab, good);
      const id = tab.last('history')?.lines[0]?.id ?? '';
      tab.send({ type: 'openEntry', id });
      tab.send({ type: 'useEntry', id });
      tab.send({ type: 'copyAs', format: 'python', text: good });
      await quiet(tab);
      expect(sentRequest().url).toBe('https://api.shop.test/dotenv-value-1?e=env-value-1');
      expect(api.clipboard).toHaveBeenCalledTimes(1);
      const output = JSON.stringify([
        tab.posted,
        host.progress.message.mock.calls,
        api.clipboard.mock.calls,
      ]);
      for (const value of [SECRET, 'dotenv-value-1', 'env-value-1']) {
        expect(output).not.toContain(value);
        expect(stored()).not.toContain(value);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('history', () => {
  it('useEntry gives the text and values back, without secrets', async () => {
    const tab = await openTab();
    const text = WITH_TOKEN.replace('carts', 'carts/${cart}');
    await setField(tab, text, 'token', SECRET);
    await setField(tab, text, 'cart', 'c1');
    await sendNow(tab, text);
    tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
    tab.send({ type: 'edit', text: 'GET https://x.test/${cart}' });
    tab.send({ type: 'setValue', name: 'cart', value: 'c2' });
    tab.send({ type: 'useEntry', id: tab.last('history')?.lines[0]?.id ?? '' });
    await quiet(tab);
    expect(tab.last('draft')).toEqual({ type: 'draft', text });
    expect(tab.last('api')?.server).toBe('https://api.shop.test');
    expect(tab.last('fields')?.fields).toMatchObject([
      { name: 'cart', value: 'c1' },
      { name: 'token', value: '', status: 'ok' },
    ]);
  });

  it('useEntry does not make the first server of the file a fixed choice', async () => {
    const tab = await openTab();
    await sendNow(tab, 'GET /carts');
    tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
    await sendNow(tab, 'GET /carts');
    const [staging, first] = tab.last('history')?.lines ?? [];
    tab.send({ type: 'useEntry', id: first?.id ?? '' });
    tab.document.type(SPEC.replaceAll('api.shop.test', 'new.shop.test'));
    await until(() => {
      expect(tab.last('api')?.server).toBe('https://new.shop.test');
    });
    tab.send({ type: 'useEntry', id: staging?.id ?? '' });
    await until(() => {
      expect(tab.last('api')?.server).toBe('https://staging.shop.test');
    });
  });

  it('opens, saves and deletes entries', async () => {
    const tab = await openTab();
    await sendNow(tab, 'GET https://api.shop.test/carts');
    await sendNow(tab, 'GET https://api.shop.test/two');
    const [second, first] = tab.last('history')?.lines ?? [];
    tab.send({ type: 'openEntry', id: first?.id ?? '' });
    await until(() => {
      expect(tab.last('entry')?.request).toBe('GET https://api.shop.test/carts');
    });
    const target = uriOf(folders.outside, 'carts.json');
    api.saveDialog.mockResolvedValue(target);
    tab.send({ type: 'save', id: first?.id ?? '', choice: 'body' });
    await until(() => {
      expect(readFileSync(target.fsPath, 'utf8')).toBe('{"id":1}');
    });
    expect(api.saveDialog.mock.calls[0]?.[0].defaultUri?.fsPath).toBe(
      uriOf(folder, 'carts.json').fsPath,
    );
    tab.send({ type: 'openResponse', id: first?.id ?? '' });
    await until(() => {
      expect(api.untitled).toHaveBeenCalledWith({
        content: '{\n  "id": 1\n}',
        language: 'json',
      });
    });
    tab.send({ type: 'deleteEntry', id: first?.id ?? '' });
    await until(() => {
      expect(tab.last('history')?.lines.map(({ id }) => id)).toEqual([second?.id]);
    });

    host.progress.message.mockResolvedValueOnce(undefined);
    tab.send({ type: 'clearHistory' });
    // The page gets the list again, so it knows that the question was answered.
    tab.posted.length = 0;
    await until(() => {
      expect(tab.last('history')?.lines).toHaveLength(1);
    });
    tab.send({ type: 'clearHistory' });
    await until(() => {
      expect(tab.last('history')?.lines).toEqual([]);
    });
  });

  it('shows the start of a body that could not be stored, and does not save it', async () => {
    const tab = await openTab();
    const value = '\\'.repeat(200) + 'x';
    await setField(tab, WITH_TOKEN, 'token', value);
    // The search for a value with so many backslashes takes too long in a text that is full of them.
    const body = 'a'.repeat(1_200_000) + ('\\'.repeat(199) + 'y').repeat(20_000);
    mocks.send.mockResolvedValue(responseOf(body, { headers: [['Content-Type', 'text/plain']] }));
    await sendNow(tab, WITH_TOKEN);
    const entry = tab.last('entry');
    expect(entry?.line.size).toBe(3);
    expect(entry?.body).toMatchObject({ cut: true, size: body.length });
    expect(entry?.body?.raw).toMatch(/^a{1000000,}$/);
    tab.send({ type: 'save', id: entry?.line.id ?? '', choice: 'all' });
    await until(() => {
      expect(warnings()).toEqual([expect.stringMatching(/^The body could not be stored/)]);
    });
    expect(api.saveDialog).not.toHaveBeenCalled();
    tab.send({ type: 'save', id: entry?.line.id ?? '', choice: 'headers' });
    await until(() => {
      expect(api.saveDialog).toHaveBeenCalled();
    });
  });
});

describe('copyAs', () => {
  it('copies the code and keeps the format', async () => {
    const tab = await openTab();
    tab.send({ type: 'copyAs', format: 'python', text: 'GET https://api.shop.test/a' });
    await until(() => {
      expect(api.clipboard).toHaveBeenCalledWith(
        expect.stringContaining('https://api.shop.test/a'),
      );
    });
    tab.send({ type: 'ready' });
    await quiet(tab);
    expect(tab.last('api')?.copyFormat).toBe('python');
  });

  it('writes the path of a file from the folder of the OpenAPI file', async () => {
    mkdirSync(path.join(folder, 'img'));
    writeFileSync(path.join(folder, 'img', 'photo.png'), 'x');
    const tab = await openTab();
    const text = "PUT https://api.shop.test/a\n\n${p:upload:'./img/photo.png'}";
    tab.send({ type: 'copyAs', format: 'curl', text });
    await until(() => {
      expect(api.clipboard).toHaveBeenCalledWith(expect.stringContaining("'@img/photo.png'\n"));
    });
    expect(JSON.stringify(api.clipboard.mock.calls)).not.toContain(path.basename(folder));
  });

  it('names only the empty fields that it needs', async () => {
    const tab = await openTab();
    const secret = '\nAuthorization: Bearer ${token:secret}\n\n${body}';
    for (const [address, names] of [
      ['https://${user:secret}@${host}/a/${id}', ['host']],
      ['${NO_SUCH_BASE:env}/a?q=${q}', ['NO_SUCH_BASE']],
    ] as const) {
      host.progress.message.mockClear();
      tab.send({ type: 'copyAs', format: 'curl', text: 'GET ' + address + secret });
      await until(() => {
        expect(tab.last('emptyFields')?.names).toEqual(names);
      });
      await quiet(tab);
      expect(warnings()).toEqual(['Fill in these fields first: ' + names.join()]);
    }
    expect(api.clipboard).not.toHaveBeenCalled();
    // Here no empty field is the reason.
    host.progress.message.mockClear();
    tab.send({ type: 'copyAs', format: 'curl', text: 'GET https://a b/${id}' });
    await until(() => {
      expect(warnings()).toEqual([expect.stringMatching(/^Line 1: /)]);
    });
  });

  it('shows a problem at its line', async () => {
    const tab = await openTab();
    tab.send({ type: 'copyAs', format: 'curl', text: 'GET https://a.test/\nbroken' });
    await until(() => {
      expect(tab.last('fields')?.problems).toMatchObject([{ line: 2 }]);
    });
    expect(api.clipboard).not.toHaveBeenCalled();
    expect(warnings()).toHaveLength(1);
  });
});

describe('$ref', () => {
  const REFS = `openapi: 3.1.0
paths:
  /inside: { $ref: './parts/inside.yaml' }
  /outside: { $ref: '../../../outside/secret.yaml' }
  /link: { $ref: './link.yaml' }
  /nul: { $ref: "./parts/inside.yaml\\0" }
`;
  const ITEM = 'get: { summary: One }\n';

  it('reads a $ref only inside of the workspace, also through links', async () => {
    mkdirSync(path.join(folder, 'parts'));
    writeFileSync(path.join(folder, 'parts', 'inside.yaml'), ITEM);
    writeFileSync(path.join(folders.outside, 'secret.yaml'), ITEM);
    symlinkSync(path.join(folders.outside, 'secret.yaml'), path.join(folder, 'link.yaml'));
    const tab = await openTab(REFS);
    const { endpoints, problems } = tab.last('api')?.info ?? {};
    expect(endpoints?.map(({ id }) => id)).toEqual(['GET /inside']);
    expect(problems).toHaveLength(3);
  });

  it('reads a $ref beside a file in no window folder, and none above it', async () => {
    folder = path.join(folders.outside, 'docs');
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'item.yaml'), ITEM);
    writeFileSync(path.join(folders.outside, 'item.yaml'), ITEM);
    const tab = await openTab(`openapi: 3.1.0
paths:
  /beside: { $ref: './item.yaml' }
  /above: { $ref: '../item.yaml' }
`);
    const { endpoints, problems } = tab.last('api')?.info ?? {};
    expect(endpoints?.map(({ id }) => id)).toEqual(['GET /beside']);
    expect(problems).toHaveLength(1);
  });

  it('reads the document again when such a file changes', async () => {
    mkdirSync(path.join(folder, 'parts'));
    const file = path.join(folder, 'parts', 'inside.yaml');
    writeFileSync(file, ITEM);
    const tab = await openTab(REFS);
    writeFileSync(file, ITEM + 'post: { summary: Two }\n');
    host.progress.watcher.fire(uriOf(file));
    await until(() => {
      expect(tab.last('api')?.info.endpoints).toHaveLength(2);
    });
  });
});

describe('.env files', () => {
  const TEXT = 'GET https://api.shop.test/\nX: ${KEY:dotenv}';
  const env = (name: string, text: string, place = folder): void => {
    writeFileSync(path.join(place, name), text);
  };

  it('lists only good files of the folder', async () => {
    env('.env', 'KEY=a');
    env('.env.staging', 'KEY=b');
    env('.env.example', 'KEY=c');
    env('.env.up', 'KEY=up-value', path.dirname(folder));
    mkdirSync(path.join(folder, 'down'));
    env('.env.down', 'KEY=down', path.join(folder, 'down'));
    env('.env.x', 'KEY=out-value', folders.outside);
    symlinkSync(path.join(folders.outside, '.env.x'), path.join(folder, '.env.link'));
    symlinkSync(path.join(folder, 'down', '.env.down'), path.join(folder, '.env.below'));
    const tab = await openTab();
    expect(tab.last('api')?.environments).toEqual({ names: ['', 'staging'], selected: '' });
    for (const name of ['up', 'down', 'below', 'link', 'example', '../x']) {
      tab.send({ type: 'setEnvironment', name });
    }
    await quiet(tab);
    expect(tab.last('api')?.environments.selected).toBe('');
  });

  it('shows the client when the folder cannot be listed', async () => {
    env('.env', 'KEY=a');
    host.readDirectory.mockRejectedValue(new Error('EACCES'));
    const tab = await openTab();
    expect(tab.last('api')?.environments).toEqual({ names: [] });
    expect(tab.last('draft')).toBeDefined();
    expect(warnings()).toEqual([]);
  });

  it('must be chosen when there is no .env', async () => {
    env('.env.staging', 'KEY=staging-value');
    const tab = await openTab();
    expect(tab.last('api')?.environments).toEqual({ names: ['staging'] });
    await sendNow(tab, TEXT, true);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(warnings()).toEqual(['KEY: Choose an environment first.']);
  });

  it('a missing variable stops the send, also with allowEmpty, although .env has it', async () => {
    env('.env', 'KEY=default-value');
    env('.env.staging', 'OTHER=1');
    const tab = await openTab();
    tab.send({ type: 'setEnvironment', name: 'staging' });
    await sendNow(tab, TEXT, true);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(warnings()).toEqual(['KEY is not in .env.staging.']);
  });

  it('a chosen file that was deleted stops the send, also after a new start', async () => {
    env('.env', 'KEY=default-value');
    env('.env.staging', 'KEY=staging-value');
    const tab = await openTab();
    tab.send({ type: 'setEnvironment', name: 'staging' });
    await quiet(tab);
    unlinkSync(path.join(folder, '.env.staging'));
    await sendNow(tab, TEXT, true);
    tab.close();
    const second = await openTab();
    expect(second.last('api')?.environments).toEqual({ names: [''], selected: 'staging' });
    await sendNow(second, TEXT, true);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(warnings()).toEqual(
      Array(2).fill('KEY: The file .env.staging is not there. Choose another environment.'),
    );
  });

  it('does not read a chosen file that became a link to another folder', async () => {
    const tab = await openTab();
    for (const target of [folders.outside, path.join(folder, 'down')]) {
      mkdirSync(target, { recursive: true });
      env('.env.x', 'KEY=other-value', target);
      env('.env.staging', 'KEY=staging-value');
      tab.send({ type: 'setEnvironment', name: 'staging' });
      await quiet(tab);
      unlinkSync(path.join(folder, '.env.staging'));
      symlinkSync(path.join(target, '.env.x'), path.join(folder, '.env.staging'));
      await sendNow(tab, TEXT, true);
      unlinkSync(path.join(folder, '.env.staging'));
    }
    expect(mocks.send).not.toHaveBeenCalled();
    expect(warnings()).toEqual(
      Array(2).fill('KEY: The file .env.staging is a link to another folder. It is not read.'),
    );
  });

  it('names the field, also when its name is a part of the problem', async () => {
    const tab = await openTab();
    await sendNow(tab, 'GET https://api.shop.test/${env:dotenv}', true);
    expect(warnings()).toEqual(['env: There is no .env file beside the OpenAPI file.']);
  });

  it('cannot be changed during a send', async () => {
    env('.env', 'KEY=value-one');
    env('.env.staging', 'KEY=value-two');
    const tab = await openTab();
    const answer = holdQuestions();
    tab.send({ type: 'send', text: TEXT, allowEmpty: false });
    await until(() => {
      expect(questions()).toHaveLength(1);
    });
    tab.posted.length = 0;
    tab.send({ type: 'setEnvironment', name: 'staging' });
    await until(() => {
      expect(tab.last('api')?.environments).toEqual({ names: ['', 'staging'], selected: '' });
    });
    answer();
    await until(() => {
      expect(tab.last('sending')?.active).toBe(false);
    });
    expect(sentRequest().headers).toEqual([['X', 'value-one']]);
    tab.send({ type: 'setEnvironment', name: 'staging' });
    await until(() => {
      expect(tab.last('api')?.environments.selected).toBe('staging');
    });
  });

  it('does not read a file over 1 MB', async () => {
    env('.env', 'KEY=big-value\n#' + 'x'.repeat(1024 * 1024));
    const tab = await openTab();
    await sendNow(tab, TEXT, true);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(warnings()).toEqual(['KEY: The file .env is larger than 1 MB.']);
  });

  it('is read again for each send, and a new value asks again', async () => {
    env('.env', 'KEY=value-one');
    env('.env.staging', 'KEY=value-three');
    const tab = await openTab();
    await sendNow(tab, TEXT);
    await sendNow(tab, TEXT);
    expect(questions()).toHaveLength(1);
    env('.env', 'KEY=value-two');
    await sendNow(tab, TEXT);
    expect(questions()).toHaveLength(2);
    tab.send({ type: 'setEnvironment', name: 'staging' });
    await sendNow(tab, TEXT);
    expect(questions()).toHaveLength(3);
    expect(mocks.send.mock.calls.map((_call, index) => sentRequest(index).headers[0]?.[1])).toEqual(
      ['value-one', 'value-one', 'value-two', 'value-three'],
    );
    expect(JSON.stringify(tab.posted) + stored() + JSON.stringify(questions())).not.toMatch(
      /value-(?:one|two|three)/,
    );
  });

  it('follows new files', async () => {
    const tab = await openTab();
    env('.env.new', 'KEY=1');
    host.progress.watcher.fire(uriOf(folder, '.env.new'));
    await until(() => {
      expect(tab.last('api')?.environments).toEqual({ names: ['new'] });
    });
  });
});

it('fills an unchanged request again for a new server, and leaves a changed one', async () => {
  const tab = await openTab();
  tab.send({ type: 'setServer', url: 'localhost:3000' });
  await quiet(tab);
  expect(tab.last('api')?.server).toBe('http://localhost:3000');
  expect(tab.last('filled')?.text).toBe('GET http://localhost:3000/carts');
  tab.send({ type: 'edit', text: 'GET http://localhost:3000/carts?a=1' });
  tab.send({ type: 'setServer', url: '' });
  await quiet(tab);
  expect(tab.last('api')?.server).toBe('https://api.shop.test');
  expect(tab.posted.filter(({ type }) => type === 'filled')).toHaveLength(1);
});

it('gives the details of an endpoint', async () => {
  const tab = await openTab();
  tab.send({ type: 'info', endpointId: 'GET /other' });
  tab.send({ type: 'info', endpointId: 'POST /carts' });
  await quiet(tab);
  expect(tab.posted.filter(({ type }) => type === 'info')).toMatchObject([
    { operation: { endpoint: { id: 'POST /carts' } } },
  ]);
});

it('sets aitoolbelt.isOpenApi for the active text editor only', async () => {
  const keys = (): unknown[] =>
    host.progress.executeCommand.mock.calls
      .filter(([command]) => command === 'setContext')
      .map(([, key, value]) => {
        expect(key).toBe('aitoolbelt.isOpenApi');
        return value;
      });
  const documentOf = async (name: string, text: string): Promise<FakeDocument> => {
    writeFileSync(path.join(folder, name), text);
    return openDocument(uriOf(folder, name));
  };
  const show = (document?: FakeDocument): void => {
    api.activeEditor = document && { document };
    api.activeEditorChanged.fire(api.activeEditor);
  };
  const good = await documentOf('a.yaml', SPEC);
  const other = await documentOf('b.json', '{}');
  registerOpenApiContext({ subscriptions: [] } as never);
  expect(keys()).toEqual([false]);
  show(good);
  expect(keys()).toEqual([false, true]);
  show(await documentOf('big.yaml', SPEC + '#'.repeat(5 * 1024 * 1024)));
  expect(keys()).toEqual([false, true, false]);
  show(await documentOf('a.md', SPEC));
  // Not active: nothing changes.
  good.type(SPEC + '# more');
  show(other);
  expect(keys()).toEqual([false, true, false]);
  other.type('{"openapi": "3.1.0"}');
  await until(() => {
    expect(keys()).toEqual([false, true, false, true]);
  });
  show(undefined);
  expect(keys().at(-1)).toBe(false);
});

it('has commands for both views', async () => {
  const uri = uriOf(folder, 'a.yaml');
  await openApiClient(uri);
  await openApiFileAsText(uri);
  await openApiClient(uriOf(folder, 'a.txt'));
  expect(host.progress.executeCommand.mock.calls).toEqual([
    ['vscode.openWith', uri, 'aitoolbelt.apiClient', 1],
    ['vscode.openWith', uri, 'default', 1],
  ]);
  expect(warnings()).toEqual(['Open a JSON or YAML file first, then run the command again.']);
});

it('has no watcher and no listener after the tab is closed', async () => {
  const counts = (): number[] =>
    [
      host.progress.watcher,
      host.progress.changeDocument,
      host.saved,
      ui.trust,
      api.foldersChanged,
    ].map((emitter) => emitter.count);
  const before = counts();
  const tab = await openTab(SPEC + "  /other: { $ref: './other.yaml' }\n");
  tab.send({ type: 'edit', text: "GET https://a.test/${S:script:'./s.ts'}${f:file}" });
  await quiet(tab);
  counts().forEach((count, index) => {
    expect(count).toBeGreaterThan(before[index] ?? 0);
  });
  // Two watchers of the tab: .env files and files of a "$ref".
  expect(host.progress.watcher.count).toBe(2);
  tab.close();
  expect(counts()).toEqual(before);
  const count = tab.posted.length;
  tab.document.type(SPEC);
  await quiet(tab);
  expect(tab.posted).toHaveLength(count);
  expect(counts()).toEqual(before);
});

describe('workflows', () => {
  const WORKFLOWS = JSON.stringify({
    version: 1,
    workflows: [
      { id: 'buy', title: 'Buy', steps: [{ id: 'load', type: 'request', request: 'GET /carts' }] },
    ],
  });
  const send = (tab: Tab, message: WorkflowsFromWebview): void => {
    tab.send({ type: 'workflows', message });
  };
  const posted = (tab: Tab): WorkflowsToWebview[] =>
    tab.posted.flatMap((item) => (item.type === 'workflows' ? [item.message] : []));
  const lastFile = (tab: Tab) => posted(tab).findLast((item) => item.type === 'file');

  it('says nothing about them until the page asks', async () => {
    writeFileSync(path.join(folder, 'api.http-workflows'), WORKFLOWS);
    const tab = await openTab();
    await quiet(tab);
    expect(posted(tab)).toEqual([]);
  });

  it('shows the file beside the OpenAPI file, with the server that is chosen in the client', async () => {
    writeFileSync(path.join(folder, 'api.http-workflows'), WORKFLOWS);
    const tab = await openTab();
    send(tab, { type: 'ready' });
    await until(() => {
      expect(lastFile(tab)).toMatchObject({
        name: 'api.http-workflows',
        workflows: [{ id: 'buy' }],
        server: 'https://api.shop.test',
      });
    });
    tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
    await until(() => {
      expect(lastFile(tab)).toMatchObject({ server: 'https://staging.shop.test' });
    });
  });

  const linkTo = (openapi: string, request = 'GET /carts'): string =>
    JSON.stringify({
      version: 1,
      openapi,
      workflows: [{ id: 'buy', title: 'Buy', steps: [{ id: 'load', type: 'request', request }] }],
    });

  it('uses the OpenAPI file of the link, also in the client of another one', async () => {
    mkdirSync(path.join(folder, 'docs'));
    writeFileSync(
      path.join(folder, 'docs', 'other.yaml'),
      SPEC.replaceAll('shop.test', 'other.test'),
    );
    writeFileSync(path.join(folder, 'docs', '.env'), 'KEY=of-docs\n');
    writeFileSync(path.join(folder, '.env'), 'KEY=of-client\n');
    writeFileSync(
      path.join(folder, 'api.http-workflows'),
      linkTo('docs/other.yaml', 'GET /carts\nX-Key: ${KEY:dotenv}'),
    );
    parts.showReview = async ({ key, workflow, hash, hosts }) => {
      await parts.approvals.approve(key, workflow.id, hash, hosts, workflow);
      return 'approved';
    };
    const tab = await openTab();
    tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
    send(tab, { type: 'ready' });
    await until(() => {
      expect(lastFile(tab)).toMatchObject({ server: 'https://api.other.test' });
    });
    send(tab, { type: 'run', workflow: 'buy', allowEmpty: false });
    await until(() => {
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    expect(sentRequest().url).toBe('https://api.other.test/carts');
    expect(sentRequest().headers).toContainEqual(['X-Key', 'of-docs']);
  });

  it('uses the server of the client when the link leads to its own file', async () => {
    writeFileSync(path.join(folder, 'api.http-workflows'), linkTo('./api.yaml'));
    const tab = await openTab();
    tab.send({ type: 'setServer', url: 'https://staging.shop.test' });
    send(tab, { type: 'ready' });
    await until(() => {
      expect(lastFile(tab)).toMatchObject({ server: 'https://staging.shop.test' });
    });
  });

  it('uses the OpenAPI file of the link also in no window folder', async () => {
    folder = folders.outside;
    writeFileSync(path.join(folder, 'other.yaml'), SPEC.replaceAll('shop.test', 'other.test'));
    writeFileSync(path.join(folder, 'api.http-workflows'), linkTo('./other.yaml'));
    const tab = await openTab();
    send(tab, { type: 'ready' });
    await until(() => {
      expect(lastFile(tab)).toMatchObject({ server: 'https://api.other.test' });
    });
  });

  it.each(['missing.yaml', '../../../outside/api.yaml'])(
    'has no server with the link %s, and says what to add',
    async (link) => {
      writeFileSync(path.join(folders.outside, 'api.yaml'), SPEC);
      writeFileSync(path.join(folder, 'api.http-workflows'), linkTo(link));
      const tab = await openTab();
      send(tab, { type: 'ready' });
      await until(() => {
        expect(lastFile(tab)).toBeDefined();
      });
      expect(lastFile(tab)).not.toHaveProperty('server');
      send(tab, { type: 'run', workflow: 'buy', allowEmpty: false });
      await until(() => {
        expect(warnings().at(-1)).toContain('there is no server');
      });
      expect(mocks.send).not.toHaveBeenCalled();
    },
  );

  describe('of linked files in .aitools/api', () => {
    const linked = (tab: Tab) => posted(tab).filter((item) => item.type === 'linked');
    const place = (name: string): string =>
      path.join(folders.env, 'workspace', '.aitools', 'api', name);
    const put = (name: string): void => {
      mkdirSync(path.dirname(place(name)), { recursive: true });
      writeFileSync(place(name), linkTo('../../prompts/api.yaml'));
    };
    const openWorkflows = async (): Promise<Tab> => {
      const tab = await openTab();
      send(tab, { type: 'ready' });
      await until(() => {
        expect(linked(tab)).toHaveLength(1);
      });
      return tab;
    };
    const opened = (): unknown[][] =>
      host.progress.executeCommand.mock.calls.filter(([command]) => command === 'vscode.openWith');

    it('lists them, and new ones without a reload. Many changes lead to one list', async () => {
      put('b.http-workflows');
      const tab = await openWorkflows();
      const file = (name: string) => ({ name, titles: ['Buy'], more: 0 });
      expect(linked(tab)).toEqual([
        { type: 'linked', files: [file('b.http-workflows')], isVisibleToAgents: false },
      ]);
      for (const name of ['a.http-workflows', 'c.http-workflows']) {
        put(name);
        host.progress.watcher.fire(uriOf(place(name)));
        host.progress.watcher.fire(uriOf(place(name)));
      }
      await quiet(tab);
      expect(linked(tab)).toHaveLength(2);
      expect(linked(tab)[1]?.files).toEqual(
        ['a.http-workflows', 'b.http-workflows', 'c.http-workflows'].map(file),
      );
    });

    it('opens one in the editor "API Workflows", and nothing for a wrong number', async () => {
      put('b.http-workflows');
      const tab = await openWorkflows();
      send(tab, { type: 'openLinked', index: 1, name: 'b.http-workflows' });
      send(tab, { type: 'openLinked', index: 0, name: 'b.http-workflows' });
      await until(() => {
        expect(opened()).toHaveLength(1);
      });
      await quiet(tab);
      const [[, uri, viewType, column] = []] = opened();
      expect((uri as { fsPath: string }).fsPath).toBe(uriOf(place('b.http-workflows')).fsPath);
      expect([viewType, column]).toEqual(['aitoolbelt.httpWorkflows', 1]);
      expect(opened()).toHaveLength(1);
    });

    it('opens nothing when another file is at this place now, and sends the new list', async () => {
      put('b.http-workflows');
      const tab = await openWorkflows();
      put('a.http-workflows');
      send(tab, { type: 'openLinked', index: 0, name: 'old.http-workflows' });
      await until(() => {
        expect(linked(tab)).toHaveLength(2);
      });
      expect(linked(tab)[1]?.files.map(({ name }) => name)).toEqual([
        'a.http-workflows',
        'b.http-workflows',
      ]);
      // The click on "b" was on its way when the list changed.
      send(tab, { type: 'openLinked', index: 0, name: 'b.http-workflows' });
      await until(() => {
        expect(linked(tab)).toHaveLength(3);
      });
      expect(opened()).toEqual([]);
    });

    it('says if agents can see the neighbor file', async () => {
      expect(linked(await openWorkflows())).toMatchObject([{ isVisibleToAgents: false }]);
      mkdirSync(place(''), { recursive: true });
      folder = place('');
      expect(linked(await openWorkflows())).toMatchObject([{ isVisibleToAgents: true }]);
    });

    it('says it again when the user turns the files of open tabs off or on', async () => {
      let isOn = true;
      setSharedFiles({ isShared: () => Promise.resolve(isOn) } as never);
      try {
        const tab = await openWorkflows();
        expect(linked(tab)).toMatchObject([{ isVisibleToAgents: true }]);
        const change = (name: string): void => {
          api.settingsChanged.fire({ affectsConfiguration: (section: string) => section === name });
        };
        change('aitoolbelt.openTabs.warnOnClose');
        await quiet(tab);
        expect(linked(tab)).toHaveLength(1);

        isOn = false;
        change('aitoolbelt.openTabs.share');
        await until(() => {
          expect(linked(tab)).toHaveLength(2);
        });
        expect(linked(tab)[1]).toMatchObject({ isVisibleToAgents: false });
      } finally {
        setSharedFiles(undefined);
      }
    });

    it('has none without a coding environment, and says nothing about agents', async () => {
      put('b.http-workflows');
      host.progress.folders = [{ uri: uriOf(folder), name: 'prompts' }];
      expect(linked(await openWorkflows())).toEqual([
        { type: 'linked', files: [], isVisibleToAgents: true },
      ]);
    });

    it('has no watcher after the tab is closed', async () => {
      const before = host.progress.watcher.count;
      const tab = await openWorkflows();
      expect(host.progress.watcher.count).toBeGreaterThan(before);
      host.progress.watcher.fire(uriOf(place('b.http-workflows')));
      tab.close();
      await quiet(tab);
      expect(host.progress.watcher.count).toBe(before);
      expect(linked(tab)).toHaveLength(1);
    });
  });

  it('creates the file with the first workflow', async () => {
    const tab = await openTab();
    send(tab, { type: 'ready' });
    await until(() => {
      expect(posted(tab)).toContainEqual({ type: 'none' });
    });
    send(tab, {
      type: 'apply',
      request: 1,
      operation: { op: 'addWorkflow', workflow: { id: 'buy', title: 'Buy', steps: [] } },
    });
    await until(() => {
      expect(posted(tab)).toContainEqual({ type: 'applied', request: 1 });
    });
    const text = readFileSync(path.join(folder, 'api.http-workflows'), 'utf8');
    expect(JSON.parse(text)).toMatchObject({ workflows: [{ id: 'buy' }] });
  });
});
