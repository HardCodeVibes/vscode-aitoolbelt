// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MOCKUP_SOURCE, isFromFrame } from '../../src/webview/mockups/frame';
import { installRuntime } from '../../src/webview/mockups/runtime';

// In happy-dom, window.parent is the window itself, so all messages go through this spy.
const posted: unknown[] = [];

function link(href: string, inner = 'x'): HTMLElement {
  document.body.innerHTML = `<a href="${href}"><b>${inner}</b></a>`;
  return document.querySelector('b') as HTMLElement;
}

function click(target: HTMLElement): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function fromParent(data: unknown, source: unknown = window.parent): void {
  const event = new MessageEvent('message', { data });
  Object.defineProperty(event, 'source', { value: source });
  window.dispatchEvent(event);
}

let uninstall: () => void;

beforeEach(() => {
  posted.length = 0;
  vi.spyOn(window.parent, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message);
  });
  Object.assign(window, { RTCPeerConnection: vi.fn(), webkitRTCPeerConnection: vi.fn() });
  uninstall = installRuntime(window);
});

afterEach(() => {
  uninstall();
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>)['__aitoolbeltExport'];
  location.hash = '';
});

describe('installRuntime', () => {
  it('removes WebRTC and reports ready', () => {
    expect('RTCPeerConnection' in window).toBe(false);
    expect('webkitRTCPeerConnection' in window).toBe(false);
    window.dispatchEvent(new Event('load'));
    expect(posted).toEqual([{ source: MOCKUP_SOURCE, type: 'ready' }]);
  });

  it('removes nested frames, because they have WebRTC again', async () => {
    document.body.innerHTML = '<p>x</p><iframe srcdoc="a"></iframe><object></object><embed>';
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<b></b><iframe srcdoc="b"></iframe>';
    await vi.waitFor(() => {
      expect(document.querySelectorAll('iframe, object, embed')).toHaveLength(0);
      expect(root.innerHTML).toBe('<b></b>');
    });
    expect(document.querySelector('p')).not.toBeNull();
  });

  it('follows # links inside the mockup', () => {
    expect(click(link('#b')).defaultPrevented).toBe(true);
    expect(location.hash).toBe('#b');
    expect(posted).toEqual([]);
  });

  it.each(['https://example.com', 'b.html', '/x'])('blocks the link %s', (href) => {
    expect(click(link(href)).defaultPrevented).toBe(true);
    expect(posted).toEqual([{ source: MOCKUP_SOURCE, type: 'linkBlocked' }]);
  });

  it('leaves clicks alone that the mockup handles, and javascript: links', () => {
    const target = link('https://example.com');
    target.addEventListener('click', (event) => {
      event.preventDefault();
    });
    click(target);
    const script = link('javascript:void 0');
    expect(click(script).defaultPrevented).toBe(false);
    expect(posted).toEqual([]);
  });

  it('runs an export only for the panel and only with the library', async () => {
    const request = { source: MOCKUP_SOURCE, type: 'export', requestId: 'r1', format: 'svg' };
    fromParent(request, null);
    await Promise.resolve();
    expect(posted).toEqual([]);
    fromParent(request);
    await vi.waitFor(() => {
      expect(posted[0]).toMatchObject({ type: 'result', requestId: 'r1', ok: false });
    });
    const run = vi.fn(() => Promise.resolve('<svg/>'));
    Object.assign(globalThis, { __aitoolbeltExport: run });
    fromParent({ ...request, requestId: 'r2' });
    await vi.waitFor(() => {
      expect(posted[1]).toEqual({
        source: MOCKUP_SOURCE,
        type: 'result',
        requestId: 'r2',
        ok: true,
        data: '<svg/>',
      });
    });
    expect(run).toHaveBeenCalledWith(window, 'svg');
  });

  it('adds the library as a script and removes the element', () => {
    const append = vi.spyOn(document.head, 'append').mockImplementation(() => undefined);
    fromParent({ source: MOCKUP_SOURCE, type: 'library', code: 'a()' });
    expect((append.mock.calls[0]?.[0] as HTMLScriptElement).textContent).toBe('a()');
    expect(document.querySelectorAll('script')).toHaveLength(0);
  });
});

describe('isFromFrame', () => {
  it('checks the shape', () => {
    const ok = { source: MOCKUP_SOURCE, type: 'result', requestId: 'a', ok: true, data: 'x' };
    expect(isFromFrame(ok)).toBe(true);
    expect(isFromFrame({ source: MOCKUP_SOURCE, type: 'ready' })).toBe(true);
    for (const bad of [
      null,
      { type: 'ready' },
      { source: MOCKUP_SOURCE, type: 'x' },
      { ...ok, data: 1 },
      { ...ok, ok: false },
      { ...ok, requestId: 1 },
    ]) {
      expect(isFromFrame(bad)).toBe(false);
    }
  });
});
