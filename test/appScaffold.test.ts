// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type * as esbuild from 'esbuild-wasm';
import { describe, expect, it } from 'vitest';

import { loadAppEditor } from '../src/apps/editorHost';
import { compileWasm, runBundle } from '../src/apps/bundler/core';
import type { BundleFs } from '../src/apps/bundler/resolve';
import { parseManifest } from '../src/apps/manifest';
import { needsInstall } from '../src/apps/packageManager';
import { scaffoldFiles, validateAppName } from '../src/apps/scaffold';

const text = (name: string): string => {
  const file = scaffoldFiles('demo').find((entry) => entry.path === name);
  if (!file) {
    throw new Error(`missing ${name}`);
  }
  return new TextDecoder().decode(file.bytes);
};

describe('validateAppName', () => {
  it('accepts a normal name', () => {
    expect(validateAppName('my-app', [])).toBeUndefined();
    expect(validateAppName('My App 2', [])).toBeUndefined();
  });

  it('refuses CON and names with slashes', () => {
    expect(validateAppName('CON', [])).toBe('reserved');
    expect(validateAppName('com1', [])).toBeDefined();
    expect(validateAppName('nul.txt', [])).toBeDefined();
    for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b']) {
      expect(validateAppName(bad, [])).toBe('badCharacter');
    }
  });

  it('refuses empty names, leading dots and trailing dots or spaces', () => {
    expect(validateAppName('', [])).toBe('empty');
    expect(validateAppName('   ', [])).toBeDefined();
    expect(validateAppName('.hidden', [])).toBe('leadingDot');
    expect(validateAppName('app.', [])).toBe('trailingDotOrSpace');
    expect(validateAppName('app ', [])).toBeDefined();
  });

  it('refuses a name that ends with .ai-app', () => {
    expect(validateAppName('demo.ai-app', [])).toBe('aiAppExtension');
  });

  it('refuses an existing name in another case', () => {
    expect(validateAppName('Demo', ['demo'])).toBe('exists');
    expect(validateAppName('demo', ['DEMO'])).toBeDefined();
    expect(validateAppName('other', ['demo'])).toBeUndefined();
  });
});

describe('scaffoldFiles', () => {
  it('writes all files', () => {
    expect(
      scaffoldFiles('demo')
        .map((file) => file.path)
        .sort(),
    ).toEqual(
      [
        '.gitignore',
        '.manifest',
        'aitoolbelt.d.ts',
        'editor.ts',
        'package.json',
        'tsconfig.json',
        'view.tsx',
      ].sort(),
    );
  });

  it('scaffold view.tsx has a default export and uses useVSCode', () => {
    const view = text('view.tsx');
    expect(view).toContain('export default');
    expect(view).toContain('useVSCode');
    expect(view).toContain("'@vscode-aitoolbelt/react'");
  });

  it('editor.ts exports onMessageReceive', () => {
    const editor = text('editor.ts');
    expect(editor).toContain('export async function onMessageReceive');
    expect(editor).toContain('const { data, postMessage } = e;');
  });

  it('aitoolbelt.d.ts declares the three virtual modules', () => {
    const d = text('aitoolbelt.d.ts');
    expect(d).toContain("declare module '@vscode-aitoolbelt/react'");
    expect(d).toContain("declare module '@vscode-aitoolbelt/node'");
    expect(d).toContain("declare module '@vscode-aitoolbelt/base.css'");
  });

  it('has a valid manifest, a package.json without dependencies and a valid tsconfig', () => {
    const manifest = parseManifest(text('.manifest'));
    expect(manifest.ok).toBe(true);
    const pkg = JSON.parse(text('package.json')) as Record<string, unknown>;
    expect(pkg.name).toBe('demo');
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).toEqual({ '@types/react': '19.3.4' });
    expect(needsInstall(text('package.json'))).toBe(false);
    const tsconfig = JSON.parse(text('tsconfig.json')) as {
      compilerOptions: { jsx: string };
      include: string[];
    };
    expect(tsconfig.compilerOptions.jsx).toBe('react-jsx');
    expect(tsconfig.include).toContain('aitoolbelt.d.ts');
  });

  it('uses the name in the display name and keeps odd names safe', () => {
    const files = scaffoldFiles('My "App"');
    const manifest = files.find((file) => file.path === '.manifest');
    const pkg = files.find((file) => file.path === 'package.json');
    expect(parseManifest(new TextDecoder().decode(manifest?.bytes)).ok).toBe(true);
    const parsed = JSON.parse(new TextDecoder().decode(pkg?.bytes)) as { name: string };
    expect(parsed.name).toMatch(/^[a-z0-9._-]+$/);
  });

  it('scaffold editor.ts runs in the real editor host (one-object contract)', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aitoolbelt-scaffold-')));
    try {
      for (const file of scaffoldFiles('demo')) {
        mkdirSync(path.dirname(path.join(dir, file.path)), { recursive: true });
        writeFileSync(path.join(dir, file.path), file.bytes);
      }
      const editor = await loadAppEditor(
        path.join(dir, 'editor.ts'),
        {
          readText: (f) => readFile(f, 'utf8'),
          vscode: { version: 'test' },
          realPath: (f) => realpath(f),
          root: dir,
          nodeModulesPaths: [],
        },
        {
          __FILENAME__: path.join(dir, 'editor.ts'),
          __DIRNAME__: dir,
          APP: { name: 'demo' },
          storageUri: 'u',
        },
      );
      expect(editor).toBeDefined();
      const posted: unknown[] = [];
      // The example view sends this message.
      await editor?.onMessageReceive({ type: 'ping', count: 1 }, (data) => {
        posted.push(data);
        return Promise.resolve(true);
      });
      expect(posted).toEqual([{ app: 'demo', received: { type: 'ping', count: 1 } }]);
      await expect(editor?.onClose()).resolves.toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scaffold bundles without errors', async () => {
    (globalThis as { self?: unknown }).self = globalThis;
    const browser = (await import('esbuild-wasm/lib/browser.js')) as unknown as typeof esbuild;
    const wasm = await readFile(path.join('node_modules', 'esbuild-wasm', 'esbuild.wasm'));
    await browser.initialize({ wasmModule: compileWasm(wasm), worker: false });
    const root = '/apps/demo';
    const map = new Map<string, Uint8Array>();
    for (const file of scaffoldFiles('demo')) {
      map.set(path.posix.join(root, file.path), file.bytes);
    }
    const fs: BundleFs = {
      readFile: (p) => Promise.resolve(map.get(p)),
      isFile: (p) => Promise.resolve(map.has(p)),
      realpath: (p) => Promise.resolve(p),
    };
    const result = await runBundle(
      browser,
      { appRoot: root, nodeModules: [root + '/node_modules'] },
      fs,
      path.posix,
    );
    expect(result.ok).toBe(true);
  }, 30_000);
});
