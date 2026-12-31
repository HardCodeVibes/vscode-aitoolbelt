// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The public API of the host window: page, login, windows and events. Everything that comes in can be
 * from a stranger. No `vscode` import, so it can be tested with real requests.
 */

import { createHash, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import type * as http from 'node:http';
import * as path from 'node:path';
import { TLSSocket } from 'node:tls';

import { tokensEqual } from '../bridge/httpApi';
import {
  deviceName,
  hashSecret,
  isAllowedHost,
  isAllowedOrigin,
  newSecret,
  readSession,
  sameUser,
  SESSION_MS,
  sessionCookie,
  TryLimit,
  type KnownHosts,
} from './access';
import {
  badRequest,
  isCloseKind,
  isFolderIndex,
  isId,
  isPath,
  isQuery,
  isScreenVersion,
  isTerminalKey,
  isText,
  MAX_BODY_BYTES,
  MAX_IMAGES_BODY_BYTES,
  readMessage,
  readObject,
  RequestError,
  sendError,
  sendJson,
} from './messages';
import { checkPassword, MAX_PASSWORD } from './password';
import type { PageState, RemoteCard, RemoteEvent, RemoteString } from './protocol';
import type { RemoteStore } from './store';
import { KEY_HEADER, type RemoteError, type Result, type SessionEntry } from './types';
import { withImages, type WindowActions } from './windowApi';

const USED_AT_PAUSE_MS = 60_000;
const COMMENT_MS = 20_000;
/** Per session. */
const MAX_STREAMS = 10;
/** An event has less than 1 KB, so a client with this much waiting does not read any more. */
const MAX_WAITING_BYTES = 64 * 1024;
/** One check takes about 0.1 s. */
const MAX_WAITING_CHECKS = 10;
/** Messages with pictures at one time, for all sessions: each one can need 16 MB and more. */
const MAX_BIG_BODIES = 2;

const API = '/api/';
const ASSETS = '/assets/';
const TITLE: RemoteString = 'Remote Control';
const WRONG_ADDRESS: RemoteString =
  'This address does not work here. Open the address that the page "Remote Control" in VS Code shows.';

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

const ERROR_STATUS: Record<RemoteError, number> = {
  gone: 404,
  'not-found': 404,
  changed: 409,
  'not-saved': 409,
  'ask-on-computer': 409,
  'no-text': 422,
  'input-off': 403,
  'not-shown': 422,
  'no-image': 422,
};

export interface HostOptions {
  store: RemoteStore;
  userName: string;
  passwordHash(): Promise<string | undefined>;
  known(): KnownHosts;
  /** By window id. The own window is in it too. */
  windows(): Promise<ReadonlyMap<string, WindowActions>>;
  progress(): RemoteCard[];
  /** The translated REMOTE_STRINGS. */
  strings(): Record<string, string>;
  language: string;
  pageFolder: string;
  now?: () => number;
}

/**
 * Does the browser use HTTPS? The port forwarding of VS Code connects to loopback with HTTP and tells it
 * in a header. On the network address, everybody could send this header.
 */
function isHttps({ socket, headers }: http.IncomingMessage): boolean {
  return (
    socket instanceof TLSSocket ||
    (socket.localAddress === '127.0.0.1' && headers['x-forwarded-proto'] === 'https')
  );
}

/**
 * Pages of other dev tunnels and of other local ports pass the check of the origin, and the browser sends
 * them our cookie. But for this type it asks with OPTIONS first, and we never allow that. So there must
 * be no POST without this check.
 */
function isJson(req: http.IncomingMessage): boolean {
  const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  return type === 'application/json';
}

/** The rules for host and origin: for each request, before anything else. */
function checkSender(req: http.IncomingMessage, known: KnownHosts): void {
  if (!isAllowedHost(req.headers.host, known)) {
    throw new RequestError(403, 'forbidden');
  }
  if (req.method === 'POST') {
    if (!isAllowedOrigin(req.headers.origin, known)) {
      throw new RequestError(403, 'forbidden');
    }
    if (!isJson(req)) {
      throw new RequestError(415, 'no-json');
    }
  } else if (req.method !== 'GET') {
    throw new RequestError(405, 'wrong-method');
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sendPage(res: http.ServerResponse, options: HostOptions): void {
  const nonce = randomBytes(16).toString('base64');
  const strings = options.strings();
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      "script-src 'self'",
      `style-src 'self' 'nonce-${nonce}'`,
      "font-src 'self'",
      "connect-src 'self'",
      // "blob:": pictures and diagrams of Markdown files. The page makes these addresses itself.
      "img-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join('; '),
  );
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html>
<html lang="${escapeHtml(options.language)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <link rel="stylesheet" href="${ASSETS}index.css">
  <title>${escapeHtml(strings[TITLE] ?? TITLE)}</title>
</head>
<body>
  <div id="root" data-nonce="${nonce}" data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script type="module" src="${ASSETS}index.js"></script>
</body>
</html>`);
}

/** For a person who opened an address that we do not know. It has no names: the page can be a stranger's. */
function sendWrongAddress(res: http.ServerResponse, options: HostOptions): void {
  const strings = options.strings();
  const text = (name: RemoteString): string => escapeHtml(strings[name] ?? name);
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html>
<html lang="${escapeHtml(options.language)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <title>${text(TITLE)}</title>
</head>
<body>
  <h1>${text(TITLE)}</h1>
  <p>${text(WRONG_ADDRESS)}</p>
</body>
</html>`);
}

function sendDone(res: http.ServerResponse): void {
  res.writeHead(204, { 'Cache-Control': 'no-store' });
  res.end();
}

/** Checks one password after the other: tries at the same time would all pass the limit. */
class PasswordQueue {
  private readonly limit = new TryLimit();
  private waiting = 0;
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: HostOptions,
    private readonly now: () => number,
  ) {}

  /** The stored hash that fits. Rejects when the sign-in is wrong or must wait. */
  async check(user: string, password: string): Promise<string> {
    if (this.waiting >= MAX_WAITING_CHECKS) {
      throw new RequestError(429, 'wait', 1);
    }
    this.waiting++;
    const result = this.last.then(() => this.checkNow(user, password));
    this.last = result.catch(() => undefined);
    try {
      return await result;
    } finally {
      this.waiting--;
    }
  }

  private async checkNow(user: string, password: string): Promise<string> {
    const waitMs = this.limit.waitMs(this.now());
    if (waitMs > 0) {
      throw new RequestError(429, 'wait', Math.ceil(waitMs / 1000));
    }
    const hash = await this.options.passwordHash();
    // Also for a wrong user name: the time of the answer must not tell which part is wrong.
    const isRight = hash !== undefined && (await checkPassword(password, hash));
    if (!isRight || !sameUser(user, this.options.userName)) {
      this.limit.wrong(this.now());
      throw new RequestError(401, 'wrong');
    }
    this.limit.right();
    return hash;
  }
}

/** The open event streams, the oldest first. */
class EventStreams {
  private readonly streams = new Map<http.ServerResponse, string>();

  get isEmpty(): boolean {
    return this.streams.size === 0;
  }

  /** `session` is the hash of the session key. */
  add(res: http.ServerResponse, session: string): void {
    if (res.destroyed) {
      return; // The client is gone already, so "close" would never come.
    }
    const own = [...this.streams].filter(([, other]) => other === session);
    const oldest = own[0]?.[0];
    if (oldest && own.length >= MAX_STREAMS) {
      this.end(oldest);
    }
    res.once('close', () => {
      this.streams.delete(res);
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    this.streams.set(res, session);
    // So the browser knows at once that the stream is open.
    this.write(res, ':\n\n');
  }

  writeAll(text: string): void {
    for (const res of this.streams.keys()) {
      this.write(res, text);
    }
  }

  /** Ends the streams of all other sessions. */
  keep(isKept: (session: string) => boolean): void {
    for (const [res, session] of this.streams) {
      if (!isKept(session)) {
        this.end(res);
      }
    }
  }

  private write(res: http.ServerResponse, text: string): void {
    res.write(text);
    if (res.writableLength > MAX_WAITING_BYTES) {
      this.streams.delete(res);
      res.destroy();
    }
  }

  private end(res: http.ServerResponse): void {
    this.streams.delete(res);
    res.end();
  }
}

/** Only the known parts: a program that has just the cookie can read the events too. */
function plainEvent(event: RemoteEvent): RemoteEvent {
  switch (event.kind) {
    case 'text':
      return { kind: event.kind, windowId: event.windowId, tabId: event.tabId };
    case 'screen':
      return { kind: event.kind, windowId: event.windowId, terminalId: event.terminalId };
    default:
      return { kind: event.kind };
  }
}

/**
 * Browsers send a cookie to all ports of a computer, so every other server on this address gets it. The
 * page keeps this key in its storage, and that belongs to one port only.
 */
function checkKey(req: http.IncomingMessage, { keyHash }: SessionEntry): void {
  const key = req.headers[KEY_HEADER.toLowerCase()];
  if (typeof key !== 'string' || !tokensEqual(hashSecret(key), keyHash)) {
    throw new RequestError(401, 'signed-out');
  }
}

type WindowCall = (window: WindowActions) => Promise<Result<unknown>>;

/** The calls that type in a terminal. The window looks at the switch again. */
const whenInputAllowed =
  (store: RemoteStore, call: WindowCall): WindowCall =>
  async (window) =>
    (await store.isInputAllowed()) ? call(window) : { ok: false, error: 'input-off' };

/** Which work a request below `/api/windows/<id>/` asks for. Checks all its values. */
async function readWindowCall(
  req: http.IncomingMessage,
  route: readonly string[],
  query: URLSearchParams,
  store: RemoteStore,
  maxTextBytes: number,
): Promise<WindowCall> {
  const [area, id = '', action] = route;
  const isItem = (area === 'tabs' || area === 'terminals') && route.length === 3 && isId(id);
  switch (`${req.method} ${isItem ? `${area}/*/${action}` : route.join('/')}`) {
    case 'GET tabs/*/text':
      return (window) => window.text(id);
    case 'POST tabs/*/close': {
      const { expected } = await readObject(req);
      if (!isCloseKind(expected)) {
        throw badRequest();
      }
      return (window) => window.close(id, expected);
    }
    case 'GET tabs/*/image': {
      const src = query.get('src');
      if (!isPath(src)) {
        throw badRequest();
      }
      return (window) => window.image(id, src);
    }
    case 'POST tabs/*/open': {
      const { src } = await readObject(req);
      if (!isPath(src)) {
        throw badRequest();
      }
      return (window) => window.openLink(id, src);
    }
    case 'GET terminals/*/screen': {
      const since = query.get('since') ?? undefined;
      if (since !== undefined && !isScreenVersion(since)) {
        throw badRequest();
      }
      return (window) => window.screen(id, since);
    }
    case 'POST terminals/*/text': {
      const { text, images } = readMessage(await readObject(req, maxTextBytes));
      return whenInputAllowed(store, (window) => window.sendText(id, text, ...withImages(images)));
    }
    case 'POST terminals/*/key': {
      const { key } = await readObject(req);
      if (!isTerminalKey(key)) {
        throw badRequest();
      }
      return whenInputAllowed(store, (window) => window.sendKey(id, key));
    }
    case 'POST terminals/*/close':
      await readObject(req);
      return (window) => window.closeTerminal(id);
    case 'GET files': {
      const number = query.get('folder') ?? '';
      const folder = /^\d+$/.test(number) ? Number(number) : undefined;
      const below = query.get('path');
      if (!isFolderIndex(folder) || !isPath(below)) {
        throw badRequest();
      }
      return (window) => window.folder(folder, below);
    }
    case 'GET find': {
      const text = query.get('query');
      if (!isQuery(text)) {
        throw badRequest();
      }
      return async (window) => ({ ok: true, value: await window.find(text) });
    }
    case 'POST open': {
      const { folder, path: below } = await readObject(req);
      if (!isFolderIndex(folder) || !isPath(below)) {
        throw badRequest();
      }
      return (window) => window.open(folder, below);
    }
    default:
      throw new RequestError(404, 'not-found');
  }
}

/** Is this the only route that takes pictures? */
const isTextRoute = ({ method }: http.IncomingMessage, route: readonly string[]): boolean =>
  method === 'POST' && route.length === 4 && route[1] === 'terminals' && route[3] === 'text';

/** No id has a slash. With an encoded one, a part could look like a whole route. */
function decodeParts(route: string): string[] {
  let parts: string[];
  try {
    parts = route.split('/').map(decodeURIComponent);
  } catch {
    throw new RequestError(404, 'not-found');
  }
  if (parts.some((part) => part === '' || /[/\\]/.test(part))) {
    throw new RequestError(404, 'not-found');
  }
  return parts;
}

export function createHostApi(options: HostOptions): {
  handler: http.RequestListener;
  send(event: RemoteEvent): void;
  close(): void;
} {
  const { store, now = Date.now } = options;
  const passwords = new PasswordQueue(options, now);
  const streams = new EventStreams();
  /** When this window wrote `usedAt` of a session, for requests that come at the same time. */
  const written = new Map<string, number>();
  // Only these names are ever used, so a request cannot lead to another file.
  const assets = new Set(
    readdirSync(options.pageFolder, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }) => name),
  );

  const isAlive = ({ usedAt }: SessionEntry): boolean => now() - usedAt <= SESSION_MS;

  async function findSession(
    req: http.IncomingMessage,
  ): Promise<{ key: string; entry: SessionEntry }> {
    const key = readSession(req.headers.cookie, isHttps(req));
    if (key !== undefined) {
      const hash = hashSecret(key);
      const entry = (await store.sessions()).find((other) => other.hash === hash);
      if (entry && isAlive(entry)) {
        return { key, entry };
      }
    }
    throw new RequestError(401, 'signed-out');
  }

  /** Use keeps a session, also in the browser: its cookie has a time limit too. */
  async function keepSession(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    key: string,
    { hash, usedAt }: SessionEntry,
  ): Promise<void> {
    const time = now();
    if (time - Math.max(usedAt, written.get(hash) ?? 0) < USED_AT_PAUSE_MS) {
      return;
    }
    written.set(hash, time);
    try {
      await store.changeSessions((all) =>
        all.map((other) => (other.hash === hash ? { ...other, usedAt: time } : other)),
      );
    } catch {
      return; // Another window has the lock. The next minute is early enough.
    }
    res.setHeader('Set-Cookie', sessionCookie(key, isHttps(req)));
  }

  async function signOut(hash: string): Promise<void> {
    await store.changeSessions((all) => all.filter((other) => other.hash !== hash));
    written.delete(hash);
    streams.keep((other) => other !== hash);
  }

  async function signIn(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { user, password, code } = await readObject(req);
    let checkedHash: string | undefined;
    if (isText(code, MAX_PASSWORD)) {
      if (!(await store.useCode(hashSecret(code)))) {
        throw new RequestError(401, 'wrong');
      }
    } else if (isText(user, MAX_PASSWORD) && isText(password, MAX_PASSWORD)) {
      checkedHash = await passwords.check(user, password);
    } else {
      throw badRequest();
    }
    const cookieKey = newSecret(32);
    const key = newSecret(32);
    const time = now();
    const entry: SessionEntry = {
      hash: hashSecret(cookieKey),
      keyHash: hashSecret(key),
      device: deviceName(req.headers['user-agent']),
      createdAt: time,
      usedAt: time,
    };
    // A phone that scans again would else be in the list of devices two times.
    const oldKey = readSession(req.headers.cookie, isHttps(req));
    const oldHash = oldKey === undefined ? undefined : hashSecret(oldKey);
    await store.changeSessions(async (all) => {
      // With the lock: a new password signs out all devices after this, or it is seen here.
      if (checkedHash !== undefined && (await options.passwordHash()) !== checkedHash) {
        throw new RequestError(401, 'wrong');
      }
      return [...all.filter((other) => isAlive(other) && other.hash !== oldHash), entry];
    });
    streams.keep((other) => other !== oldHash);
    res.setHeader('Set-Cookie', sessionCookie(cookieKey, isHttps(req)));
    sendJson(res, 200, { key });
  }

  async function readState(): Promise<PageState> {
    const windows = [...(await options.windows()).values()];
    const views = await Promise.all(
      // A window that was just closed, or that hangs, is left out.
      windows.map((window) => window.view().catch(() => undefined)),
    );
    return {
      windows: views.filter((view) => view !== undefined).sort((a, b) => b.focusedAt - a.focusedAt),
      cards: options.progress(),
      isInputAllowed: await store.isInputAllowed(),
    };
  }

  let bigBodies = 0;

  /**
   * Does the work with the limit for the body. The small one is for all. The big one is only for a
   * signed-in device that may type, and before that nothing of the body is read.
   */
  async function withBodyLimit(
    req: http.IncomingMessage,
    route: readonly string[],
    work: (maxTextBytes: number) => Promise<void>,
  ): Promise<void> {
    // Without a length, nobody knows how big it gets.
    const length = Number(req.headers['content-length'] ?? Infinity);
    if (!isTextRoute(req, route) || length <= MAX_BODY_BYTES) {
      await work(MAX_BODY_BYTES);
      return;
    }
    if (!(await store.isInputAllowed())) {
      throw new RequestError(ERROR_STATUS['input-off'], 'input-off');
    }
    if (bigBodies >= MAX_BIG_BODIES) {
      throw new RequestError(429, 'wait', 1);
    }
    bigBodies++;
    try {
      await work(MAX_IMAGES_BODY_BYTES);
    } finally {
      bigBodies--;
    }
  }

  async function answerWindow(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: readonly string[],
    query: URLSearchParams,
    maxTextBytes: number,
  ): Promise<void> {
    const [id = '', ...rest] = route;
    const call = await readWindowCall(req, rest, query, store, maxTextBytes);
    if (req.method === 'POST') {
      // The body can take long, and the user can sign this device out in the meantime.
      checkKey(req, (await findSession(req)).entry);
    }
    const window = (await options.windows()).get(id);
    if (!window) {
      throw new RequestError(404, 'gone');
    }
    const result = await call(window).catch(() => {
      throw new RequestError(502, 'no-answer');
    });
    if (!result.ok) {
      throw new RequestError(ERROR_STATUS[result.error], result.error);
    }
    if (result.value === undefined) {
      sendDone(res);
    } else {
      sendJson(res, 200, result.value);
    }
  }

  async function sendAsset(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    name: string,
  ): Promise<void> {
    if (!assets.has(name)) {
      throw new RequestError(404, 'not-found');
    }
    const content = await fs.readFile(path.join(options.pageFolder, name));
    const etag = `"${createHash('sha256').update(content).digest('base64url')}"`;
    // Some names stay the same after an update of the extension, so the browser asks each time.
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', etag);
    // A tunnel that compresses puts "W/" before the tag.
    if (req.headers['if-none-match']?.replace(/^W\//, '') === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[path.extname(name)] ?? 'application/octet-stream',
      'Content-Length': content.length,
    });
    res.end(content);
  }

  async function answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const [target = '', search = ''] = (req.url ?? '').split(/\?(.*)/s);
    const name = `${req.method} ${target}`;
    if (name === 'GET /' && !isAllowedHost(req.headers.host, options.known())) {
      sendWrongAddress(res, options);
      return;
    }
    checkSender(req, options.known());

    if (name === 'GET /') {
      sendPage(res, options);
      return;
    }
    if (name.startsWith(`GET ${ASSETS}`)) {
      await sendAsset(req, res, target.slice(ASSETS.length));
      return;
    }
    if (!target.startsWith(API)) {
      throw new RequestError(404, 'not-found');
    }
    if (name === 'POST /api/sign-in') {
      await signIn(req, res);
      return;
    }

    const { key, entry } = await findSession(req);
    if (name === 'GET /api/events') {
      // EventSource cannot send headers, so here the cookie is enough. It does not keep the session: the
      // page asks for the state too.
      streams.add(res, entry.hash);
      // A sign-out since the check of the session did not see this stream.
      checkStreams();
      return;
    }
    checkKey(req, entry);
    if (name === 'POST /api/sign-out') {
      await signOut(entry.hash);
      sendDone(res);
      return;
    }
    await keepSession(req, res, key, entry);
    if (name === 'GET /api/state') {
      sendJson(res, 200, await readState());
      return;
    }
    const [area, ...route] = decodeParts(target.slice(API.length));
    if (area !== 'windows') {
      throw new RequestError(404, 'not-found');
    }
    await withBodyLimit(req, route, (maxTextBytes) =>
      answerWindow(req, res, route, new URLSearchParams(search), maxTextBytes),
    );
  }

  /** The page in VS Code signs devices out, also from another window. */
  async function endOldStreams(): Promise<void> {
    if (streams.isEmpty) {
      return;
    }
    const alive = new Set((await store.sessions()).filter(isAlive).map(({ hash }) => hash));
    streams.keep((session) => alive.has(session));
  }
  const checkStreams = (): void => {
    // The file can be busy for a moment. The next check comes soon.
    endOldStreams().catch(() => undefined);
  };

  const watcher = store.watch(checkStreams);
  const timer = setInterval(() => {
    // Without this, routers and tunnels cut a quiet connection.
    streams.writeAll(':\n\n');
    // Not every system can watch files.
    checkStreams();
  }, COMMENT_MS);

  return {
    handler: (req, res) => {
      answer(req, res).catch((error: unknown) => {
        sendError(res, error);
      });
    },
    send: (event) => {
      streams.writeAll(`data: ${JSON.stringify(plainEvent(event))}\n\n`);
    },
    close: () => {
      clearInterval(timer);
      watcher.dispose();
      streams.keep(() => false);
    },
  };
}
