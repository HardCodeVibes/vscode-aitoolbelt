// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RemoteEvent } from '../../src/remote/protocol';
import {
  createClient,
  RemoteRequestError,
  SignedOutError,
  type RemoteClient,
} from '../../src/webview/phone/client';

const request = vi.fn<typeof fetch>();
const KEY = 'k'.repeat(43);
let client: RemoteClient;

beforeEach(() => {
  localStorage.clear();
  client = createClient();
  request.mockReset();
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(status: number, body?: unknown, headers: Record<string, string> = {}): void {
  const text = body === undefined ? null : JSON.stringify(body);
  request.mockResolvedValueOnce(new Response(text, { status, headers }));
}

describe('requests', () => {
  it('knows all answers of the sign-in', async () => {
    answer(200, { key: KEY });
    expect(await client.signIn({ code: 'abc' })).toBe('ok');
    const [url, init] = request.mock.calls[0] ?? [];
    expect([url, init?.method, init?.body]).toEqual(['/api/sign-in', 'POST', '{"code":"abc"}']);
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    answer(401, { error: 'wrong' });
    expect(await client.signIn({ user: 'a', password: 'b' })).toBe('wrong');
    answer(429, { error: 'wait' }, { 'Retry-After': '30' });
    expect(await client.signIn({ user: 'a', password: 'b' })).toEqual({ waitSeconds: 30 });
    answer(500, { error: 'failed' });
    await expect(client.signIn({ code: 'abc' })).rejects.toMatchObject({ error: 'no-answer' });
  });

  it('puts ids and paths safely into the address', async () => {
    answer(200, { entries: [] });
    await client.folder('w/1', 0, 'Übung #1/50%');
    answer(200, []);
    await client.find('w1', 'a&b');
    answer(204);
    await client.close('w1', 'a/b', 'saved');
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      '/api/windows/w%2F1/files?folder=0&path=%C3%9Cbung+%231%2F50%25',
      '/api/windows/w1/find?query=a%26b',
      '/api/windows/w1/tabs/a%2Fb/close',
    ]);
  });

  it('makes a blob of a picture, and opens links', async () => {
    localStorage.clear();
    answer(200, { key: KEY });
    await client.signIn({ code: 'abc' });
    answer(200, { type: 'image/png', data: btoa('\x89PNG') });
    const picture = await client.picture('w1', 'a/b', 'Bild Ü&1.png');
    expect(picture.type).toBe('image/png');
    expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const [url, init] = request.mock.lastCall ?? [];
    expect(url).toBe('/api/windows/w1/tabs/a%2Fb/image?src=Bild+%C3%9C%261.png');
    expect(init?.headers).toEqual({ 'X-Remote-Key': KEY });
    answer(200, { tabId: 't2' });
    expect(await client.openLink('w1', 't1', 'b.md')).toEqual({ tabId: 't2' });
    const [target, sent] = request.mock.lastCall ?? [];
    expect([target, sent?.body]).toEqual(['/api/windows/w1/tabs/t1/open', '{"src":"b.md"}']);
  });

  it('asks for a screen and closes a terminal by its id', async () => {
    answer(200, { version: 'v-1' });
    expect(await client.screen('w/1', 't/1')).toEqual({ version: 'v-1' });
    answer(200, {});
    await client.screen('w1', 't1', 'v-1');
    answer(204);
    await client.closeTerminal('w1', 't1');
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      '/api/windows/w%2F1/terminals/t%2F1/screen',
      '/api/windows/w1/terminals/t1/screen?since=v-1',
      '/api/windows/w1/terminals/t1/close',
    ]);
    const [, closing] = request.mock.lastCall ?? [];
    expect([closing?.method, closing?.body]).toEqual(['POST', '{}']);
  });

  it('sends a text and a key one time, also without an answer', async () => {
    answer(204);
    await client.sendText('w/1', 't/1', 'Grüße\n"zwei"');
    answer(204);
    await client.sendKey('w1', 't1', 'interrupt');
    expect(request.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      ['/api/windows/w%2F1/terminals/t%2F1/text', 'POST', '{"text":"Grüße\\n\\"zwei\\""}'],
      ['/api/windows/w1/terminals/t1/key', 'POST', '{"key":"interrupt"}'],
    ]);
    request.mockClear();
    request.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(client.sendText('w1', 't1', 'a')).rejects.toMatchObject({ error: 'offline' });
    expect(request).toHaveBeenCalledTimes(1);
    request.mockReset();
    answer(403, { error: 'input-off' });
    await expect(client.sendKey('w1', 't1', 'up')).rejects.toMatchObject({ error: 'input-off' });
  });

  it('sends pictures with a text, and gives them more time', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    answer(204);
    await client.sendText('w1', 't1', '', ['/9j/', 'iVBO']);
    expect(request.mock.lastCall?.[1]?.body).toBe('{"text":"","images":["/9j/","iVBO"]}');
    expect(timeout).toHaveBeenLastCalledWith(120_000);
    answer(204);
    await client.sendText('w1', 't1', 'a', []);
    expect(request.mock.lastCall?.[1]?.body).toBe('{"text":"a"}');
    expect(timeout).toHaveBeenLastCalledWith(30_000);
    answer(422, { error: 'no-image' });
    await expect(client.sendText('w1', 't1', 'a', ['x'])).rejects.toMatchObject({
      error: 'no-image',
    });
    answer(429, { error: 'wait' });
    await expect(client.sendText('w1', 't1', 'a', ['x'])).rejects.toMatchObject({ error: 'wait' });
    answer(413, { error: 'too-large' });
    await expect(client.sendText('w1', 't1', 'a', ['x'])).rejects.toMatchObject({
      error: 'too-large',
    });
  });

  it('ends a request for a screen that nobody waits for', async () => {
    request.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    const end = new AbortController();
    const asked = client.screen('w1', 't1', undefined, end.signal);
    end.abort();
    await expect(asked).rejects.toMatchObject({ error: 'offline' });
  });

  it('turns failures into errors', async () => {
    answer(401, { error: 'signed-out' });
    await expect(client.state()).rejects.toBeInstanceOf(SignedOutError);
    answer(409, { error: 'changed' });
    await expect(client.close('w1', 't1', 'saved')).rejects.toEqual(
      new RemoteRequestError('changed'),
    );
    answer(502, { error: 'no-answer' });
    await expect(client.text('w1', 't1')).rejects.toMatchObject({ error: 'no-answer' });
    // Not from our server, for example from the tunnel.
    request.mockResolvedValueOnce(new Response('<html>', { status: 502 }));
    await expect(client.state()).rejects.toMatchObject({ error: 'no-answer' });
    answer(403, { error: 'forbidden' });
    await expect(client.signIn({ code: 'abc' })).rejects.toMatchObject({ error: 'forbidden' });
    request.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(client.state()).rejects.toMatchObject({ error: 'offline' });
  });
});

describe('the key', () => {
  const sentKeys = (): unknown[] =>
    request.mock.calls.map(([, init]) => new Headers(init?.headers).get('X-Remote-Key'));
  async function signIn(key = KEY, own = client): Promise<void> {
    answer(200, { key });
    await own.signIn({ code: 'abc' });
    request.mockClear();
  }

  it('goes with each request, but never into an address', async () => {
    await signIn();
    for (const run of [
      () => client.state(),
      () => client.text('w', 't'),
      () => client.close('w', 't', 'saved'),
      () => client.folder('w', 0, ''),
      () => client.find('w', 'a'),
      () => client.open('w', 0, 'a'),
      () => client.signOut(),
    ]) {
      answer(200, {});
      await run();
    }
    expect(sentKeys()).toEqual(Array.from({ length: 7 }, () => KEY));
    expect(
      JSON.stringify(request.mock.calls.map(([url, init]) => [url, init?.body])),
    ).not.toContain(KEY);
  });

  it('is there after a reload and in a second tab, until the sign-out', async () => {
    await signIn();
    const second = createClient();
    answer(200, {});
    await second.state();
    expect(sentKeys()).toEqual([KEY]);
    answer(204);
    await client.signOut();
    request.mockClear();
    for (const own of [client, second, createClient()]) {
      answer(401, {});
      await expect(own.state()).rejects.toBeInstanceOf(SignedOutError);
    }
    expect(sentKeys()).toEqual([null, null, null]);
    expect(localStorage.length).toBe(0);
  });

  it('is removed after a 401, but not when it is a newer one', async () => {
    await signIn();
    const late = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(late.promise);
    const old = client.state();
    const next = 'n'.repeat(43);
    await signIn(next, createClient()); // In another tab.
    late.resolve(new Response('{}', { status: 401 }));
    await expect(old).rejects.toBeInstanceOf(SignedOutError);
    expect(Object.values(localStorage)).toEqual([next]);

    answer(401, {});
    await expect(client.state()).rejects.toBeInstanceOf(SignedOutError);
    expect(localStorage.length).toBe(0);
  });

  it('stays in memory when the browser blocks the storage', async () => {
    const blocked = (): never => {
      throw new DOMException('Blocked', 'SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    client = createClient();
    await signIn();
    answer(200, {});
    await client.state();
    answer(401, {});
    await expect(client.state()).rejects.toBeInstanceOf(SignedOutError);
    answer(401, {});
    await expect(client.state()).rejects.toBeInstanceOf(SignedOutError);
    expect(sentKeys()).toEqual([KEY, KEY, null]);
  });
});

describe('events', () => {
  class FakeSource {
    static last: FakeSource;
    onopen?: () => void;
    onmessage?: (message: { data: string }) => void;
    onerror?: () => void;
    close = vi.fn();
    constructor(readonly url: string) {
      FakeSource.last = this;
    }
  }

  it('gives the events, asks for a new list after the start, and ends at the first error', () => {
    vi.stubGlobal('EventSource', FakeSource);
    const events: RemoteEvent[] = [];
    const onLost = vi.fn();
    client.events((event) => events.push(event), onLost);
    const source = FakeSource.last;
    expect(source.url).toBe('/api/events');
    source.onopen?.();
    source.onmessage?.({ data: '{"kind":"text","windowId":"w1","tabId":"t1"}' });
    expect(events).toEqual([{ kind: 'tabs' }, { kind: 'text', windowId: 'w1', tabId: 't1' }]);
    source.onerror?.();
    expect(onLost).toHaveBeenCalledOnce();
    expect(source.close).toHaveBeenCalledOnce();
  });
});
