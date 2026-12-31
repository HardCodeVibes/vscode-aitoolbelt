// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The server and the history of the browser, for the tests of the page for phones. */

import { act } from '@testing-library/react';
import { vi } from 'vitest';

import type { PageState, RemoteEvent } from '../../src/remote/protocol';
import type {
  ScreenPart,
  TabText,
  TabView,
  TerminalScreenView,
  TerminalView,
  WindowView,
} from '../../src/remote/types';
import {
  RemoteRequestError,
  SignedOutError,
  type RemoteClient,
} from '../../src/webview/phone/client';

export const tab = (label: string, more: Partial<TabView> = {}): TabView => ({
  id: `id-${label}`,
  label,
  icon: 'code',
  hasText: true,
  isUnsaved: false,
  isActive: false,
  close: 'saved',
  ...more,
});

export const shop = (...groups: TabView[][]): WindowView => ({
  id: 'w1',
  name: 'shop',
  isFocused: true,
  focusedAt: 1,
  folders: [{ name: 'shop', path: '/projects/shop' }],
  groups,
  terminals: [],
});

export const terminal = (name: string, more: Partial<TerminalView> = {}): TerminalView => ({
  id: `id-${name}`,
  name,
  isRunning: true,
  show: 'screen',
  canType: true,
  canAttach: false,
  ...more,
});

/** A whole screen. A text is a line without colors. */
export const screenOf = (
  version: string,
  lines: (string | ScreenPart[])[],
  more: Partial<TerminalScreenView> = {},
): TerminalScreenView => ({
  version,
  cols: 80,
  first: 0,
  end: lines.length,
  lines: lines.map((line, index) => ({
    index,
    parts: typeof line === 'string' ? [{ text: line }] : line,
  })),
  isWhole: true,
  isCut: false,
  canBeWrong: false,
  ...more,
});

export const textOf = (fileName: string, text: string, more: Partial<TabText> = {}): TabText => ({
  label: fileName,
  language: '',
  fileName,
  text,
  isCut: false,
  ...more,
});

/** Plays the server. Without a state, the phone is signed out. */
export class FakeClient implements RemoteClient {
  page: (Omit<PageState, 'isInputAllowed'> & Partial<PageState>) | undefined = {
    windows: [shop([tab('checkout.ts')])],
    cards: [],
  };
  isOffline = false;
  stateCalls = 0;
  streams = 0;
  emit: (event: RemoteEvent) => void = () => undefined;
  lose: () => void = () => undefined;

  signIn = vi.fn<RemoteClient['signIn']>(() => Promise.resolve('ok'));
  signOut = vi.fn<RemoteClient['signOut']>(() => {
    this.page = undefined;
    return Promise.resolve();
  });
  close = vi.fn<RemoteClient['close']>(() => Promise.resolve());
  text = vi.fn<RemoteClient['text']>((_windowId, tabId) =>
    Promise.resolve(textOf(tabId.replace(/^id-/, ''), 'one\ntwo')),
  );
  folder = vi.fn<RemoteClient['folder']>();
  find = vi.fn<RemoteClient['find']>();
  open = vi.fn<RemoteClient['open']>();
  picture = vi.fn<RemoteClient['picture']>(() =>
    Promise.reject(new RemoteRequestError('not-found')),
  );
  openLink = vi.fn<RemoteClient['openLink']>();
  screen = vi.fn<RemoteClient['screen']>(() => Promise.resolve(screenOf('v-1', ['hello'])));
  closeTerminal = vi.fn<RemoteClient['closeTerminal']>(() => Promise.resolve());
  sendText = vi.fn<RemoteClient['sendText']>(() => Promise.resolve());
  sendKey = vi.fn<RemoteClient['sendKey']>(() => Promise.resolve());

  state(): Promise<PageState> {
    this.stateCalls++;
    if (this.isOffline) {
      return Promise.reject(new RemoteRequestError('offline'));
    }
    return this.page
      ? Promise.resolve({ isInputAllowed: false, ...this.page })
      : Promise.reject(new SignedOutError());
  }
  events(on: (event: RemoteEvent) => void, onLost: () => void): { close(): void } {
    this.streams++;
    this.emit = on;
    this.lose = onLost;
    return { close: () => undefined };
  }
}

const realHistory = window.history;

/** happy-dom loads the page again on "back", so the entries are kept here. */
export class FakeHistory {
  entries: unknown[] = [null];
  get state(): unknown {
    return this.entries.at(-1);
  }
  pushState(state: unknown): void {
    this.entries.push(state);
  }
  replaceState(state: unknown, _unused: string, url?: string): void {
    this.entries[this.entries.length - 1] = state;
    if (url !== undefined) {
      realHistory.replaceState(null, '', url);
    }
  }
  /** Like a browser, it goes back a moment later. */
  go(steps: number): void {
    setTimeout(() => {
      act(() => {
        this.entries.splice(this.entries.length + steps);
        window.dispatchEvent(new PopStateEvent('popstate', { state: this.state }));
      });
    });
  }
  /** The user opens this address in the same tab. */
  openHash(hash: string): void {
    act(() => {
      realHistory.replaceState(null, '', `/${hash}`);
      this.entries.push(null);
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
  }
}
