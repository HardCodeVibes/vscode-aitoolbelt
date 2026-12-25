// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SHARED_MODULES } from '../../src/apps/bundler/plugin';
import { APP_RUNTIME_STRINGS } from '../../src/apps/protocol';
import { MODULE_IDS, mount, pickViewComponent } from '../../src/webview/apps/runtime';
import { useVSCode } from '../../src/webview/apps/useVSCode';

const posted: unknown[] = [];
// getVsCodeApi() keeps the first API object: its state lives here for all tests.
let vscodeState: unknown;

function send(data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

beforeEach(() => {
  posted.length = 0;
  vscodeState = undefined;
  (globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({
    postMessage: (m: unknown) => posted.push(m),
    getState: () => vscodeState,
    setState: (s: unknown) => {
      vscodeState = s;
    },
  });
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  cleanup();
});

describe('pickViewComponent', () => {
  const A = () => null;
  const B = () => null;

  it('prefers default', () => {
    expect(pickViewComponent({ default: A, B })).toEqual({ ok: true, component: A });
  });

  it('uses the only exported function', () => {
    expect(pickViewComponent({ A, value: 1 })).toEqual({ ok: true, component: A });
  });

  it('errors with two exported functions and no default', () => {
    const result = pickViewComponent({ A, B });
    expect(result.ok).toBe(false);
  });

  it('errors without any function', () => {
    expect(pickViewComponent({ value: 1 }).ok).toBe(false);
  });

  it('uses the translatable texts of APP_RUNTIME_STRINGS', () => {
    const none = pickViewComponent({ value: 1 });
    const several = pickViewComponent({ A, B });
    const noneText =
      'view.tsx must export a React component: use "export default function App() {...}".';
    const severalText =
      'view.tsx exports several functions ({0}) and no default. Use "export default" for the main component.';
    expect(APP_RUNTIME_STRINGS).toContain(noneText);
    expect(APP_RUNTIME_STRINGS).toContain(severalText);
    expect(none).toEqual({ ok: false, error: noneText });
    expect(several).toEqual({ ok: false, error: severalText.replace('{0}', 'A, B') });
  });
});

describe('runtime modules', () => {
  it('provides exactly the shared module ids of the bundler', () => {
    expect([...MODULE_IDS].sort()).toEqual([...SHARED_MODULES].sort());
    const modules = (globalThis as unknown as { __aitoolbelt: { modules: object } }).__aitoolbelt
      .modules;
    expect(Object.keys(modules).sort()).toEqual([...SHARED_MODULES].sort());
  });
});

describe('useVSCode', () => {
  it('posts app messages', () => {
    useVSCode().postMessage({ a: 1 });
    expect(posted).toContainEqual({ type: 'app', data: { a: 1 } });
  });

  it('registered handlers get app messages and stop after unregister', () => {
    const fn = vi.fn();
    const api = useVSCode();
    api.registerOnMessageReceive(fn);
    api.registerOnMessageReceive(fn);
    send({ type: 'app', data: 'one' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('one');
    api.unregisterOnMessageReceive(fn);
    send({ type: 'app', data: 'two' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not give error messages to handlers', () => {
    const fn = vi.fn();
    const api = useVSCode();
    api.registerOnMessageReceive(fn);
    send({ type: 'error', text: 'boom' });
    expect(fn).not.toHaveBeenCalled();
    api.unregisterOnMessageReceive(fn);
  });

  it('keeps calling other handlers when one throws', () => {
    const bad = vi.fn(() => {
      throw new Error('bad');
    });
    const good = vi.fn();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const api = useVSCode();
    api.registerOnMessageReceive(bad);
    api.registerOnMessageReceive(good);
    send({ type: 'app', data: 1 });
    expect(good).toHaveBeenCalledWith(1);
    api.unregisterOnMessageReceive(bad);
    api.unregisterOnMessageReceive(good);
    spy.mockRestore();
  });
});

describe('mount', () => {
  it('renders the component and sends ready', () => {
    act(() => {
      mount({ default: () => <p>Hello app</p> });
    });
    expect(screen.getByText('Hello app')).toBeTruthy();
    expect(posted).toContainEqual({ type: 'ready' });
  });

  it('shows an error banner for error messages', () => {
    act(() => {
      mount({ default: () => <p>Hello app</p> });
    });
    send({ type: 'error', text: 'Something failed' });
    expect(screen.getByRole('alert').textContent).toContain('Something failed');
    expect(screen.getByText('Hello app')).toBeTruthy();
  });

  it('error boundary shows the error', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    act(() => {
      mount({
        default: () => {
          throw new Error('Render broke');
        },
      });
    });
    expect(screen.getByRole('alert').textContent).toContain('Render broke');
    spy.mockRestore();
  });

  it('shows the pick error when no component is found', () => {
    act(() => {
      mount({ a: 1 });
    });
    expect(screen.getByRole('alert').textContent).toContain('view.tsx');
  });
});

describe('hot reload', () => {
  let appended: Node[];

  beforeEach(() => {
    appended = [];
    // happy-dom must not try to load the test files.
    const settings = (
      window as unknown as {
        happyDOM?: {
          settings: {
            disableCSSFileLoading: boolean;
            disableJavaScriptFileLoading: boolean;
            handleDisabledFileLoadingAsSuccess: boolean;
          };
        };
      }
    ).happyDOM?.settings;
    if (settings) {
      settings.disableCSSFileLoading = true;
      settings.disableJavaScriptFileLoading = true;
      settings.handleDisabledFileLoadingAsSuccess = true;
    }
    // The new bundle is not really loaded in the tests: the elements are only recorded.
    const record = <T extends Node>(node: T): T => {
      appended.push(node);
      return node;
    };
    vi.spyOn(document.head, 'appendChild').mockImplementation(record);
    vi.spyOn(document.body, 'appendChild').mockImplementation(record);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reload message swaps the bundle and keeps state', () => {
    document.head.innerHTML =
      '<link rel="stylesheet" id="vscode-codicon-stylesheet" href="https://res/codicon.css">' +
      '<link rel="stylesheet" href="https://res/dist/webview/app-base.css">' +
      '<link rel="stylesheet" href="https://res/bundles/old.css" class="old-app-css">';
    document.body.innerHTML =
      '<div id="root"></div>' +
      '<script nonce="n1" src="https://res/dist/webview/app-runtime.js" class="runtime"></script>' +
      '<script nonce="n1" src="https://res/bundles/old.js" class="old-app-js"></script>';

    act(() => {
      mount({ default: () => <p>Version 1</p> });
    });
    useVSCode().setState({ count: 3 });
    expect(screen.getByText('Version 1')).toBeTruthy();

    send({ type: 'reload', js: 'https://res/bundles/new.js', css: 'https://res/bundles/new.css' });

    expect(screen.queryByText('Version 1')).toBeNull();
    expect(document.querySelector('.old-app-js')).toBeNull();
    expect(document.querySelector('.old-app-css')).toBeNull();
    expect(document.querySelector('.runtime')).not.toBeNull();
    expect(document.getElementById('vscode-codicon-stylesheet')).not.toBeNull();
    expect(document.querySelectorAll('link[rel="stylesheet"]').length).toBe(2);

    const script = appended.find((node) => node instanceof HTMLScriptElement);
    const link = appended.find((node) => node instanceof HTMLLinkElement);
    expect(script?.getAttribute('src')).toBe('https://res/bundles/new.js');
    expect(script?.getAttribute('nonce')).toBe('n1');
    expect(link?.getAttribute('href')).toBe('https://res/bundles/new.css');
    expect(link?.getAttribute('rel')).toBe('stylesheet');

    // The new bundle calls mount again.
    act(() => {
      mount({ default: () => <p>Version 2</p> });
    });
    expect(screen.getByText('Version 2')).toBeTruthy();
    expect(useVSCode().getState()).toEqual({ count: 3 });
    expect(posted.filter((m) => (m as { type: string }).type === 'ready').length).toBe(2);
  });

  it('reload removes the message handlers of the old bundle', () => {
    document.body.innerHTML = '<div id="root"></div><script nonce="n3" class="runtime"></script>';
    act(() => {
      mount({ default: () => <p>Old</p> });
    });
    // The old bundle registered this handler at module level, outside of any component.
    const old = vi.fn();
    useVSCode().registerOnMessageReceive(old);
    send({ type: 'reload', js: 'https://res/bundles/next.js' });
    const fresh = vi.fn();
    useVSCode().registerOnMessageReceive(fresh);
    send({ type: 'app', data: 'after reload' });
    expect(old).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledWith('after reload');
    useVSCode().unregisterOnMessageReceive(fresh);
  });

  it('reload without css adds only the script', () => {
    document.body.innerHTML = '<div id="root"></div><script nonce="n2" class="runtime"></script>';
    act(() => {
      mount({ default: () => <p>Old</p> });
    });
    send({ type: 'reload', js: 'https://res/bundles/next.js' });
    expect(appended.length).toBe(1);
    expect(appended[0]).toBeInstanceOf(HTMLScriptElement);
    expect((appended[0] as HTMLScriptElement).getAttribute('nonce')).toBe('n2');
  });

  it('changed message shows Review and Reload', () => {
    act(() => {
      mount({ default: () => <p>Hello app</p> });
    });
    send({ type: 'changed' });
    expect(screen.getByText('The app was changed on disk.')).toBeTruthy();
    expect(screen.getByText('Hello app')).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Review and Reload' }));
    });
    expect(posted).toContainEqual({ type: 'reviewAndReload' });
  });

  it('paused message shows Resume', () => {
    act(() => {
      mount({ default: () => <p>Hello app</p> });
    });
    send({ type: 'paused' });
    expect(screen.getByText(/Hot reload is paused/)).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    });
    expect(posted).toContainEqual({ type: 'resumeReload' });
    expect(screen.queryByText(/Hot reload is paused/)).toBeNull();
  });

  it('control messages do not reach the handlers of the app', () => {
    const fn = vi.fn();
    const api = useVSCode();
    api.registerOnMessageReceive(fn);
    send({ type: 'changed' });
    send({ type: 'paused' });
    expect(fn).not.toHaveBeenCalled();
    api.unregisterOnMessageReceive(fn);
  });
});
