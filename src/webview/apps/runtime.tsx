// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The shared runtime of AI apps. It loads before the app bundle and provides React and the
// virtual module '@vscode-aitoolbelt/react'. The ids must match SHARED_MODULES of the bundler.
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as JsxDevRuntime from 'react/jsx-dev-runtime';
import * as JsxRuntime from 'react/jsx-runtime';
import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';

import { t } from '../strings';
import {
  clearAppHandlers,
  onRuntimeControl,
  onRuntimeError,
  postReady,
  postRuntime,
  useVSCode,
} from './useVSCode';

export { useVSCode };

export interface AppInfo {
  name: string;
  displayName: string;
  version?: string;
}

function readAppInfo(): AppInfo {
  const fallback: AppInfo = { name: 'app', displayName: 'app' };
  try {
    const text = document.getElementById('aitoolbelt-app')?.textContent;
    if (!text) {
      return fallback;
    }
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null) {
      return fallback;
    }
    const record = data as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name : fallback.name;
    const info: AppInfo = {
      name,
      displayName: typeof record.displayName === 'string' ? record.displayName : name,
    };
    if (typeof record.version === 'string') {
      info.version = record.version;
    }
    return info;
  } catch {
    return fallback;
  }
}

/** Name, display name and version of the app. */
export const APP: AppInfo = readAppInfo();

/** The ids of the modules that the app bundles load from here. */
export const MODULE_IDS = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  '@vscode-aitoolbelt/react',
] as const;

export function pickViewComponent(
  mod: Record<string, unknown>,
): { ok: true; component: unknown } | { ok: false; error: string } {
  if (mod.default !== undefined && mod.default !== null) {
    return { ok: true, component: mod.default };
  }
  const functions = Object.entries(mod).filter(([, value]) => typeof value === 'function');
  const [only] = functions;
  if (functions.length === 1 && only) {
    return { ok: true, component: only[1] };
  }
  if (functions.length === 0) {
    return {
      ok: false,
      error: t(
        'view.tsx must export a React component: use "export default function App() {...}".',
      ),
    };
  }
  const names = functions.map(([key]) => key).join(', ');
  return {
    ok: false,
    error: t(
      'view.tsx exports several functions ({0}) and no default. Use "export default" for the main component.',
      names,
    ),
  };
}

function ErrorMessage({ text }: { text: string }): ReactNode {
  return (
    <div className="aitoolbelt-error" role="alert">
      {text}
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // eslint-disable-next-line no-console -- the WebView dev tools are the only place for this
    console.error('The app failed to render.', error, info.componentStack);
  }

  override render(): ReactNode {
    return this.state.error ? (
      <ErrorMessage text={this.state.error.message} />
    ) : (
      this.props.children
    );
  }
}

function Notice({
  text,
  button,
  onClick,
}: {
  text: string;
  button: string;
  onClick: () => void;
}): ReactNode {
  return (
    <div className="aitoolbelt-notice" role="status">
      <span>{text}</span>
      <button type="button" onClick={onClick}>
        {button}
      </button>
    </div>
  );
}

function Shell({ children }: { children: ReactNode }): ReactNode {
  const [banner, setBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<'changed' | 'paused' | null>(null);
  useEffect(() => onRuntimeError(setBanner), []);
  useEffect(
    () =>
      onRuntimeControl((message) => {
        if (message.type === 'changed' || message.type === 'paused') {
          setNotice(message.type);
        }
      }),
    [],
  );
  return (
    <>
      {notice === 'changed' && (
        <Notice
          text={t('The app was changed on disk.')}
          button={t('Review and Reload')}
          onClick={() => {
            postRuntime({ type: 'reviewAndReload' });
          }}
        />
      )}
      {notice === 'paused' && (
        <Notice
          text={t('Hot reload is paused: the app changed too often.')}
          button={t('Resume')}
          onClick={() => {
            setNotice(null);
            postRuntime({ type: 'resumeReload' });
          }}
        />
      )}
      {banner !== null && <ErrorMessage text={banner} />}
      {children}
    </>
  );
}

// The names of the runtime files in dist/webview (see esbuild.mjs). They stay on a reload.
const RUNTIME_FILE = 'app-runtime.js';
const BASE_CSS_FILE = 'app-base.css';
const CODICON_CSS_ID = 'vscode-codicon-stylesheet';

// Read while this script runs: later, document.currentScript is another script or null.
const ownScript =
  document.currentScript instanceof HTMLScriptElement ? document.currentScript : null;

let currentRoot: Root | undefined;

function nonceOf(element: HTMLScriptElement | null): string {
  if (!element) {
    return '';
  }
  // Some DOMs have no nonce property: then the attribute is the only source.
  const value: unknown = element.nonce;
  return typeof value === 'string' && value !== '' ? value : (element.getAttribute('nonce') ?? '');
}

/** The nonce of the page. The new bundle needs it, because the CSP allows only this nonce. */
function scriptNonce(): string {
  // The browser hides the nonce attribute after the load; the property keeps it.
  const own = nonceOf(ownScript);
  if (own !== '') {
    return own;
  }
  return nonceOf(document.querySelector<HTMLScriptElement>('script[nonce]'));
}

function endsWithFile(url: string | null, name: string): boolean {
  return url !== null && (url === name || url.endsWith(`/${name}`));
}

/** Hot reload: unmount the app, drop the old bundle and load the new one with the nonce. */
function reloadBundle(js: string, css: string | undefined): void {
  currentRoot?.unmount();
  currentRoot = undefined;
  // Handlers that the old bundle registered outside of a component (at module level) would
  // stay forever and get every message twice after the reload.
  clearAppHandlers();
  for (const script of document.querySelectorAll<HTMLScriptElement>('script[src]')) {
    if (script !== ownScript && !endsWithFile(script.getAttribute('src'), RUNTIME_FILE)) {
      script.remove();
    }
  }
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
    if (link.id !== CODICON_CSS_ID && !endsWithFile(link.getAttribute('href'), BASE_CSS_FILE)) {
      link.remove();
    }
  }
  const nonce = scriptNonce();
  if (css !== undefined) {
    const link = document.createElement('link');
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('nonce', nonce);
    link.setAttribute('href', css);
    document.head.appendChild(link);
  }
  // The new bundle calls mount() again when it runs. getState() keeps its value.
  const script = document.createElement('script');
  script.setAttribute('nonce', nonce);
  script.setAttribute('src', js);
  document.body.appendChild(script);
}

/** Called by the entry of the app bundle with the module namespace of view.tsx. */
export function mount(mod: Record<string, unknown>): void {
  const container = document.getElementById('root');
  if (!container) {
    return;
  }
  currentRoot?.unmount();
  const picked = pickViewComponent(mod);
  const root = createRoot(container);
  currentRoot = root;
  flushSync(() => {
    root.render(
      <Shell>
        {picked.ok ? (
          <ErrorBoundary>
            <ViewOf component={picked.component as React.ComponentType} />
          </ErrorBoundary>
        ) : (
          <ErrorMessage text={picked.error} />
        )}
      </Shell>,
    );
  });
  postReady();
}

function ViewOf({ component }: { component: React.ComponentType }): ReactNode {
  const View = component;
  return <View />;
}

onRuntimeControl((message) => {
  if (message.type === 'reload') {
    reloadBundle(message.js, message.css);
  }
});

const modules: Record<(typeof MODULE_IDS)[number], unknown> = {
  react: React,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
  'react/jsx-runtime': JsxRuntime,
  'react/jsx-dev-runtime': JsxDevRuntime,
  '@vscode-aitoolbelt/react': { useVSCode, APP },
};

(globalThis as unknown as { __aitoolbelt: unknown }).__aitoolbelt = { modules, mount };
