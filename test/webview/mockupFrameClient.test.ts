// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MOCKUP_SOURCE, type ToFrame } from '../../src/webview/mockups/frame';
import { EXPORT_TIMEOUT_MS, ExportError, FrameClient } from '../../src/webview/mockups/frameClient';

const sent: ToFrame[] = [];
const frameWindow = {
  postMessage: (message: ToFrame) => {
    sent.push(message);
  },
};
let client: FrameClient;
let getLibrary: ReturnType<typeof vi.fn<() => Promise<string>>>;

function receive(data: Record<string, unknown>, source: unknown = frameWindow): void {
  const event = new MessageEvent('message', { data: { source: MOCKUP_SOURCE, ...data } });
  Object.defineProperty(event, 'source', { value: source });
  window.dispatchEvent(event);
}

function lastRequest(): string {
  const message = sent.at(-1);
  if (message?.type !== 'export') {
    throw new Error('no export was sent');
  }
  return message.requestId;
}

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  const frame = document.createElement('iframe');
  Object.defineProperty(frame, 'contentWindow', { value: frameWindow });
  getLibrary = vi.fn(() => Promise.resolve('code'));
  client = new FrameClient(frame, getLibrary);
});

afterEach(() => {
  client.dispose();
  vi.useRealTimers();
});

const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe('FrameClient', () => {
  it('waits for the frame and sends the library once per load', async () => {
    const first = client.export('svg');
    await flush();
    expect(sent).toEqual([]);
    receive({ type: 'ready' });
    await flush();
    expect(sent.map((m) => m.type)).toEqual(['library', 'export']);
    receive({ type: 'result', requestId: lastRequest(), ok: true, data: 'one' });
    expect(await first).toBe('one');

    const second = client.export('pngFull');
    await flush();
    expect(sent.map((m) => m.type)).toEqual(['library', 'export', 'export']);
    receive({ type: 'result', requestId: lastRequest(), ok: false, error: 'bad' });
    await expect(second).rejects.toEqual(new ExportError('failed'));

    receive({ type: 'ready' });
    const third = client.export('svg');
    await flush();
    expect(sent.at(-2)?.type).toBe('library');
    receive({ type: 'result', requestId: lastRequest(), ok: true, data: 'x' });
    await third;
  });

  it('ignores fake results', async () => {
    receive({ type: 'ready' });
    const done = vi.fn();
    const result = client.export('svg').then(done);
    await flush();
    const requestId = lastRequest();
    receive({ type: 'result', requestId, ok: true, data: 'fake' }, window);
    receive({ type: 'result', requestId: 'other', ok: true, data: 'fake' });
    await flush();
    expect(done).not.toHaveBeenCalled();
    receive({ type: 'result', requestId, ok: true, data: 'real' });
    receive({ type: 'result', requestId, ok: true, data: 'late' });
    await result;
    expect(done).toHaveBeenCalledExactlyOnceWith('real');
  });

  it('stops after 30 seconds and works again', async () => {
    receive({ type: 'ready' });
    const slow = expect(client.export('svg')).rejects.toEqual(new ExportError('timeout'));
    await vi.advanceTimersByTimeAsync(EXPORT_TIMEOUT_MS);
    await slow;
    const next = client.export('svg');
    await flush();
    receive({ type: 'result', requestId: lastRequest(), ok: true, data: 'ok' });
    expect(await next).toBe('ok');
  });

  it('refuses results over 50 MB', async () => {
    receive({ type: 'ready' });
    const result = expect(client.export('svg')).rejects.toEqual(new ExportError('tooBig'));
    await flush();
    const data = 'x'.repeat(50 * 1024 * 1024 + 1);
    receive({ type: 'result', requestId: lastRequest(), ok: true, data });
    await result;
  });

  it('ends open exports when the frame goes away', async () => {
    const open = expect(client.export('svg')).rejects.toThrow();
    client.dispose();
    await open;
  });
});
