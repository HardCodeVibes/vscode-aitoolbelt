// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { AppEditor } from '../src/apps/editorHost';
import { dispatchAppMessage } from '../src/apps/dispatch';
import { ancestorFolders, dependencyFiles, depsKey, lockFileNames } from '../src/apps/dependencies';
import { buildAppHtml, formatBundleErrors } from '../src/apps/panelHtml';
import type { ToAppMessage } from '../src/apps/protocol';

function fakeEditor(throwFirst: boolean): { editor: AppEditor; seen: unknown[] } {
  const seen: unknown[] = [];
  const editor: AppEditor = {
    onMessageReceive: (data, postMessage) => {
      seen.push(data);
      if (throwFirst && seen.length === 1) {
        return Promise.reject(new Error('boom'));
      }
      return postMessage({ echo: data }).then(() => undefined);
    },
    onClose: () => Promise.resolve(),
  };
  return { editor, seen };
}

describe('dispatchAppMessage', () => {
  it('dispatchAppMessage reports errors and goes on', async () => {
    const { editor, seen } = fakeEditor(true);
    const posted: ToAppMessage[] = [];
    const post = (m: ToAppMessage): Promise<boolean> => {
      posted.push(m);
      return Promise.resolve(true);
    };
    const report = vi.fn();
    await dispatchAppMessage(editor, { type: 'app', data: 1 }, post, report);
    await dispatchAppMessage(editor, { type: 'app', data: 2 }, post, report);
    expect(seen).toEqual([1, 2]);
    expect(report).toHaveBeenCalledTimes(1);
    expect((report.mock.calls[0]?.[0] as Error).message).toBe('boom');
    expect(posted).toEqual([{ type: 'app', data: { echo: 2 } }]);
  });

  it('drops messages that are not app messages', async () => {
    const { editor, seen } = fakeEditor(false);
    const post = vi.fn(() => Promise.resolve(true));
    const report = vi.fn();
    for (const message of [
      undefined,
      null,
      'app',
      [],
      { type: 'other', data: 1 },
      { type: 'ready' },
      { data: 1 },
    ]) {
      await dispatchAppMessage(editor, message, post, report);
    }
    expect(seen).toEqual([]);
    expect(post).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('does nothing without an editor', async () => {
    const post = vi.fn(() => Promise.resolve(true));
    const report = vi.fn();
    await dispatchAppMessage(undefined, { type: 'app', data: 1 }, post, report);
    expect(post).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('reports an error of an editor that rejects every message', async () => {
    const editor: AppEditor = {
      onMessageReceive: () => Promise.reject(new Error('x')),
      onClose: () => Promise.resolve(),
    };
    const report = vi.fn();
    await dispatchAppMessage(
      editor,
      { type: 'app', data: 'a' },
      () => Promise.resolve(true),
      report,
    );
    expect(report).toHaveBeenCalledTimes(1);
  });
});

describe('ancestorFolders', () => {
  it('lists the app root and every parent, up to the root', () => {
    expect(ancestorFolders('/home/ana/apps/my app', path.posix)).toEqual([
      '/home/ana/apps/my app',
      '/home/ana/apps',
      '/home/ana',
      '/home',
      '/',
    ]);
  });

  it('works with Windows paths', () => {
    expect(ancestorFolders('C:\\Users\\Ana Maria\\.aitools\\apps\\my app', path.win32)).toEqual([
      'C:\\Users\\Ana Maria\\.aitools\\apps\\my app',
      'C:\\Users\\Ana Maria\\.aitools\\apps',
      'C:\\Users\\Ana Maria\\.aitools',
      'C:\\Users\\Ana Maria',
      'C:\\Users',
      'C:\\',
    ]);
  });
});

describe('dependency files and cache key', () => {
  const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
  const files = [
    { path: 'view.tsx', bytes: enc('x') },
    { path: 'package.json', bytes: enc('{"dependencies":{"a":"1.0.0"}}') },
    { path: 'package-lock.json', bytes: enc('{}') },
    { path: 'sub/package-lock.json', bytes: enc('{}') },
    { path: 'yarn.lock', bytes: enc('') },
  ];

  it('takes package.json and the lock files at the root only', () => {
    expect(dependencyFiles(files).map((f) => f.path)).toEqual([
      'package.json',
      'package-lock.json',
      'yarn.lock',
    ]);
    expect(lockFileNames(files)).toEqual(['package-lock.json', 'yarn.lock']);
  });

  it('the key does not change with other files', () => {
    const other = [...files, { path: 'editor.ts', bytes: enc('y') }];
    expect(depsKey(other)).toBe(depsKey(files));
    expect(depsKey(files)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the key changes with package.json or a lock file', () => {
    const changed = files.map((f) =>
      f.path === 'package-lock.json' ? { path: f.path, bytes: enc('{"a":1}') } : f,
    );
    expect(depsKey(changed)).not.toBe(depsKey(files));
  });
});

describe('panel HTML', () => {
  const base = {
    cspSource: 'vscode-resource:',
    nonce: 'abc123',
    lang: 'en',
    title: 'My <app>',
    runtimeUri: 'res://dist/webview/app-runtime.js',
    baseCssUri: 'res://dist/webview/app-base.css',
    codiconCssUri: 'res://dist/codicons/codicon.css',
    app: { name: 'my-app', displayName: 'My </script><b>', version: '1.0.0' },
  };

  it('has a strict CSP without connect-src and with img data:', () => {
    const html = buildAppHtml({
      ...base,
      bundle: { jsUri: 'res://b/1.js', cssUri: 'res://b/1.css' },
    });
    const csp = /content="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('img-src vscode-resource: data:');
    expect(csp).toContain("script-src 'nonce-abc123'");
    expect(csp).not.toContain('connect-src');
    expect(csp).not.toContain('unsafe');
  });

  it('loads the runtime before the app bundle', () => {
    const html = buildAppHtml({ ...base, bundle: { jsUri: 'res://bundles/APPCODE.js' } });
    const runtime = html.indexOf('app-runtime.js');
    const app = html.indexOf('res://bundles/APPCODE.js');
    expect(runtime).toBeGreaterThan(0);
    expect(app).toBeGreaterThan(runtime);
    expect(html).toContain('app-base.css');
    expect(html.match(/<script /g)?.length).toBe(3);
    for (const tag of html.match(/<script [^>]*>/g) ?? []) {
      if (!tag.includes('application/json')) {
        expect(tag).toContain('nonce="abc123"');
      }
    }
  });

  it('escapes the app info so it cannot close the script tag', () => {
    const html = buildAppHtml({ ...base, bundle: { jsUri: 'res://b/1.js' } });
    expect(html).not.toContain('My </script><b>');
    const json = /<script id="aitoolbelt-app" type="application\/json">([^]*?)<\/script>/.exec(
      html,
    )?.[1];
    expect(JSON.parse(json ?? '')).toEqual(base.app);
    expect(html).toContain('My &lt;app&gt;');
  });

  it('loads the bundle JS and CSS as files with the nonce, never inline', () => {
    const html = buildAppHtml({
      ...base,
      bundle: { jsUri: 'res://bundles/a b.js', cssUri: 'res://bundles/c"d.css' },
    });
    expect(html).toContain('<script nonce="abc123" src="res://bundles/a b.js"></script>');
    expect(html).toContain(
      '<link rel="stylesheet" href="res://bundles/c&quot;d.css" nonce="abc123">',
    );
    expect(html).not.toContain('<style');
    expect(html).not.toMatch(/<script nonce="abc123">/);
  });

  it('has no app CSS link without CSS', () => {
    const html = buildAppHtml({ ...base, bundle: { jsUri: 'res://b/1.js' } });
    expect(html.match(/<link /g)?.length).toBe(2);
  });

  it('shows errors without the app bundle', () => {
    const html = buildAppHtml({ ...base, errorText: 'view.tsx:1:2 <bad>' });
    expect(html).toContain('view.tsx:1:2 &lt;bad&gt;');
    expect(html).not.toContain('app-runtime.js');
    expect(html).not.toContain('script-src');
  });

  it('formats bundle errors with file, line and column', () => {
    expect(
      formatBundleErrors([
        { file: '/a/view.tsx', line: 3, column: 5, text: 'Expected ";"' },
        { text: 'Other' },
      ]),
    ).toBe('/a/view.tsx:3:5: Expected ";"\nOther');
  });
});
