// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { PageState, RemoteEvent } from '../../remote/protocol';
import {
  KEY_HEADER,
  type CloseKind,
  type FolderView,
  type FoundFile,
  type RemoteError,
  type RemotePicture,
  type TabText,
  type TerminalKey,
  type TerminalScreenView,
} from '../../remote/types';
import { SessionKey } from './sessionKey';

/** A window that hangs makes the state take 5 s. */
const STATE_TIMEOUT_MS = 10_000;
/** A text can have 2 MB. */
const TIMEOUT_MS = 30_000;
/** Up to 16 MB, from a phone that is not at home. */
const PICTURES_TIMEOUT_MS = 120_000;

/**
 * - `forbidden`: the computer does not know the address of this page.
 * - `wait`: too many pictures are on their way to the computer. The sign-in reads its 429 itself.
 * - `too-large`: the computer did not read all of the request.
 */
type AnswerError = RemoteError | 'forbidden' | 'wait' | 'too-large';

const ANSWER_ERRORS: readonly unknown[] = [
  'gone',
  'changed',
  'no-text',
  'not-saved',
  'not-found',
  'ask-on-computer',
  'input-off',
  'not-shown',
  'no-image',
  'forbidden',
  'wait',
  'too-large',
] satisfies AnswerError[];

/** The session ended, or there is none. */
export class SignedOutError extends Error {}

export class RemoteRequestError extends Error {
  /** `no-answer`: the server or the window could not do it, for example because the window hangs. */
  constructor(readonly error: AnswerError | 'offline' | 'no-answer') {
    super(error);
  }
}

export interface RemoteClient {
  signIn(
    body: { user: string; password: string } | { code: string },
  ): Promise<'ok' | 'wrong' | { waitSeconds: number }>;
  signOut(): Promise<void>;
  state(): Promise<PageState>;
  text(windowId: string, tabId: string): Promise<TabText>;
  /** `expected` is the kind that the shown warning was for. */
  close(windowId: string, tabId: string, expected: CloseKind): Promise<void>;
  folder(windowId: string, folder: number, path: string): Promise<FolderView>;
  find(windowId: string, query: string): Promise<FoundFile[]>;
  open(windowId: string, folder: number, path: string): Promise<{ tabId: string }>;
  /** A picture in the text of a tab. `src` is as it is written there. */
  picture(windowId: string, tabId: string, src: string): Promise<Blob>;
  /** Opens the file that a link in the text of a tab leads to. */
  openLink(windowId: string, tabId: string, src: string): Promise<{ tabId: string }>;
  /** Only what changed since this version. `signal` ends the request. */
  screen(
    windowId: string,
    terminalId: string,
    since?: string,
    signal?: AbortSignal,
  ): Promise<TerminalScreenView>;
  closeTerminal(windowId: string, terminalId: string): Promise<void>;
  /**
   * Also presses Enter. After `offline` or `no-answer`, the text can have arrived. `images` are PNG or JPEG
   * files as Base64.
   */
  sendText(
    windowId: string,
    terminalId: string,
    text: string,
    images?: readonly string[],
  ): Promise<void>;
  sendKey(windowId: string, terminalId: string, key: TerminalKey): Promise<void>;
  /** Does not connect again by itself. */
  events(on: (event: RemoteEvent) => void, onLost: () => void): { close(): void };
}

/** Takes the one-time code of the QR code out of the address, so it is not in the history. */
export function takeCode(): string | undefined {
  const code = /^#code=(.+)$/.exec(location.hash)?.[1];
  if (code !== undefined) {
    history.replaceState(history.state, '', location.pathname);
  }
  return code;
}

/** With plain headers, so more can be added. */
type PlainInit = Omit<RequestInit, 'headers'> & { headers?: Record<string, string> };

/** `AbortSignal.any` is too new for some phones. */
function endOf(timeoutMs: number, stop: AbortSignal | null | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!stop) {
    return timeout;
  }
  const first = new AbortController();
  const end = (): void => {
    first.abort();
  };
  timeout.addEventListener('abort', end);
  stop.addEventListener('abort', end);
  if (stop.aborted) {
    end();
  }
  return first.signal;
}

async function send(url: string, init: PlainInit, timeoutMs = TIMEOUT_MS): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: endOf(timeoutMs, init.signal) });
  } catch {
    throw new RemoteRequestError('offline');
  }
}

async function errorOf(response: Response): Promise<RemoteRequestError> {
  let code: unknown;
  try {
    code = ((await response.json()) as { error?: unknown } | null)?.error;
  } catch {
    // Not from our server, for example from the tunnel.
  }
  return new RemoteRequestError(ANSWER_ERRORS.includes(code) ? (code as AnswerError) : 'no-answer');
}

async function check(response: Response): Promise<Response> {
  if (response.status === 401) {
    throw new SignedOutError();
  }
  if (!response.ok) {
    throw await errorOf(response);
  }
  return response;
}

async function read<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw new RemoteRequestError('offline'); // The connection ended in the middle.
  }
}

const postOf = (body: unknown): PlainInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const windowUrl = (windowId: string): string => `/api/windows/${encodeURIComponent(windowId)}`;
const tabUrl = (windowId: string, tabId: string): string =>
  `${windowUrl(windowId)}/tabs/${encodeURIComponent(tabId)}`;

const terminalUrl = (windowId: string, terminalId: string): string =>
  `${windowUrl(windowId)}/terminals/${encodeURIComponent(terminalId)}`;

function toBlob({ type, data }: RemotePicture): Blob {
  return new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type });
}

export function createClient(): RemoteClient {
  const sessionKey = new SessionKey();

  /** With the key of the session. */
  const ask = async (url: string, init: PlainInit = {}, timeoutMs?: number): Promise<Response> => {
    const key = sessionKey.read();
    const headers = { ...init.headers, ...(key !== undefined && { [KEY_HEADER]: key }) };
    const response = await send(url, { ...init, headers }, timeoutMs);
    if (response.status === 401) {
      sessionKey.remove(key);
    }
    return check(response);
  };
  const get = async <T>(url: string, timeoutMs?: number): Promise<T> =>
    read<T>(await ask(url, {}, timeoutMs));
  const post = (url: string, body: unknown, timeoutMs?: number): Promise<Response> =>
    ask(url, postOf(body), timeoutMs);

  return {
    async signIn(body) {
      const response = await send('/api/sign-in', postOf(body));
      if (response.status === 401) {
        return 'wrong';
      }
      if (response.status === 429) {
        return { waitSeconds: Number(response.headers.get('Retry-After')) || 1 };
      }
      const { key } = await read<{ key: string }>(await check(response));
      sessionKey.write(key);
      return 'ok';
    },
    async signOut() {
      const key = sessionKey.read();
      await post('/api/sign-out', {});
      sessionKey.remove(key);
    },
    state: () => get('/api/state', STATE_TIMEOUT_MS),
    text: (windowId, tabId) => get(`${tabUrl(windowId, tabId)}/text`),
    async close(windowId, tabId, expected) {
      await post(`${tabUrl(windowId, tabId)}/close`, { expected });
    },
    folder(windowId, folder, path) {
      const query = new URLSearchParams({ folder: String(folder), path });
      return get(`${windowUrl(windowId)}/files?${query.toString()}`);
    },
    find(windowId, query) {
      return get(`${windowUrl(windowId)}/find?${new URLSearchParams({ query }).toString()}`);
    },
    async open(windowId, folder, path) {
      const response = await post(`${windowUrl(windowId)}/open`, { folder, path });
      return (await response.json()) as { tabId: string };
    },
    async picture(windowId, tabId, src) {
      const query = new URLSearchParams({ src });
      return toBlob(await get(`${tabUrl(windowId, tabId)}/image?${query.toString()}`));
    },
    async openLink(windowId, tabId, src) {
      return read(await post(`${tabUrl(windowId, tabId)}/open`, { src }));
    },
    async screen(windowId, terminalId, since, signal) {
      const query = since === undefined ? '' : `?${new URLSearchParams({ since }).toString()}`;
      const url = `${terminalUrl(windowId, terminalId)}/screen${query}`;
      return read(await ask(url, signal ? { signal } : {}));
    },
    async closeTerminal(windowId, terminalId) {
      await post(`${terminalUrl(windowId, terminalId)}/close`, {});
    },
    async sendText(windowId, terminalId, text, images = []) {
      const url = `${terminalUrl(windowId, terminalId)}/text`;
      if (images.length > 0) {
        await post(url, { text, images }, PICTURES_TIMEOUT_MS);
      } else {
        await post(url, { text });
      }
    },
    async sendKey(windowId, terminalId, key) {
      await post(`${terminalUrl(windowId, terminalId)}/key`, { key });
    },
    events(on, onLost) {
      const source = new EventSource('/api/events');
      source.onopen = () => {
        // Changes between the last answer and now had no listener.
        on({ kind: 'tabs' });
      };
      source.onmessage = ({ data }: MessageEvent<string>) => {
        on(JSON.parse(data) as RemoteEvent);
      };
      source.onerror = () => {
        source.close();
        onLost();
      };
      return {
        close: () => {
          source.close();
        },
      };
    },
  };
}
