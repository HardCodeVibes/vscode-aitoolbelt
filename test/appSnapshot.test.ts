// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdtempSync, rmSync, utimesSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  CACHE_FOLDERS,
  bundleFileName,
  ensureBundleFiles,
  ensureSnapshot,
  pruneCache,
  snapshotFolder,
} from '../src/apps/appCache';
import { contentHash } from '../src/apps/contentHash';
import { environmentRootCandidates } from '../src/apps/discovery';

const dir = mkdtempSync(path.join(tmpdir(), 'aitoolbelt-snapshot-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
let counter = 0;
const newRoot = (): string => path.join(dir, String(++counter));

describe('ensureSnapshot', () => {
  const files = [
    { path: 'view.tsx', bytes: enc('export default () => null;') },
    { path: 'sub/editor.ts', bytes: enc('// x') },
  ];

  it('the folder name is the content hash below apps/', () => {
    expect(snapshotFolder('/cache', files, path.posix)).toBe(`/cache/apps/${contentHash(files)}`);
  });

  it('writes the snapshot from the given bytes, not from the disk', async () => {
    const root = newRoot();
    const folder = await ensureSnapshot(root, files);
    expect(folder).toBe(snapshotFolder(root, files));
    expect(await readFile(path.join(folder, 'view.tsx'), 'utf8')).toBe(
      'export default () => null;',
    );
    expect(await readFile(path.join(folder, 'sub', 'editor.ts'), 'utf8')).toBe('// x');
  });

  it('keeps a ready snapshot and rewrites one without the marker', async () => {
    const root = newRoot();
    const folder = await ensureSnapshot(root, files);
    writeFileSync(path.join(folder, 'view.tsx'), 'changed');
    expect(await ensureSnapshot(root, files)).toBe(folder);
    expect(await readFile(path.join(folder, 'view.tsx'), 'utf8')).toBe('changed');
    rmSync(path.join(folder, '.aitoolbelt-ready'));
    await ensureSnapshot(root, files);
    expect(await readFile(path.join(folder, 'view.tsx'), 'utf8')).toBe(
      'export default () => null;',
    );
  });

  it('refuses paths outside the folder', async () => {
    await expect(
      ensureSnapshot(newRoot(), [{ path: '../evil.ts', bytes: enc('x') }]),
    ).rejects.toThrow(/outside/);
  });
});

describe('bundle files', () => {
  it('names a file by the hash of its content', () => {
    expect(bundleFileName('abc', '.js')).toMatch(/^[0-9a-f]{64}\.js$/);
    expect(bundleFileName('abc', '.js')).not.toBe(bundleFileName('abd', '.js'));
  });

  it('writes JS and CSS below bundles/ and skips an empty CSS', async () => {
    const root = newRoot();
    const first = await ensureBundleFiles(root, 'run()', 'a{}');
    expect(path.dirname(first.js)).toBe(path.join(root, 'bundles'));
    expect(await readFile(first.js, 'utf8')).toBe('run()');
    expect(first.css === undefined ? '' : await readFile(first.css, 'utf8')).toBe('a{}');
    const second = await ensureBundleFiles(root, 'run()', '');
    expect(second.js).toBe(first.js);
    expect(second.css).toBeUndefined();
  });
});

describe('pruneCache', () => {
  it('prunes apps, deps and bundles with the same rule', async () => {
    expect(CACHE_FOLDERS).toEqual(['apps', 'deps', 'bundles']);
    const root = newRoot();
    const old = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    for (const sub of ['deps', 'apps']) {
      mkdirSync(path.join(root, sub, 'old'), { recursive: true });
      writeFileSync(path.join(root, sub, 'old', '.aitoolbelt-ready'), '');
      utimesSync(path.join(root, sub, 'old', '.aitoolbelt-ready'), old, old);
      mkdirSync(path.join(root, sub, 'new'), { recursive: true });
      writeFileSync(path.join(root, sub, 'new', '.aitoolbelt-ready'), '');
    }
    mkdirSync(path.join(root, 'bundles'), { recursive: true });
    writeFileSync(path.join(root, 'bundles', 'old.js'), '');
    utimesSync(path.join(root, 'bundles', 'old.js'), old, old);
    writeFileSync(path.join(root, 'bundles', 'new.js'), '');
    await pruneCache(root, Date.now());
    for (const sub of ['deps', 'apps']) {
      expect(existsSync(path.join(root, sub, 'old'))).toBe(false);
      expect(existsSync(path.join(root, sub, 'new'))).toBe(true);
    }
    expect(existsSync(path.join(root, 'bundles', 'old.js'))).toBe(false);
    expect(existsSync(path.join(root, 'bundles', 'new.js'))).toBe(true);
  });
});

describe('environmentRootCandidates', () => {
  it('lists each folder whose workspace/ holds the app', () => {
    expect(environmentRootCandidates('/env/workspace/.aitools/apps/x', path.posix)).toEqual([
      '/env',
    ]);
    expect(environmentRootCandidates('/a/workspace/b/workspace/c', path.posix)).toEqual([
      '/a/workspace/b',
      '/a',
    ]);
  });

  it('does not list the workspace folder itself or other folders', () => {
    expect(environmentRootCandidates('/env/workspace', path.posix)).toEqual([]);
    expect(environmentRootCandidates('/home/ana/apps/x', path.posix)).toEqual([]);
  });

  it('works with Windows paths', () => {
    expect(
      environmentRootCandidates('C:\\Users\\Ana Maria\\env\\workspace\\apps\\my app', path.win32),
    ).toEqual(['C:\\Users\\Ana Maria\\env']);
  });
});
