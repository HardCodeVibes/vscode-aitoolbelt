// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Guards the CLAUDE.md rule "The app documentation stays current": the text that
// vscode_get_app_documentation returns must name every part of the app feature, and its
// example app must really build and run.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type * as esbuild from 'esbuild-wasm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { APP_LIMITS } from '../src/apps/appFiles';
import { MAX_APPROVALS } from '../src/apps/approval';
import { compileWasm, runBundle } from '../src/apps/bundler/core';
import { BASE_CSS_MODULE, SHARED_MODULES } from '../src/apps/bundler/plugin';
import type { BundleFs } from '../src/apps/bundler/resolve';
import { APP_FOLDERS_LIMIT } from '../src/apps/discovery';
import { NODE_MODULE_ID, loadAppEditor } from '../src/apps/editorHost';
import {
  AI_APP_EXT,
  APP_EDITOR,
  APP_ENTRY,
  APP_MANIFEST,
  ICON_FILES,
  parseManifest,
} from '../src/apps/manifest';
import { LOCK_FILES, needsInstall } from '../src/apps/packageManager';
import {
  MAX_PENDING_REVIEWS,
  MAX_REVIEW_ROUNDS,
  MAX_STATUS_CALLS,
  REVIEW_MAX_AGE_MS,
} from '../src/apps/reviewStore';
import { scaffoldFiles } from '../src/apps/scaffold';
import {
  GET_APP_DOCUMENTATION_TOOL,
  GET_APP_REVIEW_TOOL,
  MAX_SUBMIT_MESSAGE_LENGTH,
  SUBMIT_APP_TOOL,
} from '../src/bridge/tools';

const doc = readFileSync(path.join(__dirname, '..', 'src', 'apps', 'appDocumentation.md'), 'utf8');
const number = (value: number): string => value.toLocaleString('en-US');

/** The code blocks of the example app: a heading "#### \`file\`" and the block below it. */
function exampleFiles(): Map<string, string> {
  const files = new Map<string, string>();
  for (const match of doc.matchAll(/^#### `([^`]+)`\n\n```[a-z0-9]*\n([\s\S]*?)^```$/gm)) {
    const [, name, code] = match;
    if (name !== undefined && code !== undefined) {
      files.set(name, code);
    }
  }
  return files;
}

/** The exports of one module in the aitoolbelt.d.ts of new apps. */
function declaredExports(moduleId: string): string[] {
  const declarations = scaffoldFiles('x').find((f) => f.path === 'aitoolbelt.d.ts');
  const text = new TextDecoder().decode(declarations?.bytes);
  const start = text.indexOf(`declare module '${moduleId}' {`);
  const block = text.slice(start, text.indexOf('\n}', start));
  const names = [...block.matchAll(/export (?:function|const|interface) (\w+)/g)].map(
    (m) => m[1] ?? '',
  );
  // The members of the UseVSCode interface (postMessage, ...).
  const members = [...block.matchAll(/^ {4}(\w+)\(/gm)].map((m) => m[1] ?? '');
  return [...names, ...members];
}

describe('appDocumentation.md', () => {
  it('names every export of @vscode-aitoolbelt/react and @vscode-aitoolbelt/node, every file of the app format and every limit', () => {
    const react = declaredExports('@vscode-aitoolbelt/react');
    const node = declaredExports(NODE_MODULE_ID);
    expect(react).toEqual(
      expect.arrayContaining([
        'useVSCode',
        'APP',
        'postMessage',
        'registerOnMessageReceive',
        'unregisterOnMessageReceive',
        'getState',
        'setState',
      ]),
    );
    expect(node).toEqual(
      expect.arrayContaining(['__FILENAME__', '__DIRNAME__', 'APP', 'storageUri']),
    );
    for (const name of [...react, ...node, 'onMessageReceive', 'onClose']) {
      expect(doc, name).toContain(name);
    }
    for (const name of [
      APP_ENTRY,
      APP_EDITOR,
      APP_MANIFEST,
      AI_APP_EXT,
      ...ICON_FILES,
      'package.json',
      ...Object.values(LOCK_FILES),
      'node_modules',
      'aitoolbelt.d.ts',
      'tsconfig.json',
      ...SHARED_MODULES,
      BASE_CSS_MODULE,
      NODE_MODULE_ID,
      'author',
      'displayName',
      'description',
      'version',
      '--ignore-scripts',
      GET_APP_DOCUMENTATION_TOOL.name,
      SUBMIT_APP_TOOL.name,
      GET_APP_REVIEW_TOOL.name,
    ]) {
      expect(doc, name).toContain(name);
    }
    for (const limit of [
      `${number(APP_LIMITS.maxFiles)} files`,
      `${String(APP_LIMITS.maxBytes / 1024 / 1024)} MB`,
      `${String(MAX_REVIEW_ROUNDS)} rounds`,
      `${String(MAX_STATUS_CALLS)} calls`,
      `${String(MAX_PENDING_REVIEWS)} apps per environment`,
      `${String(REVIEW_MAX_AGE_MS / 86_400_000)} days`,
      `${number(MAX_SUBMIT_MESSAGE_LENGTH)} characters`,
      `${number(MAX_APPROVALS)} approved`,
      `${number(APP_FOLDERS_LIMIT)} `,
      '30 days',
    ]) {
      expect(doc, limit).toContain(limit);
    }
  });

  it('has the stop texts of the review flow (no endless loop)', () => {
    expect(doc).toContain('Do not call this tool again. The result comes into your terminal.');
    expect(doc).toContain('Nothing more to do.');
    expect(doc).toContain('Stop working on this app');
  });

  it('has the same aitoolbelt.d.ts and tsconfig.json as new apps', () => {
    const files = exampleFiles();
    const scaffold = (name: string): string =>
      new TextDecoder().decode(scaffoldFiles('x').find((f) => f.path === name)?.bytes);
    expect(files.get('aitoolbelt.d.ts')).toBe(scaffold('aitoolbelt.d.ts'));
    // Prettier formats the JSON in the Markdown file, so compare the values.
    expect(JSON.parse(files.get('tsconfig.json') ?? '') as unknown).toEqual(
      JSON.parse(scaffold('tsconfig.json')) as unknown,
    );
  });

  it('has a valid .manifest and a package.json without dependencies', () => {
    const files = exampleFiles();
    const manifest = parseManifest(files.get('.manifest') ?? '');
    expect(manifest).toMatchObject({ ok: true, warnings: [] });
    const packageJson = files.get('package.json') ?? '';
    expect(() => JSON.parse(packageJson) as unknown).not.toThrow();
    expect(needsInstall(packageJson)).toBe(false);
  });
});

describe('the example app of appDocumentation.md', () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aitoolbelt-doc-')));
  const root = path.join(dir, 'todo-list');
  let api: Pick<typeof esbuild, 'build'>;

  beforeAll(async () => {
    mkdirSync(root);
    for (const [name, code] of exampleFiles()) {
      writeFileSync(path.join(root, name), code);
    }
    // The browser build needs a global self. Only in this test process, never in the extension.
    (globalThis as { self?: unknown }).self = globalThis;
    const browser = (await import('esbuild-wasm/lib/browser.js')) as unknown as typeof esbuild;
    const wasm = await readFile(path.join('node_modules', 'esbuild-wasm', 'esbuild.wasm'));
    await browser.initialize({ wasmModule: compileWasm(wasm), worker: false });
    api = browser;
  }, 30_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('has view.tsx and editor.ts', () => {
    expect([...exampleFiles().keys()]).toEqual(
      expect.arrayContaining([APP_ENTRY, APP_EDITOR, APP_MANIFEST, 'package.json']),
    );
  });

  it('view.tsx builds with the bundler of the extension', async () => {
    const fs: BundleFs = {
      readFile: async (p) => new Uint8Array(await readFile(p)),
      isFile: async (p) => {
        try {
          await readFile(p);
          return true;
        } catch {
          return false;
        }
      },
      realpath: (p) => realpath(p),
    };
    const result = await runBundle(api, { appRoot: root, nodeModules: [] }, fs, path);
    expect(result).toMatchObject({ ok: true });
  });

  it('editor.ts loads and answers the messages of the view', async () => {
    const storage = path.join(dir, 'storage');
    mkdirSync(storage);
    const uri = (fsPath: string) => ({ fsPath, toString: () => fsPath });
    const fakeVscode = {
      Uri: {
        parse: (text: string) => uri(text),
        joinPath: (base: { fsPath: string }, ...parts: string[]) =>
          uri(path.join(base.fsPath, ...parts)),
      },
      workspace: {
        fs: {
          readFile: async (u: { fsPath: string }) => new Uint8Array(await readFile(u.fsPath)),
          writeFile: (u: { fsPath: string }, bytes: Uint8Array) => {
            writeFileSync(u.fsPath, bytes);
            return Promise.resolve();
          },
        },
      },
    };
    const editor = await loadAppEditor(
      path.join(root, APP_EDITOR),
      {
        readText: (f) => readFile(f, 'utf8'),
        vscode: fakeVscode,
        root,
        realPath: (f) => realpath(f),
      },
      {
        __FILENAME__: path.join(root, APP_EDITOR),
        __DIRNAME__: root,
        APP: { name: 'todo-list', displayName: 'Todo List', version: '1.0.0', root: uri(root) },
        storageUri: uri(storage),
      },
    );
    expect(editor).toBeDefined();
    const answers: unknown[] = [];
    const post = (data: unknown): Promise<boolean> => {
      answers.push(data);
      return Promise.resolve(true);
    };
    await editor?.onMessageReceive({ type: 'load' }, post);
    const todos = [{ id: 1, text: 'Write tests', done: false }];
    await editor?.onMessageReceive({ type: 'save', todos }, post);
    await editor?.onMessageReceive({ type: 'load' }, post);
    expect(answers).toEqual([
      { type: 'todos', todos: [] },
      { type: 'saved', count: 1 },
      { type: 'todos', todos },
    ]);
    // onClose of the example writes a line with console.log.
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await editor?.onClose();
    expect(log).toHaveBeenCalledWith('Todo List was closed.');
    log.mockRestore();
  });
});
