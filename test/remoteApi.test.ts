// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS } from '../src/boards/types';
import { listen } from '../src/bridge/httpApi';
import type { ProgressRecord, TaskStatus } from '../src/progress/types';
import { COOKIE, hashSecret, newSecret, SESSION_MS, CODE_MS } from '../src/remote/access';
import { remoteCards } from '../src/remote/cards';
import { makeCertificate } from '../src/remote/certificate';
import { createHostApi, type HostOptions } from '../src/remote/hostApi';
import { listenPublic } from '../src/remote/listener';
import { MAX_IMAGES_BODY_BYTES, readObject, RequestError } from '../src/remote/messages';
import { hashPassword } from '../src/remote/password';
import { REMOTE_STRINGS, type PageState } from '../src/remote/protocol';
import { RemoteStore } from '../src/remote/store';
import {
  KEY_HEADER,
  MAX_IMAGE_BYTES,
  type CloseKind,
  type TerminalScreenView,
  type TerminalView,
  type WindowEntry,
  type WindowView,
} from '../src/remote/types';
import {
  connectWindow,
  serveWindow,
  type RemoteEvent,
  type WindowActions,
} from '../src/remote/windowApi';
import { TerminalScreen } from '../src/terminals/screen';

const USER = 'Ada';
const PASSWORD = 'correct horse';
const COMPUTER = 'secret-computer';
const FILE = 'Übung #1/50% neu.ts';
const TOKEN = 'token-of-window-b';
const MINUTE_MS = 60_000;
/** Plays the network address. macOS has only 127.0.0.1 on its loopback interface. */
const NETWORK = '127.0.0.2';
const hasNetwork = process.platform !== 'darwin';

let passwordHash: string;
let folder: string;
let clock: number;
let store: RemoteStore;
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(async () => {
  clock = Date.now();
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-api-'));
  await fs.mkdir(path.join(folder, 'page'));
  await fs.writeFile(path.join(folder, 'page', 'index.js'), 'let page;');
  await fs.writeFile(path.join(folder, 'page', 'index.css'), 'body {}');
  await fs.writeFile(path.join(folder, 'extension.js'), 'secret');
  store = new RemoteStore(path.join(folder, 'store'), () => clock);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  await fs.rm(folder, { recursive: true, force: true });
});

const TERMINAL: TerminalView = {
  id: 'terminal-1',
  name: '* Fix the cart',
  agent: 'Claude Code',
  isRunning: true,
  show: 'screen',
  canType: true,
  canAttach: true,
};
const SCREEN: TerminalScreenView = {
  version: 'abc-1',
  cols: 80,
  first: 3,
  end: 5,
  lines: [
    { index: 3, parts: [{ text: '<b>ä', fg: 1, bg: '#010203', style: 'bdiuv' }, { text: ' ok' }] },
    { index: 4, parts: [] },
  ],
  isWhole: true,
  isCut: false,
  canBeWrong: false,
};

function viewOf(id: string, name: string, focusedAt: number): WindowView {
  return {
    id,
    name,
    isFocused: false,
    focusedAt,
    folders: [{ name, path: `/projects/${name}` }],
    groups: [
      [
        {
          id: `tab-${id}`,
          label: 'a.ts',
          icon: 'code',
          hasText: true,
          isUnsaved: false,
          isActive: true,
          close: 'saved',
        },
      ],
    ],
    terminals: [TERMINAL],
  };
}

const PICTURE = { type: 'image/png', data: 'iVBORw0KGgo=' };

/** Remembers its calls. */
class FakeWindow implements WindowActions {
  readonly calls: unknown[][] = [];

  constructor(private readonly own: WindowView) {}

  view(): Promise<WindowView> {
    return Promise.resolve(this.own);
  }
  text: WindowActions['text'] = (tabId) => {
    this.calls.push(['text', tabId]);
    return Promise.resolve(
      tabId === 'terminal'
        ? { ok: false, error: 'no-text' }
        : {
            ok: true,
            value: { label: 'a.ts', language: '', fileName: 'a.ts', text: 'ä\n', isCut: false },
          },
    );
  };
  close: WindowActions['close'] = (tabId, expected: CloseKind) => {
    this.calls.push(['close', tabId, expected]);
    return Promise.resolve(
      expected === 'saved' ? { ok: true, value: undefined } : { ok: false, error: 'changed' },
    );
  };
  folder: WindowActions['folder'] = (index, below) => {
    this.calls.push(['folder', index, below]);
    return Promise.resolve({
      ok: true,
      value: { entries: [{ name: FILE, isFolder: false, isOpen: false }] },
    });
  };
  find: WindowActions['find'] = (query) => {
    this.calls.push(['find', query]);
    return query === 'broken'
      ? Promise.reject(new Error('The search failed in /projects.'))
      : Promise.resolve([{ folder: 0, path: FILE }]);
  };
  open: WindowActions['open'] = (index, below) => {
    this.calls.push(['open', index, below]);
    return Promise.resolve({ ok: true, value: { tabId: 'new' } });
  };
  image: WindowActions['image'] = (tabId, src) => {
    this.calls.push(['image', tabId, src]);
    return Promise.resolve({ ok: true, value: PICTURE });
  };
  openLink: WindowActions['openLink'] = (tabId, src) => {
    this.calls.push(['openLink', tabId, src]);
    return Promise.resolve({ ok: true, value: { tabId: 'linked' } });
  };
  screen: WindowActions['screen'] = (id, since) => {
    this.calls.push(['screen', id, since]);
    return id === 'broken'
      ? Promise.reject(new Error('Docker said: secret output'))
      : Promise.resolve({ ok: true, value: SCREEN });
  };
  sendText: WindowActions['sendText'] = (id, text, images) => {
    this.calls.push(['sendText', id, text, ...(images ? [images] : [])]);
    return Promise.resolve(
      id === 'hidden'
        ? { ok: false, error: 'not-shown' }
        : id === 'shell'
          ? { ok: false, error: 'no-image' }
          : { ok: true, value: undefined },
    );
  };
  sendKey: WindowActions['sendKey'] = (id, key) => {
    this.calls.push(['sendKey', id, key]);
    return Promise.resolve({ ok: true, value: undefined });
  };
  closeTerminal: WindowActions['closeTerminal'] = (id) => {
    this.calls.push(['closeTerminal', id]);
    return Promise.resolve(
      id === 'gone' ? { ok: false, error: 'gone' } : { ok: true, value: undefined },
    );
  };
}

const entryOf = (id: string, port: number, token = TOKEN): WindowEntry => ({
  id,
  port,
  token,
  updatedAt: 0,
  focusedAt: 0,
});

interface Host {
  port: number;
  a: FakeWindow;
  b: FakeWindow;
  /** Messages of other windows go here. */
  internalPort: number;
  api: ReturnType<typeof createHostApi>;
}

/** Window "a" is the host, "b" is another window behind a real internal server. */
async function startHost(options: Partial<HostOptions> = {}): Promise<Host> {
  const a = new FakeWindow(viewOf('a', 'shop', 1));
  const b = new FakeWindow(viewOf('b', 'website', 2));
  const noHost = { event: () => undefined, forward: () => Promise.resolve(undefined) };
  const serverB = await serveWindow(b, TOKEN, noHost);
  cleanups.push(() => serverB.close());
  const windows = new Map<string, WindowActions>([
    ['a', a],
    ['b', connectWindow(entryOf('b', serverB.port))],
  ]);
  const api = createHostApi({
    store,
    userName: USER,
    passwordHash: () => Promise.resolve(passwordHash),
    known: () => ({ computerName: COMPUTER, address: NETWORK }),
    windows: () => Promise.resolve(windows),
    progress: () => [],
    strings: () => ({
      'Sign In': 'An"melden',
      'This address does not work here. Open the address that the page "Remote Control" in VS Code shows.':
        'Falsche Adresse <1>',
    }),
    language: 'de',
    pageFolder: path.join(folder, 'page'),
    now: () => clock,
    ...options,
  });
  cleanups.push(() => {
    api.close();
  });
  const server = await listen(api.handler, ['127.0.0.1']);
  cleanups.push(() => server.close());
  const internal = await serveWindow(a, TOKEN, {
    event: (event) => {
      api.send(event);
    },
    forward: () => Promise.resolve('https://abc-1.euw.devtunnels.ms'),
  });
  cleanups.push(() => internal.close());
  return { port: server.port, a, b, internalPort: internal.port, api };
}

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

interface Call {
  method?: string;
  headers?: http.OutgoingHttpHeaders;
  body?: string;
  address?: string;
  secure?: boolean;
}

function open(port: number, target: string, call: Call = {}): Promise<http.IncomingMessage> {
  const { method = 'GET', headers = {}, body, address = '127.0.0.1', secure = false } = call;
  return new Promise((resolve, reject) => {
    // node:http sends the path as it is, fetch would change "/../".
    const options = { host: address, port, path: target, method, headers, agent: false } as const;
    const request = secure
      ? https.request({ ...options, rejectUnauthorized: false }, resolve)
      : http.request(options, resolve);
    request.on('error', reject);
    request.end(body);
  });
}

async function ask(port: number, target: string, call: Call = {}): Promise<Answer> {
  const response = await open(port, target, call);
  const chunks: Buffer[] = [];
  for await (const chunk of response) {
    chunks.push(chunk as Buffer);
  }
  return {
    status: response.statusCode ?? 0,
    headers: response.headers,
    text: Buffer.concat(chunks).toString('utf8'),
  };
}

function post(port: number, target: string, body: unknown, call: Call = {}): Promise<Answer> {
  return ask(port, target, {
    ...call,
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      'Content-Type': 'application/json',
      ...call.headers,
    },
  });
}

const signIn = (port: number, password = PASSWORD, user = USER): Promise<Answer> =>
  post(port, '/api/sign-in', { user, password });

const cookieOf = (answer: Answer): string => answer.headers['set-cookie']?.[0]?.split(';')[0] ?? '';

async function newCode(): Promise<string> {
  const code = newSecret(16);
  await store.addCode(hashSecret(code), clock + CODE_MS);
  return code;
}

/** The headers of a phone that is signed in. */
interface Phone extends Record<string, string> {
  Cookie: string;
  [KEY_HEADER]: string;
}

const phoneOf = (answer: Answer): Phone => ({
  Cookie: cookieOf(answer),
  [KEY_HEADER]: (JSON.parse(answer.text) as { key: string }).key,
});

async function session(port: number): Promise<Phone> {
  const answer = await post(port, '/api/sign-in', { code: await newCode() });
  expect(answer.status).toBe(200);
  return phoneOf(answer);
}

/** All that need the key: everything below /api/ except the sign-in and the events. */
const KEY_ROUTES: readonly [target: string, body?: object | undefined][] = [
  ['/api/state'],
  ['/api/windows/a/tabs/tab-a/text'],
  ['/api/windows/a/files?folder=0&path='],
  ['/api/windows/b/find?query=a'],
  ['/api/unknown'],
  ['/api/windows/a/tabs/tab-a/close', { expected: 'saved' }],
  ['/api/windows/a/open', { folder: 0, path: 'a.ts' }],
  ['/api/windows/a/tabs/tab-a/image?src=a.png'],
  ['/api/windows/a/tabs/tab-a/open', { src: 'a.md' }],
  ['/api/windows/a/terminals/t1/screen'],
  ['/api/windows/a/terminals/t1/text', { text: 'ls' }],
  ['/api/windows/a/terminals/t1/key', { key: 'enter' }],
  ['/api/windows/a/terminals/t1/close', {}],
  // The last one: with the right key, it ends the session.
  ['/api/sign-out', {}],
];
const call = (
  port: number,
  [target, body]: (typeof KEY_ROUTES)[number],
  headers: http.OutgoingHttpHeaders = {},
): Promise<Answer> =>
  body === undefined ? ask(port, target, { headers }) : post(port, target, body, { headers });

const errorOf = (answer: Answer): unknown => (JSON.parse(answer.text) as { error: unknown }).error;

interface Stream {
  text(): string;
  isEnded(): boolean;
  response: http.IncomingMessage;
}

async function openEvents(port: number, headers: http.OutgoingHttpHeaders): Promise<Stream> {
  const response = await open(port, '/api/events', { headers });
  expect(response.statusCode).toBe(200);
  let text = '';
  let isEnded = false;
  response.on('data', (chunk: Buffer) => {
    text += chunk.toString('utf8');
  });
  response.on('error', () => undefined);
  response.on('close', () => {
    isEnded = true;
  });
  cleanups.push(() => {
    response.destroy();
  });
  return { text: () => text, isEnded: () => isEnded, response };
}

/** A window that gives this value for each call. */
async function windowThatAnswers(value: () => unknown): Promise<WindowActions> {
  const server = await listen(
    (_req, res) => {
      res.end(JSON.stringify({ value: value() }));
    },
    ['127.0.0.1'],
  );
  cleanups.push(() => server.close());
  return connectWindow(entryOf('b', server.port));
}

const waitUntil = (check: () => void, timeout = 5_000): Promise<void> =>
  vi.waitFor(check, { timeout });
const waitUntilAsync = (check: () => Promise<void>): Promise<void> =>
  vi.waitFor(check, { timeout: 5_000 });

describe('before the login', () => {
  it('answers 401 on every route and tells no names', async () => {
    const { port, a, b } = await startHost();
    const answers = await Promise.all([
      ask(port, '/api/events'),
      ...KEY_ROUTES.map((route) => call(port, route)),
    ]);
    expect(answers.map(({ status }) => status)).toEqual(answers.map(() => 401));
    answers.push(await ask(port, '/'), await signIn(port, 'wrong'));
    for (const { text, headers } of answers) {
      expect(text + JSON.stringify(headers)).not.toMatch(/ada|shop|website|secret-computer/i);
    }
    expect([...a.calls, ...b.calls]).toEqual([]);
  });

  it('gives the page its texts and strict headers', async () => {
    const { port } = await startHost();
    const { status, headers, text } = await ask(port, '/');
    expect(status).toBe(200);
    const nonce = /data-nonce="([^"]+)"/.exec(text)?.[1] ?? '';
    expect(nonce).toHaveLength(24);
    expect(headers['content-security-policy']).toBe(
      `default-src 'none'; script-src 'self'; style-src 'self' 'nonce-${nonce}'; font-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    );
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(text).toContain('<html lang="de">');
    expect(text).toContain('An\\&quot;melden');
    expect((await ask(port, '/')).text).not.toContain(nonce);
  });

  it('does not send a file again that the phone has', async () => {
    const { port } = await startHost();
    const first = await ask(port, '/assets/index.js');
    const etag = first.headers.etag ?? '';
    expect(etag).toMatch(/^"[\w-]+"$/);
    const again = await ask(port, '/assets/index.js', { headers: { 'If-None-Match': etag } });
    expect([again.status, again.text, again.headers.etag]).toEqual([304, '', etag]);
    // A tunnel that compresses makes the tag weak.
    const weak = { 'If-None-Match': `W/${etag}` };
    expect((await ask(port, '/assets/index.js', { headers: weak })).status).toBe(304);

    await fs.writeFile(path.join(folder, 'page', 'index.js'), 'let newPage;');
    const update = await ask(port, '/assets/index.js', { headers: { 'If-None-Match': etag } });
    expect([update.status, update.text]).toEqual([200, 'let newPage;']);
  });

  it('gives only files of the page', async () => {
    const { port } = await startHost();
    const script = await ask(port, '/assets/index.js');
    expect(script.text).toBe('let page;');
    expect(script.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect((await ask(port, '/assets/index.css')).headers['content-type']).toMatch(/^text\/css/);
    for (const target of [
      '/assets/../extension.js',
      '/assets/%2e%2e/extension.js',
      '/assets/..%2fextension.js',
      '/assets/',
      '/extension.js',
    ]) {
      expect((await ask(port, target)).status, target).toBe(404);
    }
  });
});

describe('sign in', () => {
  it('gives a cookie for the right password, and the state has all windows', async () => {
    const { port } = await startHost();
    const answer = await signIn(port, PASSWORD, 'ADA');
    expect(answer.status).toBe(200);
    expect(answer.headers['set-cookie']?.[0]).toMatch(
      /^aitoolbelt_remote_http=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=604800$/,
    );
    const state = await ask(port, '/api/state', { headers: phoneOf(answer) });
    expect(state.headers['cache-control']).toBe('no-store');
    const { windows, cards, isInputAllowed } = JSON.parse(state.text) as PageState;
    expect(isInputAllowed).toBe(false);
    expect(windows).toEqual([viewOf('b', 'website', 2), viewOf('a', 'shop', 1)]);
    expect(cards).toEqual([]);
  });

  it('gives a key of its own, and keeps only its hash', async () => {
    const { port } = await startHost();
    const answer = await signIn(port);
    expect(answer.headers['cache-control']).toBe('no-store');
    const { key, ...rest } = JSON.parse(answer.text) as { key: string };
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(rest).toEqual({});
    expect(answer.headers['set-cookie']?.join()).not.toContain(key);
    expect((await store.sessions())[0]?.keyHash).toBe(hashSecret(key));
    const files = await fs.readdir(folder, { recursive: true, withFileTypes: true });
    for (const file of files.filter((entry) => entry.isFile())) {
      const text = await fs.readFile(path.join(file.parentPath, file.name), 'utf8');
      expect(text, file.name).not.toContain(key);
    }
  });

  it('makes each try wait after 5 wrong ones, but not a QR code', async () => {
    const { port } = await startHost();
    for (const [password, user] of [
      ['wrong', USER],
      ['wrong', USER],
      ['wrong', USER],
      ['wrong', USER],
      [PASSWORD, 'Bob'],
    ] as const) {
      const answer = await signIn(port, password, user);
      expect([answer.status, errorOf(answer)]).toEqual([401, 'wrong']);
    }
    const blocked = await signIn(port);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('30');

    await session(port);
    expect((await signIn(port)).status).toBe(429);

    clock += 30_000;
    expect((await signIn(port)).status).toBe(200);
  });

  it('keeps the limit when many tries come at the same time', async () => {
    const { port } = await startHost();
    const answers = await Promise.all(Array.from({ length: 30 }, () => signIn(port, 'wrong')));
    const count = (wanted: number): number =>
      answers.filter(({ status }) => status === wanted).length;
    expect([count(401), count(429)]).toEqual([5, 25]);
    for (const { status, headers } of answers) {
      expect(headers['retry-after'] !== undefined).toBe(status === 429);
    }
  });

  it('refuses more than 10 waiting checks at once', async () => {
    const hash = Promise.withResolvers<string>();
    const { port } = await startHost({ passwordHash: () => hash.promise });
    const refused: Answer[] = [];
    const all = Array.from({ length: 12 }, async () => {
      const answer = await signIn(port);
      if (answer.status === 429) {
        refused.push(answer);
      }
      return answer.status;
    });
    await waitUntil(() => {
      expect(refused.map(({ headers }) => headers['retry-after'])).toEqual(['1', '1']);
    });
    hash.resolve(passwordHash);
    expect((await Promise.all(all)).filter((status) => status === 200)).toHaveLength(10);
  });

  it('goes on after a check that failed', async () => {
    const hash = vi.fn(() => Promise.resolve<string | undefined>(passwordHash));
    hash.mockRejectedValueOnce(new Error('No SecretStorage for Ada.'));
    const { port } = await startHost({ passwordHash: hash });
    const failed = await signIn(port);
    expect([failed.status, failed.text]).toEqual([500, '{"error":"failed"}']);
    expect((await signIn(port)).status).toBe(200);
  });

  it('refuses the old password when it changes during the check', async () => {
    const next = await hashPassword('another horse');
    // The first read is for the check, the second one comes right before the session is written.
    const hash = vi.fn(() => Promise.resolve<string | undefined>(next));
    const { port } = await startHost({ passwordHash: hash });
    // More than the 5 wrong tries: this must not count as one.
    for (let count = 0; count < 6; count++) {
      hash.mockResolvedValueOnce(passwordHash);
      const answer = await signIn(port);
      expect([answer.status, errorOf(answer)]).toEqual([401, 'wrong']);
      expect(answer.headers['set-cookie']).toBeUndefined();
    }
    expect(await store.sessions()).toEqual([]);
    expect((await signIn(port, 'another horse')).status).toBe(200);
  });

  it('refuses the old password when it changes while the list of devices is locked', async () => {
    let hash = passwordHash;
    const { port } = await startHost({ passwordHash: () => Promise.resolve(hash) });
    const next = await hashPassword('another horse');
    let answer: Promise<Answer> | undefined;
    await store.changeSessions(async (all) => {
      answer = signIn(port);
      // The check is done after this time, and the sign-in waits for the lock.
      await new Promise((resolve) => setTimeout(resolve, 700));
      hash = next;
      return [...all];
    });
    expect((await answer)?.status).toBe(401);
    expect(await store.sessions()).toEqual([]);
  });

  it('refuses everybody when there is no password', async () => {
    const { port } = await startHost({ passwordHash: () => Promise.resolve(undefined) });
    expect((await signIn(port, '')).status).toBe(401);
  });

  it('takes a code once and for 5 minutes', async () => {
    const { port } = await startHost();
    const code = await newCode();
    expect((await post(port, '/api/sign-in', { code })).status).toBe(200);
    const second = await post(port, '/api/sign-in', { code });
    expect([second.status, errorOf(second)]).toEqual([401, 'wrong']);
    const old = await newCode();
    clock += CODE_MS + 1;
    expect((await post(port, '/api/sign-in', { code: old })).status).toBe(401);
  });

  it('replaces the session of a phone that signs in again', async () => {
    const { port } = await startHost();
    const headers = await session(port);
    const again = await post(port, '/api/sign-in', { code: await newCode() }, { headers });
    expect(again.status).toBe(200);
    expect(await store.sessions()).toHaveLength(1);
    expect((await ask(port, '/api/state', { headers })).status).toBe(401);
  });

  it('refuses a wrong body', async () => {
    const { port } = await startHost();
    for (const body of [
      null,
      [],
      {},
      { user: USER },
      { user: USER, password: 1 },
      { user: USER, password: 'x'.repeat(2_000) },
      { code: ['a'] },
      { code: 'x'.repeat(2_000) },
    ]) {
      expect((await post(port, '/api/sign-in', body)).status, JSON.stringify(body)).toBe(400);
    }
    const large = await post(port, '/api/sign-in', { code: 'x'.repeat(70_000) });
    expect(large.status).toBe(413);
  });
});

describe('sessions', () => {
  it('end after 7 days without use, and use keeps them', async () => {
    const { port } = await startHost();
    const headers = await session(port);
    clock += SESSION_MS - 1;
    expect((await ask(port, '/api/state', { headers })).status).toBe(200);
    clock += SESSION_MS - 1;
    expect((await ask(port, '/api/state', { headers })).status).toBe(200);
    clock += SESSION_MS + 1;
    expect((await ask(port, '/api/state', { headers })).status).toBe(401);
  });

  it('write the time at most once per minute, and send the cookie again then', async () => {
    const { port } = await startHost();
    const headers = await session(port);
    const change = vi.spyOn(store, 'changeSessions');
    clock += MINUTE_MS - 1;
    const early = await ask(port, '/api/state', { headers });
    expect(early.headers['set-cookie']).toBeUndefined();
    expect(change).not.toHaveBeenCalled();
    clock += 1;
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => ask(port, '/api/state', { headers })),
    );
    expect(change).toHaveBeenCalledTimes(1);
    expect(answers.map(cookieOf).filter((cookie) => cookie !== '')).toEqual([headers.Cookie]);
    expect((await store.sessions())[0]?.usedAt).toBe(clock);
  });

  it('still answer when the time cannot be written', async () => {
    const { port } = await startHost();
    const headers = await session(port);
    vi.spyOn(store, 'changeSessions').mockRejectedValue(new Error('locked'));
    clock += MINUTE_MS;
    expect((await ask(port, '/api/state', { headers })).status).toBe(200);
  });

  it('end with a sign out', async () => {
    const { port } = await startHost();
    const headers = await session(port);
    const other = await session(port);
    expect((await post(port, '/api/sign-out', {}, { headers })).status).toBe(204);
    expect((await ask(port, '/api/state', { headers })).status).toBe(401);
    expect((await ask(port, '/api/state', { headers: other })).status).toBe(200);
  });
});

describe('the key of the page', () => {
  it('is needed on each route, because other ports of this computer get the cookie too', async () => {
    const { port, a, b } = await startHost();
    const phone = await session(port);
    const { Cookie } = phone;
    const other = await session(port);
    const wrong: [string, http.OutgoingHttpHeaders][] = [
      ['no key', { Cookie }],
      ['empty key', { Cookie, [KEY_HEADER]: '' }],
      ['wrong key', { Cookie, [KEY_HEADER]: newSecret(32) }],
      ['key of another session', { Cookie, [KEY_HEADER]: other[KEY_HEADER] }],
      ['cookie as the key', { Cookie, [KEY_HEADER]: Cookie.split('=')[1] ?? '' }],
      ['no cookie', { [KEY_HEADER]: phone[KEY_HEADER] }],
    ];
    for (const route of KEY_ROUTES) {
      for (const [name, headers] of wrong) {
        const answer = await call(port, route, headers);
        // The same answer as without a session.
        expect([answer.status, answer.text], `${route[0]}, ${name}`).toEqual([
          401,
          '{"error":"signed-out"}',
        ]);
        expect(answer.headers['set-cookie']).toBeUndefined();
      }
    }
    expect([...a.calls, ...b.calls]).toEqual([]);
    expect(await store.sessions()).toHaveLength(2);
    for (const route of KEY_ROUTES) {
      expect((await call(port, route, phone)).status, route[0]).not.toBe(401);
    }
  });

  it('is not needed for the events, and they tell only kinds and ids', async () => {
    const { port, api } = await startHost();
    const { Cookie } = await session(port);
    const [before] = await store.sessions();
    clock += 2 * MINUTE_MS;
    const stream = await openEvents(port, { Cookie });
    const more = { name: 'shop', label: 'a.ts' };
    api.send({ kind: 'tabs', ...more });
    api.send({ kind: 'progress', ...more });
    api.send({ kind: 'text', windowId: 'w', tabId: 't', ...more });
    api.send({ kind: 'screen', windowId: 'w', terminalId: 't', ...more });
    await waitUntil(() => {
      expect(stream.text()).toBe(
        [
          ':',
          'data: {"kind":"tabs"}',
          'data: {"kind":"progress"}',
          'data: {"kind":"text","windowId":"w","tabId":"t"}',
          'data: {"kind":"screen","windowId":"w","terminalId":"t"}',
          '',
        ].join('\n\n'),
      );
    });
    // The cookie alone does not make a session longer.
    expect(stream.response.headers['set-cookie']).toBeUndefined();
    expect(await store.sessions()).toEqual([before]);
  });
});

describe('who may ask', () => {
  it('explains an unknown host name on the page, without names', async () => {
    const { port } = await startHost();
    const { status, headers, text } = await ask(port, '/', {
      headers: { Host: 'pc.fritz.box:21071' },
    });
    expect(status).toBe(403);
    expect(headers['content-type']).toBe('text/html; charset=utf-8');
    expect(headers['cache-control']).toBe('no-store');
    expect(headers['content-security-policy']).toContain("default-src 'none'");
    expect(text).toContain('<html lang="de">');
    expect(text).toContain('Falsche Adresse &lt;1&gt;');
    expect(text).not.toMatch(/ada|shop|website|secret-computer|fritz|script/i);
  });

  it('refuses other host names', async () => {
    const { port } = await startHost();
    for (const target of ['/', '/assets/index.js', '/api/state']) {
      const answer = await ask(port, target, { headers: { Host: 'evil.example' } });
      expect(answer.status, target).toBe(403);
    }
    expect((await ask(port, '/', { headers: { Host: `${COMPUTER}.local:${port}` } })).status).toBe(
      200,
    );
  });

  it('refuses each POST from another page or without JSON', async () => {
    const { port, a } = await startHost();
    const headers = await session(port);
    const Origin = `http://127.0.0.1:${port}`;
    const json = 'application/json';
    for (const [target, body] of [
      ['/api/sign-in', JSON.stringify({ code: await newCode() })],
      ['/api/sign-out', '{}'],
      ['/api/windows/a/tabs/tab-a/close', '{"expected":"saved"}'],
      ['/api/windows/a/open', '{"folder":0,"path":"a.ts"}'],
      ['/api/windows/a/tabs/tab-a/open', '{"src":"a.md"}'],
      ['/api/windows/a/terminals/t1/text', '{"text":"ls"}'],
      ['/api/windows/a/terminals/t1/key', '{"key":"enter"}'],
      ['/api/windows/a/terminals/t1/close', '{}'],
    ] as const) {
      const status = async (more: http.OutgoingHttpHeaders): Promise<number> =>
        (await ask(port, target, { method: 'POST', body, headers: { ...headers, ...more } }))
          .status;
      expect(await status({ 'Content-Type': json }), target).toBe(403);
      expect(await status({ 'Content-Type': json, Origin: 'null' })).toBe(403);
      expect(await status({ 'Content-Type': json, Origin: 'https://evil.example' })).toBe(403);
      expect(await status({ Origin })).toBe(415);
      for (const type of [
        'text/plain',
        'text/plain; application/json',
        'text/plain;charset=application/json',
        'application/x-www-form-urlencoded',
        'application/json, text/plain',
        'application/jsonp',
      ]) {
        expect(await status({ Origin, 'Content-Type': type }), type).toBe(415);
      }
    }
    expect(a.calls).toEqual([]);
    expect((await ask(port, '/api/state', { headers })).status).toBe(200);
    const upper = { ...headers, 'Content-Type': 'Application/JSON; charset=utf-8' };
    expect((await post(port, '/api/sign-out', {}, { headers: upper })).status).toBe(204);
  });

  it('never allows other sites with CORS', async () => {
    const { port } = await startHost();
    const Origin = 'https://other-3000.euw.devtunnels.ms';
    const headers = { ...(await session(port)), Origin };
    const answers = [
      await ask(port, '/api/state', { headers }),
      await ask(port, '/api/windows/a/open', {
        method: 'OPTIONS',
        headers: {
          ...headers,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type',
        },
      }),
    ];
    expect(answers[1]?.status).toBe(405);
    for (const answer of answers) {
      expect(Object.keys(answer.headers).join()).not.toContain('access-control');
    }
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      expect((await ask(port, '/api/sign-out', { method, headers })).status).toBe(405);
    }
  });

  it('marks the cookie as Secure behind the tunnel', async () => {
    const { port } = await startHost();
    const headers = { 'X-Forwarded-Proto': 'https' };
    const answer = await post(port, '/api/sign-in', { code: await newCode() }, { headers });
    expect(answer.headers['set-cookie']?.[0]).toMatch(
      new RegExp(`^__Host-${COOKIE}=.*; Path=/; .*; Secure$`),
    );
    // A page of another tunnel can set a cookie with the plain name for all of devtunnels.ms.
    const phone = phoneOf(answer);
    const Cookie = `${COOKIE}=${newSecret(32)}; ${phone.Cookie}`;
    const state = await ask(port, '/api/state', { headers: { ...headers, ...phone, Cookie } });
    expect(state.status).toBe(200);
  });

  it.runIf(hasNetwork)('does not believe this header on the network address', async () => {
    const { api } = await startHost();
    const network = await listen(api.handler, [NETWORK]);
    cleanups.push(() => network.close());
    const answer = await post(
      network.port,
      '/api/sign-in',
      { code: await newCode() },
      { address: NETWORK, headers: { 'X-Forwarded-Proto': 'https' } },
    );
    expect(answer.headers['set-cookie']?.[0]).toMatch(new RegExp(`^${COOKIE}_http=`));
    expect(answer.headers['set-cookie']?.[0]).not.toContain('Secure');
  });

  it('marks the cookie as Secure with HTTPS', async () => {
    const { api } = await startHost();
    const certificate = await makeCertificate({}, new Date());
    const listener = await listenPublic({
      port: 24071,
      tries: 50,
      certificate,
      handler: api.handler,
    });
    cleanups.push(() => listener.close());
    const answer = await post(
      listener.port,
      '/api/sign-in',
      { code: await newCode() },
      { secure: true, headers: { Origin: `https://127.0.0.1:${listener.port}` } },
    );
    expect(answer.headers['set-cookie']?.[0]).toMatch(
      new RegExp(`^__Host-${COOKIE}=.*; Path=/; .*; Secure$`),
    );
  });
});

describe('windows', () => {
  it('sends names with special characters unchanged through both servers', async () => {
    const { port, b } = await startHost();
    const headers = await session(port);
    const encoded = encodeURIComponent(FILE);
    const folderView = await ask(port, `/api/windows/b/files?folder=1&path=${encoded}`, {
      headers,
    });
    expect(JSON.parse(folderView.text)).toEqual({
      entries: [{ name: FILE, isFolder: false, isOpen: false }],
    });
    const found = await ask(port, `/api/windows/b/find?query=${encoded}`, { headers });
    expect(JSON.parse(found.text)).toEqual([{ folder: 0, path: FILE }]);
    const opened = await post(port, '/api/windows/b/open', { folder: 1, path: FILE }, { headers });
    expect(JSON.parse(opened.text)).toEqual({ tabId: 'new' });
    expect(b.calls).toEqual([
      ['folder', 1, FILE],
      ['find', FILE],
      ['open', 1, FILE],
    ]);
  });

  it.each(['a', 'b'])('reads and closes tabs of window %s', async (id) => {
    const host = await startHost();
    const { port } = host;
    const headers = await session(port);
    const text = await ask(port, `/api/windows/${id}/tabs/t1/text`, { headers });
    expect(JSON.parse(text.text)).toEqual({
      label: 'a.ts',
      language: '',
      fileName: 'a.ts',
      text: 'ä\n',
      isCut: false,
    });
    const none = await ask(port, `/api/windows/${id}/tabs/terminal/text`, { headers });
    expect([none.status, errorOf(none)]).toEqual([422, 'no-text']);

    const close = (expected: string): Promise<Answer> =>
      post(port, `/api/windows/${id}/tabs/t1/close`, { expected }, { headers });
    expect((await close('saved')).status).toBe(204);
    const changed = await close('unsaved');
    expect([changed.status, errorOf(changed)]).toEqual([409, 'changed']);
    expect((await close('everything')).status).toBe(400);
    expect(host[id === 'a' ? 'a' : 'b'].calls).toHaveLength(4);
  });

  it.each(['a', 'b'])('reads pictures and opens links of window %s', async (id) => {
    const host = await startHost();
    const headers = await session(host.port);
    const tab = `/api/windows/${id}/tabs/t1`;
    const src = 'Bild Ü.png';
    const image = await ask(host.port, `${tab}/image?src=${encodeURIComponent(src)}`, { headers });
    expect(JSON.parse(image.text)).toEqual(PICTURE);
    const opened = await post(host.port, `${tab}/open`, { src }, { headers });
    expect(JSON.parse(opened.text)).toEqual({ tabId: 'linked' });
    expect(host[id === 'a' ? 'a' : 'b'].calls).toEqual([
      ['image', 't1', src],
      ['openLink', 't1', src],
    ]);
  });

  it('checks all values from the phone', async () => {
    const { port, a } = await startHost();
    const headers = await session(port);
    for (const target of [
      '/api/windows/a/files',
      '/api/windows/a/files?folder=-1&path=',
      '/api/windows/a/files?folder=x&path=',
      '/api/windows/a/files?folder=0',
      `/api/windows/a/files?folder=0&path=${'x'.repeat(5_000)}`,
      '/api/windows/a/find',
      `/api/windows/a/find?query=${'x'.repeat(300)}`,
      '/api/windows/a/tabs/t1/image',
      `/api/windows/a/tabs/t1/image?src=${'x'.repeat(5_000)}`,
    ]) {
      expect((await ask(port, target, { headers })).status, target.slice(0, 60)).toBe(400);
    }
    for (const body of [
      null,
      { folder: '0', path: 'a' },
      { folder: 0.5, path: 'a' },
      { folder: 0 },
    ]) {
      expect((await post(port, '/api/windows/a/open', body, { headers })).status).toBe(400);
    }
    for (const body of [{}, { src: 1 }, { src: 'x'.repeat(5_000) }]) {
      const answer = await post(port, '/api/windows/a/tabs/t1/open', body, { headers });
      expect(answer.status).toBe(400);
    }
    for (const target of [
      '/api/windows/a',
      '/api/windows/a/tabs/t1',
      '/api/windows/a/tab/text',
      '/api/%',
      '/api/nothing',
    ]) {
      expect((await ask(port, target, { headers })).status, target).toBe(404);
    }
    const gone = await ask(port, '/api/windows/x/tabs/t1/text', { headers });
    expect([gone.status, errorOf(gone)]).toEqual([404, 'gone']);
    expect(a.calls).toEqual([]);
  });

  it('takes no route with an encoded slash, a backslash or an empty part', async () => {
    await store.writeInputAllowed(true);
    const { port, a } = await startHost();
    const headers = await session(port);
    for (const [route, body] of [
      ['terminals%2F*%2Ftext', { text: 'ls' }],
      ['terminals/%2F/text', { text: 'ls' }],
      ['terminals/t%5C1/key', { key: 'enter' }],
      ['terminals//close', {}],
      ['tabs%2F*%2Fclose', { expected: 'saved' }],
      ['tabs/..%2Ft1/close', { expected: 'saved' }],
      ['open/', { folder: 0, path: 'a.ts' }],
      ['tabs%2F*%2Ftext', undefined],
      ['tabs//text', undefined],
    ] as const) {
      const answer = await call(port, [`/api/windows/a/${route}`, body], headers);
      expect([answer.status, errorOf(answer)], route).toEqual([404, 'not-found']);
    }
    expect(a.calls).toEqual([]);
    // Paths of files are in the query or in the body.
    const below = 'src/a\\b//c.ts';
    const files = `/api/windows/a/files?folder=0&path=${encodeURIComponent(below)}`;
    expect((await ask(port, files, { headers })).status).toBe(200);
    const opened = await post(port, '/api/windows/a/open', { folder: 0, path: below }, { headers });
    expect(opened.status).toBe(200);
    expect(a.calls).toEqual([
      ['folder', 0, below],
      ['open', 0, below],
    ]);
  });

  it.each(['a', 'b'])('answers when the search of window %s fails', async (id) => {
    const { port } = await startHost();
    const headers = await session(port);
    const answer = await ask(port, `/api/windows/${id}/find?query=broken`, { headers });
    expect([answer.status, answer.text]).toEqual([502, '{"error":"no-answer"}']);
  });

  it('leaves out a window that hangs', async () => {
    const hanging = await listen(() => undefined, ['127.0.0.1']);
    cleanups.push(() => hanging.close());
    const { port } = await startHost({
      windows: () =>
        Promise.resolve(
          new Map<string, WindowActions>([
            ['a', new FakeWindow(viewOf('a', 'shop', 1))],
            ['h', connectWindow(entryOf('h', hanging.port))],
          ]),
        ),
    });
    const headers = await session(port);
    const start = Date.now();
    const state = await ask(port, '/api/state', { headers });
    expect(Date.now() - start).toBeLessThan(6_000);
    expect((JSON.parse(state.text) as PageState).windows.map(({ id }) => id)).toEqual(['a']);
  });
});

const pngOf = (bytes: number): string =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(bytes - 8, 7)]).toString(
    'base64',
  );
const PNG = pngOf(20);
const JPEG = Buffer.from('ffd8ffe000104a46', 'hex').toString('base64');
const BIG_PNG = pngOf(MAX_IMAGE_BYTES);
const WRONG_IMAGES: unknown[] = [
  PNG,
  {},
  null,
  [1],
  [''],
  [`data:image/png;base64,${PNG}`],
  [`${PNG}\n`],
  [PNG, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')],
  [Buffer.from('<!DOCTYPE html>').toString('base64')],
  [Buffer.from('GIF89a').toString('base64')],
  Array(5).fill(PNG),
  [pngOf(MAX_IMAGE_BYTES + 1)],
];

describe('pictures for an agent', () => {
  const at = (window = 'a', terminal = 't1'): string =>
    `/api/windows/${window}/terminals/${terminal}/text`;

  it.each(['a', 'b'])('sends the largest pictures to window %s', async (id) => {
    await store.writeInputAllowed(true);
    const host = await startHost();
    const headers = await session(host.port);
    const { calls } = host[id === 'a' ? 'a' : 'b'];
    const images = [BIG_PNG, JPEG, BIG_PNG, BIG_PNG];
    for (const text of ['Look', '']) {
      const answer = await post(host.port, at(id), { text, images }, { headers });
      expect([answer.status, answer.text]).toEqual([204, '']);
      expect(calls.pop()).toEqual(['sendText', 't1', text, images]);
    }
    const answer = await post(host.port, at(id, 'shell'), { text: 'x', images }, { headers });
    expect([answer.status, errorOf(answer)]).toEqual([422, 'no-image']);
  });

  it('refuses wrong pictures, and a message with nothing in it', async () => {
    await store.writeInputAllowed(true);
    const { port, a } = await startHost();
    const headers = await session(port);
    for (const images of WRONG_IMAGES) {
      const answer = await post(port, at(), { text: 'x', images }, { headers });
      expect([answer.status, answer.text]).toEqual([422, '{"error":"no-image"}']);
    }
    for (const body of [
      { text: '', images: [] },
      { images: [PNG] },
      { text: 1, images: [PNG] },
      { text: 'x'.repeat(10_001), images: [PNG] },
    ]) {
      expect((await post(port, at(), body, { headers })).status).toBe(400);
    }
    expect(a.calls).toEqual([]);
  });

  /** Sends only the head and the start of a body. Without a length: in chunks. */
  function begin(
    port: number,
    target: string,
    headers: http.OutgoingHttpHeaders,
    length?: number,
  ): { answer: Promise<Answer>; end(text: string): void; stop(): void } {
    const answer = Promise.withResolvers<Answer>();
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: target,
        method: 'POST',
        agent: false,
        headers: {
          Origin: `http://127.0.0.1:${port}`,
          'Content-Type': 'application/json',
          ...(length !== undefined && { 'Content-Length': length }),
          ...headers,
        },
      },
      (response) => {
        response.setEncoding('utf8');
        let text = '';
        response.on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('end', () => {
          answer.resolve({ status: response.statusCode ?? 0, headers: response.headers, text });
        });
      },
    );
    request.on('error', answer.reject);
    answer.promise.catch(() => undefined);
    request.write('{');
    cleanups.push(() => {
      request.destroy();
    });
    return {
      answer: answer.promise,
      end: (text) => request.end(text),
      stop: () => request.destroy(),
    };
  }

  it('does not wait for a big body without a session, or while input is off', async () => {
    const { port, a } = await startHost();
    const headers = await session(port);
    const answers = async (own: http.OutgoingHttpHeaders): Promise<unknown[]> =>
      Promise.all(
        [1_000_000, undefined].map(async (length) => {
          const { status, text } = await begin(port, at(), own, length).answer;
          return [status, text];
        }),
      );
    const off = [403, '{"error":"input-off"}'];
    expect(await answers(headers)).toEqual([off, off]);
    await store.writeInputAllowed(true);
    const out = [401, '{"error":"signed-out"}'];
    expect(await answers({})).toEqual([out, out]);
    expect(await answers({ ...headers, [KEY_HEADER]: 'x' })).toEqual([out, out]);
    const noJson = [415, '{"error":"no-json"}'];
    expect(await answers({ ...headers, 'Content-Type': 'text/plain' })).toEqual([noJson, noJson]);
    expect(a.calls).toEqual([]);
  });

  it('keeps the small limit for all other routes', async () => {
    await store.writeInputAllowed(true);
    const { port, a } = await startHost();
    const headers = await session(port);
    for (const route of ['terminals/t1/key', 'terminals/t1/close', 'open', 'tabs/text/close']) {
      const sent = begin(port, `/api/windows/a/${route}`, headers, 100_000);
      sent.end(`"key":"enter","x":"${'x'.repeat(99_980)}`.slice(0, 99_997) + '"}');
      expect((await sent.answer).status, route).toBe(413);
    }
    expect(a.calls).toEqual([]);
  });

  it('takes two big bodies at one time, and small ones always', async () => {
    await store.writeInputAllowed(true);
    const { port, a } = await startHost();
    const headers = await session(port);
    const body = JSON.stringify({ text: 'x', images: [pngOf(60_000)] });
    const sendBig = (): Promise<Answer> =>
      post(port, at(), { text: 'x', images: [pngOf(60_000)] }, { headers });
    const reads = vi.spyOn(store, 'isInputAllowed');
    /** Starts messages, and waits until each one has its place. A test message could take it. */
    const hold = async (count: number) => {
      reads.mockClear();
      const sent = Array.from({ length: count }, () => begin(port, at(), headers, body.length));
      await waitUntil(() => {
        expect(reads).toHaveBeenCalledTimes(count);
      });
      await Promise.all(reads.mock.results.map(({ value }): unknown => value));
      return sent;
    };
    const [first, second] = await hold(2);
    expect((await sendBig()).status).toBe(429);
    // Also for another device.
    const other = await session(port);
    expect((await post(port, at(), JSON.parse(body), { headers: other })).status).toBe(429);
    expect((await post(port, at(), { text: 'x', images: [PNG] }, { headers })).status).toBe(204);

    first?.end(body.slice(1));
    expect((await first?.answer)?.status).toBe(204);
    expect((await sendBig()).status).toBe(204);
    // A phone that lost its connection does not keep its place.
    const [third] = await hold(1);
    expect((await sendBig()).status).toBe(429);
    reads.mockRestore();
    second?.stop();
    third?.stop();
    await waitUntilAsync(async () => {
      expect((await sendBig()).status).toBe(204);
    });
    expect(a.calls.length).toBeGreaterThan(3);
  });

  it('keeps no place for phones that were cut off before their body was read', async () => {
    await store.writeInputAllowed(true);
    const { port, a } = await startHost();
    const headers = await session(port);
    const reads = vi.spyOn(store, 'isInputAllowed');
    for (let count = 0; count < 4; count++) {
      const cut = Promise.withResolvers<undefined>();
      reads.mockImplementationOnce(async () => {
        sent.stop();
        // The host must see the end of the connection first.
        await new Promise((resolve) => setTimeout(resolve, 100));
        cut.resolve(undefined);
        return true;
      });
      const sent = begin(port, at(), headers, 100_000);
      await cut.promise;
    }
    reads.mockRestore();
    const images = [pngOf(60_000)];
    expect((await post(port, at(), { text: 'x', images }, { headers })).status).toBe(204);
    expect(a.calls).toHaveLength(1);
  });

  it('refuses the pictures when input is turned off, or the phone signed out, in the meantime', async () => {
    const { port, a } = await startHost();
    const headers = await session(port);
    const body = JSON.stringify({ text: 'x', images: [pngOf(60_000)] });
    for (const [change, status] of [
      [() => store.writeInputAllowed(false), 403],
      [() => store.changeSessions(() => []), 401],
    ] as const) {
      await store.writeInputAllowed(true);
      const reads = vi.spyOn(store, 'isInputAllowed');
      const sent = begin(port, at(), headers, body.length);
      await waitUntil(() => {
        expect(reads).toHaveBeenCalled();
      });
      await reads.mock.results[0]?.value;
      await change();
      sent.end(body.slice(1));
      expect((await sent.answer).status).toBe(status);
      reads.mockRestore();
    }
    expect(a.calls).toEqual([]);
  });
});

describe('terminals', () => {
  const at = (action: string, window = 'a', terminal = 't1'): string =>
    `/api/windows/${window}/terminals/${terminal}/${action}`;

  it.each(['a', 'b'])('shows, types and closes in window %s', async (id) => {
    await store.writeInputAllowed(true);
    const host = await startHost();
    const { port } = host;
    const headers = await session(port);
    const screen = await ask(port, at('screen', id), { headers });
    expect([screen.status, JSON.parse(screen.text)]).toEqual([200, SCREEN]);
    expect(screen.headers['cache-control']).toBe('no-store');
    await ask(port, `${at('screen', id)}?since=abc-1`, { headers });

    const text = 'Grüße "Ada"\n$HOME `x`\n';
    for (const [action, body] of [
      ['text', { text }],
      ['key', { key: 'tab' }],
      ['key', { key: 'interrupt' }],
      ['close', {}],
    ] as const) {
      const answer = await post(port, at(action, id), body, { headers });
      expect([answer.status, answer.text], action).toEqual([204, '']);
    }
    expect(host[id === 'a' ? 'a' : 'b'].calls).toEqual([
      ['screen', 't1', undefined],
      ['screen', 't1', 'abc-1'],
      ['sendText', 't1', text],
      ['sendKey', 't1', 'tab'],
      ['sendKey', 't1', 'interrupt'],
      ['closeTerminal', 't1'],
    ]);
  });

  it.each(['a', 'b'])('gives the errors of window %s, but no output', async (id) => {
    await store.writeInputAllowed(true);
    const { port } = await startHost();
    const headers = await session(port);
    const hidden = await post(port, at('text', id, 'hidden'), { text: 'ls' }, { headers });
    expect([hidden.status, errorOf(hidden)]).toEqual([422, 'not-shown']);
    const gone = await post(port, at('close', id, 'gone'), {}, { headers });
    expect([gone.status, errorOf(gone)]).toEqual([404, 'gone']);
    const broken = await ask(port, at('screen', id, 'broken'), { headers });
    expect([broken.status, broken.text]).toEqual([502, '{"error":"no-answer"}']);
  });

  it.each(['a', 'b'])('refuses input for window %s when it is off', async (id) => {
    const host = await startHost();
    const { port } = host;
    const headers = await session(port);
    const inputs = async (): Promise<unknown[]> => {
      const answers = [
        await post(port, at('text', id), { text: 'ls' }, { headers }),
        await post(port, at('key', id), { key: 'enter' }, { headers }),
      ];
      return answers.map((answer) => [answer.status, answer.text]);
    };
    const off = [403, '{"error":"input-off"}'];
    const { calls } = host[id === 'a' ? 'a' : 'b'];
    expect(await inputs()).toEqual([off, off]);
    expect(calls).toEqual([]);

    await store.writeInputAllowed(true);
    expect(await inputs()).toEqual([
      [204, ''],
      [204, ''],
    ]);
    // At once: the next request is refused.
    await store.writeInputAllowed(false);
    expect(await inputs()).toEqual([off, off]);
    expect(calls).toHaveLength(2);

    // Watching and closing need no switch.
    expect((await ask(port, at('screen', id), { headers })).status).toBe(200);
    expect((await post(port, at('close', id), {}, { headers })).status).toBe(204);
  });

  it('tells the page if input is allowed', async () => {
    const { port } = await startHost();
    const headers = await session(port);
    for (const isInputAllowed of [true, false]) {
      await store.writeInputAllowed(isInputAllowed);
      const { text } = await ask(port, '/api/state', { headers });
      expect(JSON.parse(text)).toMatchObject({ isInputAllowed });
    }
  });

  it('checks all values', async () => {
    await store.writeInputAllowed(true);
    const { port, a } = await startHost();
    const headers = await session(port);
    for (const [action, body] of [
      ['text', {}],
      ['text', { text: '' }],
      ['text', { text: ' \n\t' }],
      ['text', { text: '\u001b\u0003' }],
      ['text', { text: ['ls'] }],
      ['text', { text: 'x'.repeat(10_001) }],
      ['key', {}],
      ['key', { key: 'f1' }],
      ['key', { key: '\u001b' }],
      ['key', { key: ['enter'] }],
      ['key', { key: 'toString' }],
      ['close', []],
    ] as const) {
      const answer = await post(port, at(action), body, { headers });
      expect(answer.status, `${action} ${JSON.stringify(body).slice(0, 40)}`).toBe(400);
    }
    const since = `${at('screen')}?since=${'x'.repeat(200)}`;
    expect((await ask(port, since, { headers })).status).toBe(400);
    for (const target of [
      at('screen', 'x'),
      at('screen', 'a', 'x'.repeat(201)),
      at('other'),
      `${at('screen')}/more`,
      '/api/windows/a/terminals/t1',
      '/api/windows/a/terminals',
      // The parts of tabs are not there for terminals, and the other way round.
      at('image'),
      '/api/windows/a/tabs/t1/screen',
    ]) {
      expect((await ask(port, target, { headers })).status, target.slice(0, 60)).toBe(404);
    }
    // A change is never a GET.
    for (const action of ['text', 'key', 'close']) {
      expect((await ask(port, at(action), { headers })).status, action).toBe(404);
    }
    expect(a.calls).toEqual([]);
  });

  it('takes the longest text, also when JSON makes each character longer', async () => {
    await store.writeInputAllowed(true);
    const { port, b } = await startHost();
    const headers = await session(port);
    const text = `a${'\u0001'.repeat(9_999)}`;
    expect((await post(port, at('text', 'b'), { text }, { headers })).status).toBe(204);
    expect(b.calls).toEqual([['sendText', 't1', text]]);
  });

  it('checks the answers of a window, and gives on only what it knows', async () => {
    let value: unknown;
    const window = await windowThatAnswers(() => value);
    const { port } = await startHost({ windows: () => Promise.resolve(new Map([['w', window]])) });
    const headers = await session(port);
    const screen = (): Promise<Answer> => ask(port, at('screen', 'w'), { headers });
    const withPart = (part: object): object => ({
      ...SCREEN,
      lines: [{ index: 3, parts: [{ text: 'a', ...part }] }],
    });

    value = {
      ok: true,
      value: {
        ...SCREEN,
        title: 'secret',
        lines: SCREEN.lines.map((line) => ({
          ...line,
          html: '<b>',
          parts: line.parts.map((part) => ({ ...part, url: 'javascript:' })),
        })),
      },
    };
    expect(JSON.parse((await screen()).text)).toEqual(SCREEN);
    // The largest terminal, after very many lines.
    const largest = { ...SCREEN, cols: 1_000, first: 9e12, end: 9e12 + 6_000, lines: [] };
    value = { ok: true, value: largest };
    expect(JSON.parse((await screen()).text)).toEqual(largest);
    for (const good of [{ fg: 0, bg: 255 }, { fg: '#ABcdef' }, { style: 'bu' }]) {
      value = { ok: true, value: withPart(good) };
      expect(JSON.parse((await screen()).text)).toEqual(withPart(good));
    }

    for (const wrong of [
      withPart({ fg: 'red;x' }),
      withPart({ bg: '#12345' }),
      withPart({ bg: '#123456\n' }),
      withPart({ fg: 256 }),
      withPart({ fg: -1 }),
      withPart({ fg: 1.5 }),
      withPart({ fg: null }),
      withPart({ style: 'z' }),
      withPart({ style: 1 }),
      withPart({ text: 1 }),
      withPart({ text: undefined }),
      { ...SCREEN, lines: [{ index: 3.5, parts: [] }] },
      { ...SCREEN, lines: [{ index: '3', parts: [] }] },
      { ...SCREEN, lines: [{ index: 3 }] },
      { ...SCREEN, lines: [SCREEN.lines[0], SCREEN.lines[0]] },
      { ...SCREEN, lines: [SCREEN.lines[1], SCREEN.lines[0]] },
      { ...SCREEN, cols: 1_001 },
      { ...SCREEN, cols: 9e15 },
      { ...SCREEN, end: 9e15 },
      { ...SCREEN, end: SCREEN.first + 6_001 },
      // Not between "first" and "end".
      { ...SCREEN, lines: [{ index: 2, parts: [] }] },
      { ...SCREEN, lines: [{ index: 5, parts: [] }] },
      { ...SCREEN, lines: {} },
      { ...SCREEN, cols: 0 },
      { ...SCREEN, first: -1 },
      { ...SCREEN, end: 2, lines: [] },
      { ...SCREEN, version: 1 },
      { ...SCREEN, version: 'x'.repeat(200) },
      { ...SCREEN, isWhole: 1 },
      { ...SCREEN, isCut: undefined },
      { ...SCREEN, canBeWrong: 'no' },
    ]) {
      value = { ok: true, value: wrong };
      const answer = await screen();
      expect([answer.status, answer.text], JSON.stringify(wrong)).toEqual([
        502,
        '{"error":"no-answer"}',
      ]);
    }
  });

  it.each([
    ['terminals/t1/text', { text: 'ls' }],
    ['terminals/t1/key', { key: 'enter' }],
    ['terminals/t1/close', {}],
    ['tabs/t1/close', { expected: 'saved' }],
    ['tabs/t1/open', { src: 'a.md' }],
    ['open', { folder: 0, path: 'a.ts' }],
  ])(
    'does nothing for %s when the phone was signed out before the end of the body',
    async (route, body) => {
      await store.writeInputAllowed(true);
      const { port, a } = await startHost();
      const headers = await session(port);
      const sessions = vi.spyOn(store, 'sessions');
      const text = JSON.stringify(body);
      const answer = Promise.withResolvers<http.IncomingMessage>();
      const request = http.request(
        {
          host: '127.0.0.1',
          port,
          path: `/api/windows/a/${route}`,
          method: 'POST',
          agent: false,
          headers: {
            ...headers,
            Origin: `http://127.0.0.1:${port}`,
            'Content-Type': 'application/json',
            'Content-Length': text.length,
          },
        },
        answer.resolve,
      );
      request.on('error', answer.reject);
      request.write(text.slice(0, 1));
      // The first check of the session is done now.
      await waitUntil(() => {
        expect(sessions).toHaveBeenCalledTimes(1);
      });
      await sessions.mock.results[0]?.value;
      await store.changeSessions(() => []);
      request.end(text.slice(1));
      const response = await answer.promise;
      response.resume();
      expect(response.statusCode).toBe(401);
      expect(a.calls).toEqual([]);
    },
  );

  it('never sends input a second time by itself', async () => {
    await store.writeInputAllowed(true);
    const names: (string | undefined)[] = [];
    // The window gets the text, but its answer is lost.
    const server = await listen(
      (req) => {
        names.push(req.url);
        req.socket.destroy();
      },
      ['127.0.0.1'],
    );
    cleanups.push(() => server.close());
    const window = connectWindow(entryOf('w', server.port));
    const { port } = await startHost({ windows: () => Promise.resolve(new Map([['w', window]])) });
    const headers = await session(port);
    const text = await post(port, at('text', 'w'), { text: 'ls' }, { headers });
    const key = await post(port, at('key', 'w'), { key: 'enter' }, { headers });
    expect([text.status, key.status]).toEqual([502, 502]);
    expect(names).toEqual(['/v1/sendText', '/v1/sendKey']);
  });

  it('gives a full screen where each cell has its own colors', async () => {
    const screen = new TerminalScreen(200, 50);
    let output = '';
    for (let cell = 0; cell < 200 * 1_050; cell++) {
      const [r, g, b] = [cell & 255, (cell >> 8) & 255, 128 + (cell >> 16)];
      output += `\u001b[1;38;2;${r};${g};${b};48;2;${b};${r};${g}m▀`;
    }
    await screen.write(output);
    const { port, b } = await startHost();
    b.screen = () =>
      Promise.resolve({ ok: true, value: { ...screen.update(), isCut: false, canBeWrong: false } });
    const { status, text } = await ask(port, at('screen', 'b'), { headers: await session(port) });
    expect(status).toBe(200);
    const { lines } = JSON.parse(text) as TerminalScreenView;
    expect([lines.length, lines.at(-1)?.parts.length]).toEqual([1_050, 200]);
    screen.dispose();
  }, 30_000);
});

describe('events', () => {
  it('bring an event of another window to the phone', async () => {
    const { port, internalPort } = await startHost();
    const stream = await openEvents(port, await session(port));
    expect(stream.response.headers['content-type']).toBe('text/event-stream');
    expect(stream.response.headers['cache-control']).toBe('no-store');
    const event: RemoteEvent = { kind: 'text', windowId: 'b', tabId: 'tab-b' };
    connectWindow(entryOf('a', internalPort)).event(event);
    await waitUntil(() => {
      expect(stream.text()).toContain(`data: ${JSON.stringify(event)}\n\n`);
    });
  });

  it('have no output of terminals, also when a window sends more', async () => {
    const { port, internalPort } = await startHost();
    const stream = await openEvents(port, await session(port));
    const event = { kind: 'screen', windowId: 'b', terminalId: 't1' } as const;
    const more = { ...event, lines: ['secret'], name: 'secret' };
    connectWindow(entryOf('a', internalPort)).event(more);
    await waitUntil(() => {
      expect(stream.text()).toBe(`:\n\ndata: ${JSON.stringify(event)}\n\n`);
    });
  });

  it('send a comment every 20 s', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { port } = await startHost();
    const stream = await openEvents(port, await session(port));
    await waitUntil(() => {
      expect(stream.text()).toBe(':\n\n');
    });
    vi.advanceTimersByTime(20_000);
    await waitUntil(() => {
      expect(stream.text()).toBe(':\n\n:\n\n');
    });
  });

  it('end with the session', async () => {
    const { port } = await startHost();
    const first = await session(port);
    const second = await session(port);
    const own = await openEvents(port, first);
    const other = await openEvents(port, second);
    await post(port, '/api/sign-out', {}, { headers: first });
    await waitUntil(() => {
      expect(own.isEnded()).toBe(true);
    });
    expect(other.isEnded()).toBe(false);
    // The page in VS Code signs out over the store, also from another window.
    await store.changeSessions(() => []);
    // Without an event of the file system, the host looks every 20 s.
    await waitUntil(() => {
      expect(other.isEnded()).toBe(true);
    }, 25_000);
  });

  /** The next look at the sessions gets its answer only after "release". */
  function holdSessions(count: number): { release: () => void; calls: () => number } {
    const read = store.sessions.bind(store);
    let release = (): void => undefined;
    const isReleased = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi.spyOn(store, 'sessions');
    for (let index = 0; index < count; index++) {
      spy.mockImplementationOnce(async () => {
        const found = await read();
        await isReleased;
        return found;
      });
    }
    return {
      release: () => {
        release();
      },
      calls: () => spy.mock.calls.length,
    };
  }

  it('end when the phone signed out while the stream was opening', async () => {
    const { port } = await startHost();
    const headers = await session(port);
    const held = holdSessions(1);
    const opening = openEvents(port, headers);
    await waitUntil(() => {
      expect(held.calls()).toBe(1);
    });
    await post(port, '/api/sign-out', {}, { headers });
    // The watcher of the store must be done, so it cannot end the stream.
    await new Promise((resolve) => setTimeout(resolve, 500));
    held.release();
    const stream = await opening;
    await waitUntil(() => {
      expect(stream.isEnded()).toBe(true);
    });
  });

  it('do not count phones that are gone before the stream opens', async () => {
    const { port, api } = await startHost();
    const headers = await session(port);
    const good = await openEvents(port, headers);
    const held = holdSessions(10);
    const gone = Array.from({ length: 10 }, () => {
      const request = http.get({ host: '127.0.0.1', port, path: '/api/events', headers });
      request.on('error', () => undefined);
      return request;
    });
    await waitUntil(() => {
      expect(held.calls()).toBeGreaterThanOrEqual(10);
    });
    gone.forEach((request) => {
      request.destroy();
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    held.release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    api.send({ kind: 'tabs' });
    await waitUntil(() => {
      expect(good.text()).toContain('{"kind":"tabs"}');
    });
    expect(good.isEnded()).toBe(false);
  });

  it('end the oldest stream when a phone opens too many', async () => {
    const { port, api } = await startHost();
    const headers = await session(port);
    const other = await openEvents(port, await session(port));
    const streams: Stream[] = [];
    for (let count = 0; count < 11; count++) {
      streams.push(await openEvents(port, headers));
    }
    await waitUntil(() => {
      expect(streams[0]?.isEnded()).toBe(true);
    });
    api.send({ kind: 'tabs' });
    await waitUntil(() => {
      expect(streams[10]?.text()).toContain('{"kind":"tabs"}');
    });
    expect(streams.filter((stream) => stream.isEnded())).toHaveLength(1);
    expect(other.isEnded()).toBe(false);
  });

  it('cut off a client that does not read', async () => {
    const { port, api } = await startHost();
    const headers = await session(port);
    const good = await openEvents(port, headers);
    const slow = await open(port, '/api/events', { headers });
    const closed = vi.fn();
    slow.on('error', () => undefined);
    slow.socket.on('close', closed);
    slow.socket.pause();
    const event: RemoteEvent = { kind: 'text', windowId: 'b', tabId: 'x'.repeat(50_000) };
    for (let count = 0; count < 400; count++) {
      api.send(event);
      await new Promise((resolve) => setImmediate(resolve));
    }
    slow.socket.resume();
    slow.resume();
    await waitUntil(() => {
      expect(closed).toHaveBeenCalled();
    });
    expect(good.isEnded()).toBe(false);
  });
});

describe('reading a body', () => {
  const request = (): PassThrough & http.IncomingMessage =>
    new PassThrough() as unknown as PassThrough & http.IncomingMessage;
  const failure = (result: Promise<unknown>): Promise<unknown> =>
    result.then(
      () => 'read',
      (error: unknown) => (error instanceof RequestError ? error.status : error),
    );

  it('ends when the connection ended before or while it is read', async () => {
    const before = request();
    before.destroy();
    expect(await failure(readObject(before))).toBe(400);
    const during = request();
    const result = failure(readObject(during));
    during.write('{');
    during.destroy();
    expect(await result).toBe(400);
  });

  it('gives a small body 60 s, and a big one the time of the server', async () => {
    vi.useFakeTimers();
    const small = failure(readObject(request()));
    let isOver = false;
    const slow = request();
    const big = readObject(slow, MAX_IMAGES_BODY_BYTES).finally(() => {
      isOver = true;
    });
    await vi.advanceTimersByTimeAsync(59_000);
    const early = Promise.race([small, Promise.resolve('waiting')]);
    expect(await early).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await small).toBe(408);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(isOver).toBe(false);
    slow.end('{}');
    await vi.advanceTimersByTimeAsync(1);
    expect(await big).toEqual({});

    const done = request();
    done.end('{}');
    const result = readObject(done);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({});
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('internal API', () => {
  const send = (port: number, name: string, body: unknown, headers = {}): Promise<Answer> =>
    ask(port, `/v1/${name}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${TOKEN}`, ...headers },
    });

  it('refuses requests without the token or from a web page', async () => {
    const { internalPort, a } = await startHost();
    expect((await send(internalPort, 'view', {})).status).toBe(200);
    expect((await send(internalPort, 'view', {}, { Authorization: '' })).status).toBe(401);
    expect((await send(internalPort, 'view', {}, { Authorization: 'Bearer x' })).status).toBe(401);
    const Origin = `http://127.0.0.1:${internalPort}`;
    expect((await send(internalPort, 'view', {}, { Origin })).status).toBe(403);
    expect(a.calls).toEqual([]);
    await expect(connectWindow(entryOf('a', internalPort, 'other')).view()).rejects.toThrow(
      /^The window answered with the status 401\.$/,
    );
  });

  it('checks the values again', async () => {
    const { internalPort, a } = await startHost();
    for (const [name, body] of [
      ['text', { tabId: 1 }],
      ['close', { tabId: 'a', expected: 'all' }],
      ['folder', { folder: -1, path: '' }],
      ['find', {}],
      ['open', { folder: 0, path: 'x'.repeat(5_000) }],
      ['image', { tabId: 1, src: 'a' }],
      ['image', { tabId: 'a' }],
      ['openLink', { tabId: 'a', src: 'x'.repeat(5_000) }],
      ['event', { event: { kind: 'text', windowId: 'b' } }],
      ['event', { event: { kind: 'other' } }],
      ['event', { event: { kind: 'screen', windowId: 'b' } }],
      ['event', { event: { kind: 'screen', terminalId: 't' } }],
      ['screen', { since: 'abc-1' }],
      ['screen', { terminalId: 't', since: 1 }],
      ['screen', { terminalId: 't', since: 'x'.repeat(200) }],
      ['sendText', { terminalId: 't' }],
      ['sendText', { terminalId: 't', text: '' }],
      ['sendText', { terminalId: 't', text: 'x'.repeat(10_001) }],
      ['sendText', { terminalId: 't', text: '', images: [] }],
      ['sendText', { terminalId: 't', images: [PNG] }],
      ['sendKey', { terminalId: 't', key: 'f1' }],
      ['closeTerminal', { terminalId: 1 }],
    ] as const) {
      expect((await send(internalPort, name, body)).status, name).toBe(400);
    }
    expect((await send(internalPort, 'toString', {})).status).toBe(404);
    expect(
      (await ask(internalPort, '/', { headers: { Authorization: `Bearer ${TOKEN}` } })).status,
    ).toBe(404);
    expect(a.calls).toEqual([]);
  });

  it('checks pictures again, and takes a big body only with the token and for a text', async () => {
    const { internalPort, a } = await startHost();
    const sendImages = (images: unknown): Promise<Answer> =>
      send(internalPort, 'sendText', { terminalId: 't', text: 'x', images });
    for (const images of WRONG_IMAGES) {
      expect((await sendImages(images)).status).toBe(422);
    }
    const body = { terminalId: 't', text: '', key: 'enter', images: Array(4).fill(BIG_PNG) };
    const status = async (name: string, headers = {}): Promise<unknown> =>
      (await send(internalPort, name, body, headers).catch(() => ({ status: 'cut' }))).status;
    // The rest of the body is not read, so the connection can end before the answer.
    expect([413, 'cut']).toContain(await status('sendKey'));
    expect([401, 'cut']).toContain(await status('sendText', { Authorization: 'Bearer x' }));
    expect(a.calls).toEqual([]);
    expect(await status('sendText')).toBe(200);
    expect(a.calls).toHaveLength(1);
  });

  it('does the calls of the host with unchanged values', async () => {
    const { internalPort, a } = await startHost();
    const other = connectWindow(entryOf('a', internalPort));
    await expect(other.folder(1, FILE)).resolves.toEqual({
      ok: true,
      value: { entries: [{ name: FILE, isFolder: false, isOpen: false }] },
    });
    await expect(other.find(FILE)).resolves.toEqual([{ folder: 0, path: FILE }]);
    await expect(other.open(1, FILE)).resolves.toEqual({ ok: true, value: { tabId: 'new' } });
    await expect(other.close('t', 'saved')).resolves.toEqual({ ok: true, value: undefined });
    await expect(other.find('broken')).rejects.toThrow('status 500');
    expect(a.calls).toEqual([
      ['folder', 1, FILE],
      ['find', FILE],
      ['open', 1, FILE],
      ['close', 't', 'saved'],
      ['find', 'broken'],
    ]);
  });

  it('gives up after 5 s when a window hangs', async () => {
    const hanging = await listen(() => undefined, ['127.0.0.1']);
    cleanups.push(() => hanging.close());
    const start = Date.now();
    await expect(connectWindow(entryOf('b', hanging.port)).view()).rejects.toThrow();
    expect(Date.now() - start).toBeGreaterThan(4_500);
    expect(Date.now() - start).toBeLessThan(6_000);
  });

  it('gives a window more time to close and to open, because a save can be slow', async () => {
    const slow = new FakeWindow(viewOf('b', 'website', 2));
    const later = <T>(value: T): Promise<T> =>
      new Promise((resolve) => {
        setTimeout(resolve, 5_500, value);
      });
    slow.close = () => later({ ok: true, value: undefined });
    slow.open = () => later({ ok: true, value: { tabId: 'new' } });
    slow.openLink = () => later({ ok: true, value: { tabId: 'new' } });
    // Input waits for the input before it.
    slow.sendText = () => later({ ok: true, value: undefined });
    slow.sendKey = () => later({ ok: true, value: undefined });
    slow.closeTerminal = () => later({ ok: true, value: undefined });
    // The first look at a terminal starts Docker.
    slow.screen = () => later({ ok: true, value: SCREEN });
    const server = await serveWindow(slow, TOKEN, {
      event: () => undefined,
      forward: () => Promise.resolve(undefined),
    });
    cleanups.push(() => server.close());
    const limits = vi.spyOn(AbortSignal, 'timeout');
    const other = connectWindow(entryOf('b', server.port));
    const answers = await Promise.all([
      other.close('t', 'saved'),
      other.open(0, 'a'),
      other.openLink('t', 'a'),
      other.sendText('t', 'a'),
      other.sendKey('t', 'enter'),
      other.closeTerminal('t'),
      other.screen('t'),
    ]);
    expect(answers.map(({ ok }) => ok)).toEqual(answers.map(() => true));
    // Below the 30 s of the page.
    expect(limits.mock.calls.flat()).toEqual([...answers.slice(1).map(() => 20_000), 10_000]);
    limits.mockRestore();
  }, 10_000);

  it('asks the host to forward the port', async () => {
    const { internalPort } = await startHost();
    expect(await connectWindow(entryOf('a', internalPort)).forward()).toBe(
      'https://abc-1.euw.devtunnels.ms',
    );
  });

  it('waits longer for a forward, because the user can have to sign in', async () => {
    const slow = await serveWindow(new FakeWindow(viewOf('a', 'shop', 1)), TOKEN, {
      event: () => undefined,
      forward: () =>
        new Promise((resolve) => {
          setTimeout(resolve, 5_500, 'https://abc-1.euw.devtunnels.ms');
        }),
    });
    cleanups.push(() => slow.close());
    const entry = entryOf('a', slow.port);
    await expect(connectWindow(entry, 100).forward()).rejects.toThrow();
    await expect(connectWindow(entry).forward()).resolves.toBe('https://abc-1.euw.devtunnels.ms');
  });

  it('does not take wrong answers of a window', async () => {
    let value: unknown;
    const server = await listen(
      (_req, res) => {
        res.end(JSON.stringify({ value }));
      },
      ['127.0.0.1'],
    );
    cleanups.push(() => server.close());
    const other = connectWindow(entryOf('b', server.port));
    const view = viewOf('b', 'website', 2);
    const good = { label: 'a', language: '', fileName: 'a', text: '', isCut: false };

    value = view;
    await expect(other.view()).resolves.toEqual(view);
    for (const wrong of [
      undefined,
      null,
      { ...view, id: 'a' },
      { ...view, name: 1 },
      { ...view, folders: [{}] },
      { ...view, groups: [[{ id: 'x' }]] },
      { ...view, groups: {} },
      { ...view, terminals: null },
      { ...view, terminals: {} },
      { ...view, terminals: [{ ...TERMINAL, id: 1 }] },
      { ...view, terminals: [{ ...TERMINAL, name: undefined }] },
      { ...view, terminals: [{ ...TERMINAL, agent: 1 }] },
      { ...view, terminals: [{ ...TERMINAL, show: 'all' }] },
      { ...view, terminals: [{ ...TERMINAL, canType: 'yes' }] },
    ]) {
      value = wrong;
      await expect(other.view(), JSON.stringify(wrong)).rejects.toThrow('wrong answer');
    }
    for (const wrong of [
      { ok: true, value: { ...good, text: 1 } },
      { ok: true, value: { ...good, text: 'x'.repeat(2 * 1024 * 1024 + 1) } },
      { ok: false, error: 'other' },
      good,
    ]) {
      value = wrong;
      await expect(other.text('t')).rejects.toThrow('wrong answer');
    }
    value = Array.from({ length: 101 }, () => ({ folder: 0, path: 'a' }));
    await expect(other.find('a')).rejects.toThrow('wrong answer');
    value = { ok: true, value: { entries: [{ name: 'a' }] } };
    await expect(other.folder(0, '')).rejects.toThrow('wrong answer');
    value = { ok: true, value: {} };
    await expect(other.open(0, 'a')).rejects.toThrow('wrong answer');
    await expect(other.openLink('t', 'a')).rejects.toThrow('wrong answer');
    const largest = 'A'.repeat(Math.ceil(LIMITS.imageBytes / 3) * 4);
    value = { ok: true, value: { ...PICTURE, data: largest } };
    await expect(other.image('t', 'a')).resolves.toMatchObject({ ok: true });
    for (const wrong of [
      { ...PICTURE, type: 'image/svg+xml' },
      { ...PICTURE, type: 'text/html' },
      { ...PICTURE, data: `${largest}A` },
      { ...PICTURE, data: 1 },
    ]) {
      value = { ok: true, value: wrong };
      await expect(other.image('t', 'a')).rejects.toThrow('wrong answer');
    }
    value = { ok: false, error: 'not-saved' };
    await expect(other.close('t', 'saved')).resolves.toEqual({ ok: false, error: 'not-saved' });
  });

  it('takes a window without terminals, and gives on only what it knows of a terminal', async () => {
    const { terminals, ...old } = viewOf('b', 'website', 2);
    // A window with an older version still has its terminals in the tabs.
    const tab = { ...old.groups[0]?.[0], icon: 'terminal', close: 'terminal' };
    let value: unknown = { ...old, groups: [[tab]] };
    const other = await windowThatAnswers(() => value);
    await expect(other.view()).resolves.toMatchObject({ groups: [[tab]], terminals: [] });
    value = { ...old, terminals: [{ ...TERMINAL, output: 'secret' }] };
    expect((await other.view()).terminals).toEqual(terminals);
  });

  it('ignores an event for a host that is gone', async () => {
    const server = await listen(() => undefined, ['127.0.0.1']);
    await server.close();
    const gone = connectWindow(entryOf('a', server.port));
    gone.event({ kind: 'tabs' });
    // An unhandled rejection would fail this test file.
    await expect(gone.view()).rejects.toThrow();
  });
});

describe('remoteCards', () => {
  const NOW = 10 * MINUTE_MS;
  const record = (title: string, status: TaskStatus, openedAt: number, closedAt?: number) =>
    ({
      version: 1,
      id: title,
      environment: { uri: 'file:///projects/shop', name: 'shop' },
      agent: 'claude',
      title,
      tasks: [{ id: '1', title: 'Task', status }],
      openedAt,
      updatedAt: openedAt,
      ...(closedAt === undefined ? {} : { closedAt, result: 'done' as const }),
      updates: 0,
    }) satisfies ProgressRecord;

  it('puts waiting ones first, then open ones, then closed ones, newest first', () => {
    const cards = remoteCards(
      [
        record('closed old', 'done', 1, 2),
        record('running old', 'running', 2),
        record('closed new', 'done', 9, 10),
        record('waiting old', 'waiting', 1),
        record('queued', 'queued', 5),
        record('running new', 'running', 8),
        record('waiting new', 'waiting', 3),
      ],
      NOW,
    );
    expect(cards.map(({ title }) => title)).toEqual([
      'waiting new',
      'waiting old',
      'running new',
      'queued',
      'running old',
      'closed new',
      'closed old',
    ]);
    expect(cards[0]).toMatchObject({ window: 'shop', agent: 'Claude Code', status: 'waiting' });
  });
});

it('has each text of the page only once', () => {
  expect(new Set(REMOTE_STRINGS).size).toBe(REMOTE_STRINGS.length);
});
