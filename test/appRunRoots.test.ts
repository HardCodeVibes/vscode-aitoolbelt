// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeUri } from './helpers/fakeUri';

interface PanelOptions {
  localResourceRoots: FakeUri[];
}

const mocks = vi.hoisted(() => ({
  options: [] as unknown[],
  loaded: [] as unknown[],
}));

vi.mock('../src/apps/bundler/client', () => ({
  bundleView: () => Promise.resolve({ ok: true, js: 'run();', css: 'body {}' }),
}));

vi.mock('vscode', async () => {
  const { FakeUri: Uri } = await import('./helpers/fakeUri.js');
  const listen = (): { dispose: () => void } => ({ dispose: () => undefined });
  return {
    Uri,
    ThemeIcon: vi.fn(),
    ViewColumn: { Active: -1 },
    ProgressLocation: { Window: 10, Notification: 15 },
    env: { language: 'en' },
    l10n: { t: (text: string) => text },
    workspace: { isTrusted: true },
    window: {
      createOutputChannel: () => ({
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        dispose: vi.fn(),
      }),
      withProgress: (_options: unknown, job: () => Promise<unknown>) => job(),
      createWebviewPanel: (_type: string, _title: string, _column: number, options: unknown) => {
        mocks.options.push(options);
        return {
          webview: {
            html: '',
            cspSource: 'src',
            asWebviewUri: (uri: unknown) => {
              mocks.loaded.push(uri);
              return uri;
            },
            onDidReceiveMessage: listen,
          },
          onDidDispose: listen,
        };
      },
    },
  };
});

import { runApp } from '../src/apps/runFlow';

let folder: string;

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-roots-'));
  mocks.options.length = 0;
  mocks.loaded.length = 0;
});

afterEach(async () => {
  await fs.rm(folder, { recursive: true, force: true });
});

/** The check of VS Code: same scheme and authority, and the path is below the root. */
function isBelow(root: FakeUri, uri: FakeUri): boolean {
  return (
    root.scheme === uri.scheme &&
    root.authority === uri.authority &&
    uri.path.startsWith(root.path + '/')
  );
}

describe('resource roots of a running app', () => {
  // VS Code on the desktop uses "vscode-userdata" for globalStorageUri, a remote window uses "file".
  it.each(['vscode-userdata', 'file'])(
    'allow every file that the panel loads (storage scheme %s)',
    async (scheme) => {
      const root = path.join(folder, 'app');
      await fs.mkdir(root);
      await fs.writeFile(path.join(root, 'view.tsx'), 'export default () => null;');
      const context = {
        extensionUri: FakeUri.file(path.join(folder, 'extension')),
        globalStorageUri: FakeUri.file(path.join(folder, 'storage')).with({ scheme }),
        subscriptions: [],
      };

      await runApp(context as unknown as Parameters<typeof runApp>[0], undefined, {
        review: { title: 'Demo', root, appName: 'demo' },
      });

      const roots = (mocks.options[0] as PanelOptions).localResourceRoots;
      const loaded = mocks.loaded as FakeUri[];
      expect(loaded.filter((uri) => uri.path.includes('/bundles/'))).toHaveLength(2);
      const blocked = loaded.filter((uri) => !roots.some((allowed) => isBelow(allowed, uri)));
      expect(blocked.map(String)).toEqual([]);
    },
  );
});
