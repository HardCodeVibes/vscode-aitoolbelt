// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The internal API between the windows of this computer: each window has a server on loopback with a
 * token, and the host is the client. No `vscode` import, so it can be tested with real requests.
 */

import * as http from 'node:http';

import { LIMITS } from '../boards/types';
import { listen, tokensEqual } from '../bridge/httpApi';
import {
  badRequest,
  isCloseKind,
  isFolderIndex,
  isId,
  isObject,
  isPath,
  isQuery,
  isText,
  readObject,
  RequestError,
  sendError,
  sendJson,
} from './messages';
import type { RemoteEvent } from './protocol';
import {
  MAX_FOUND,
  MAX_TEXT_BYTES,
  type CloseKind,
  type FolderView,
  type FoundFile,
  type RemoteError,
  type RemotePicture,
  type Result,
  type TabText,
  type TabView,
  type WindowEntry,
  type WindowView,
} from './types';

export type { RemoteEvent } from './protocol';

const LOOPBACK = '127.0.0.1';
const CALL_TIMEOUT_MS = 5_000;
/** Base64 has four characters for three bytes. */
const MAX_PICTURE_LENGTH = Math.ceil(LIMITS.imageBytes / 3) * 4;
/** For a close and an open: a save can wait for a formatter. The page itself waits 30 s. */
const CHANGE_TIMEOUT_MS = 20_000;
/** VS Code can ask the user to sign in to GitHub before it forwards a port. */
const FORWARD_TIMEOUT_MS = 3 * 60_000;
const CALL_PREFIX = '/v1/';
/** The text of a tab has at most 2 MB, but JSON makes some characters longer. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
/** Titles of terminals and WebViews can be long. */
const MAX_NAME_LENGTH = 10_000;
const MAX_ADDRESS_LENGTH = 2_000;

/** What one window can do. The own window is called directly, others over HTTP. */
export interface WindowActions {
  view(): Promise<WindowView>;
  text(tabId: string): Promise<Result<TabText>>;
  close(tabId: string, expected: CloseKind): Promise<Result<void>>;
  folder(folder: number, path: string): Promise<Result<FolderView>>;
  find(query: string): Promise<FoundFile[]>;
  open(folder: number, path: string): Promise<Result<{ tabId: string }>>;
  /** A picture in the text of the tab. `src` is as it is written there. */
  image(tabId: string, src: string): Promise<Result<RemotePicture>>;
  /** Opens the file that a link in the text of the tab leads to. */
  openLink(tabId: string, src: string): Promise<Result<{ tabId: string }>>;
}

/** Internal messages to the host: an event, or "forward the port" from the page of another window. */
export interface HostMessages {
  event(event: RemoteEvent): void;
  forward(): Promise<string | undefined>;
}

const isName = (value: unknown): value is string => isText(value, MAX_NAME_LENGTH);
const isOptionalName = (value: unknown): boolean => value === undefined || isName(value);
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const isListOf = <T>(value: unknown, isItem: (item: unknown) => item is T): value is T[] =>
  Array.isArray(value) && value.every(isItem);

const ICONS: readonly unknown[] = ['code', 'text', 'terminal', 'other'] satisfies TabView['icon'][];
const ERRORS: readonly unknown[] = [
  'gone',
  'changed',
  'no-text',
  'not-saved',
  'not-found',
  'ask-on-computer',
] satisfies RemoteError[];

const isRemoteError = (value: unknown): value is RemoteError => ERRORS.includes(value);

function isRemoteEvent(value: unknown): value is RemoteEvent {
  if (!isObject(value)) {
    return false;
  }
  return value['kind'] === 'text'
    ? isId(value['windowId']) && isId(value['tabId'])
    : value['kind'] === 'tabs' || value['kind'] === 'progress';
}

const isTab = (value: unknown): value is TabView =>
  isObject(value) &&
  isId(value['id']) &&
  isName(value['label']) &&
  isOptionalName(value['description']) &&
  ICONS.includes(value['icon']) &&
  isFlag(value['hasText']) &&
  isFlag(value['isUnsaved']) &&
  isFlag(value['isActive']) &&
  isCloseKind(value['close']);

const isGroup = (value: unknown): value is TabView[] => isListOf(value, isTab);

const isFolder = (value: unknown): value is WindowView['folders'][number] =>
  isObject(value) && isName(value['name']) && isName(value['path']);

const isWindowView = (value: unknown): value is WindowView =>
  isObject(value) &&
  isId(value['id']) &&
  isOptionalName(value['name']) &&
  isFlag(value['isFocused']) &&
  Number.isFinite(value['focusedAt']) &&
  isListOf(value['folders'], isFolder) &&
  isListOf(value['groups'], isGroup);

const isTabText = (value: unknown): value is TabText =>
  isObject(value) &&
  isName(value['label']) &&
  isName(value['language']) &&
  isName(value['fileName']) &&
  isText(value['text'], MAX_TEXT_BYTES) &&
  isFlag(value['isCut']);

const isEntry = (value: unknown): value is FolderView['entries'][number] =>
  isObject(value) && isName(value['name']) && isFlag(value['isFolder']) && isFlag(value['isOpen']);

const isFolderView = (value: unknown): value is FolderView =>
  isObject(value) && isListOf(value['entries'], isEntry);

const isFoundFile = (value: unknown): value is FoundFile =>
  isObject(value) && isFolderIndex(value['folder']) && isPath(value['path']);

const isOpened = (value: unknown): value is { tabId: string } =>
  isObject(value) && isId(value['tabId']);

// Never SVG: it can hold scripts.
const PICTURE_TYPES: readonly unknown[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const isPicture = (value: unknown): value is RemotePicture =>
  isObject(value) &&
  PICTURE_TYPES.includes(value['type']) &&
  isText(value['data'], MAX_PICTURE_LENGTH);

const isNothing = (value: unknown): value is undefined => value === undefined;

/** Does the work of one call. It checks the values again: this server does not trust the host. */
async function run(
  name: string,
  values: Record<string, unknown>,
  actions: WindowActions,
  host: HostMessages,
): Promise<unknown> {
  const { tabId, expected, folder, path, query, src, event } = values;
  switch (name) {
    case 'view':
      return await actions.view();
    case 'text':
      if (isId(tabId)) {
        return await actions.text(tabId);
      }
      break;
    case 'close':
      if (isId(tabId) && isCloseKind(expected)) {
        return await actions.close(tabId, expected);
      }
      break;
    case 'folder':
      if (isFolderIndex(folder) && isPath(path)) {
        return await actions.folder(folder, path);
      }
      break;
    case 'find':
      if (isQuery(query)) {
        return await actions.find(query);
      }
      break;
    case 'open':
      if (isFolderIndex(folder) && isPath(path)) {
        return await actions.open(folder, path);
      }
      break;
    case 'image':
      if (isId(tabId) && isPath(src)) {
        return await actions.image(tabId, src);
      }
      break;
    case 'openLink':
      if (isId(tabId) && isPath(src)) {
        return await actions.openLink(tabId, src);
      }
      break;
    case 'event':
      if (isRemoteEvent(event)) {
        host.event(event);
        return undefined;
      }
      break;
    case 'forward':
      return await host.forward();
    default:
      throw new RequestError(404, 'not-found');
  }
  throw badRequest();
}

export function serveWindow(
  actions: WindowActions,
  token: string,
  host: HostMessages,
): Promise<{ port: number; close(): Promise<void> }> {
  const answer = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    // Browsers send this header. The internal API is never for web pages.
    if (req.headers.origin !== undefined) {
      throw new RequestError(403, 'forbidden');
    }
    if (!tokensEqual(req.headers.authorization ?? '', `Bearer ${token}`)) {
      throw new RequestError(401, 'no-token');
    }
    if (req.method !== 'POST' || req.url?.startsWith(CALL_PREFIX) !== true) {
      throw new RequestError(404, 'not-found');
    }
    const name = req.url.slice(CALL_PREFIX.length);
    sendJson(res, 200, { value: await run(name, await readObject(req), actions, host) });
  };
  return listen(
    (req, res) => {
      answer(req, res).catch((error: unknown) => {
        sendError(res, error);
      });
    },
    [LOOPBACK],
  );
}

function post(entry: WindowEntry, name: string, body: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: LOOPBACK,
        port: entry.port,
        path: CALL_PREFIX + name,
        method: 'POST',
        // A kept connection could be closed by the other window at the moment when we use it.
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${entry.token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_ANSWER_BYTES) {
            response.destroy(new Error('The answer of the window is too large.'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          if (response.statusCode === 200) {
            resolve(Buffer.concat(chunks).toString('utf8'));
          } else {
            reject(new Error(`The window answered with the status ${response.statusCode}.`));
          }
        });
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

function checked<T>(value: unknown, isValue: (value: unknown) => value is T): T {
  if (!isValue(value)) {
    throw new Error('The window sent a wrong answer.');
  }
  return value;
}

function checkedResult<T>(answer: unknown, isValue: (value: unknown) => value is T): Result<T> {
  const { ok, value, error } = checked(answer, isObject);
  return ok === true
    ? { ok, value: checked(value, isValue) }
    : { ok: false, error: checked(error, isRemoteError) };
}

/**
 * Each call has a time limit of 5 s, a close and an open have 20 s, and "forward" can wait for the user. A
 * window that does not answer rejects the call. Tests use a shorter limit for "forward".
 */
export function connectWindow(
  entry: WindowEntry,
  forwardTimeoutMs = FORWARD_TIMEOUT_MS,
): WindowActions & HostMessages {
  const call = async (
    name: string,
    values: Record<string, unknown> = {},
    timeoutMs = CALL_TIMEOUT_MS,
  ): Promise<unknown> => {
    const answer: unknown = JSON.parse(await post(entry, name, JSON.stringify(values), timeoutMs));
    return checked(answer, isObject)['value'];
  };
  const isThisWindow = (value: unknown): value is WindowView =>
    isWindowView(value) && value.id === entry.id;
  const isAddress = (value: unknown): value is string | undefined =>
    value === undefined || isText(value, MAX_ADDRESS_LENGTH);
  const isFound = (value: unknown): value is FoundFile[] =>
    isListOf(value, isFoundFile) && value.length <= MAX_FOUND;
  return {
    view: async () => checked(await call('view'), isThisWindow),
    text: async (tabId) => checkedResult(await call('text', { tabId }), isTabText),
    close: async (tabId, expected) =>
      checkedResult(await call('close', { tabId, expected }, CHANGE_TIMEOUT_MS), isNothing),
    folder: async (folder, path) =>
      checkedResult(await call('folder', { folder, path }), isFolderView),
    find: async (query) => checked(await call('find', { query }), isFound),
    open: async (folder, path) =>
      checkedResult(await call('open', { folder, path }, CHANGE_TIMEOUT_MS), isOpened),
    image: async (tabId, src) => checkedResult(await call('image', { tabId, src }), isPicture),
    openLink: async (tabId, src) =>
      checkedResult(await call('openLink', { tabId, src }, CHANGE_TIMEOUT_MS), isOpened),
    event: (event) => {
      // The host can be gone. The page loads everything again when it connects to the next one.
      call('event', { event }).catch(() => undefined);
    },
    forward: async () => checked(await call('forward', {}, forwardTimeoutMs), isAddress),
  };
}
