// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureExtracted, pruneCache } from '../src/apps/appCache';
import { readAiApp, writeAiApp } from '../src/apps/aiAppZip';
import type { AppFile } from '../src/apps/contentHash';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array): string => new TextDecoder().decode(data);

type Entry = Uint8Array | [Uint8Array, { attrs?: number; os?: number }];
const zip = (entries: Record<string, Entry>): Uint8Array => zipSync(entries);
const base = (): Record<string, Entry> => ({
  'view.tsx': bytes('export default 1;'),
  'package.json': bytes('{}'),
});
const withBase = (extra: Record<string, Entry>): Uint8Array => zip({ ...base(), ...extra });

const errorOf = (data: Uint8Array): string => {
  const result = readAiApp(data);
  if (result.ok) {
    throw new Error('expected an error');
  }
  return result.error;
};
const filesOf = (data: Uint8Array): AppFile[] => {
  const result = readAiApp(data);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.files;
};
/** Sets the uncompressed size field of every central directory entry. */
const patchSize = (data: Uint8Array, size: number): Uint8Array => {
  const copy = new Uint8Array(data);
  const view = new DataView(copy.buffer);
  for (let i = 0; i < copy.length - 4; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      view.setUint32(i + 24, size, true);
    }
  }
  return copy;
};

/** Sets a 32-bit field of the central directory entry of one file. */
const patchEntry = (data: Uint8Array, name: string, field: number, value: number): Uint8Array => {
  const copy = new Uint8Array(data);
  const view = new DataView(copy.buffer);
  for (let i = 0; i < copy.length - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      const length = view.getUint16(i + 28, true);
      if (new TextDecoder().decode(copy.subarray(i + 46, i + 46 + length)) === name) {
        view.setUint32(i + field, value, true);
      }
    }
  }
  return copy;
};

describe('readAiApp', () => {
  it('accepts files at the root', () => {
    const files = filesOf(withBase({ 'lib/util.ts': bytes('x') }));
    expect(files.map((f) => f.path).sort()).toEqual(['lib/util.ts', 'package.json', 'view.tsx']);
    expect(text(files.find((f) => f.path === 'view.tsx')?.bytes ?? new Uint8Array())).toBe(
      'export default 1;',
    );
  });

  it('strips one top folder', () => {
    const data = zip({
      'my-app/view.tsx': bytes('v'),
      'my-app/package.json': bytes('{}'),
      'my-app/lib/a.ts': bytes('a'),
    });
    expect(
      filesOf(data)
        .map((f) => f.path)
        .sort(),
    ).toEqual(['lib/a.ts', 'package.json', 'view.tsx']);
  });

  it('does not strip when the folders differ', () => {
    const data = zip({ 'view.tsx': bytes('v'), 'package.json': bytes('{}'), 'a/b.ts': bytes('b') });
    expect(filesOf(data).map((f) => f.path)).toContain('a/b.ts');
  });

  it('skips directory entries', () => {
    const data = withBase({ 'lib/': new Uint8Array(0), 'lib/a.ts': bytes('a') });
    expect(
      filesOf(data)
        .map((f) => f.path)
        .sort(),
    ).toEqual(['lib/a.ts', 'package.json', 'view.tsx']);
  });

  it('refuses ../ paths', () => {
    expect(errorOf(withBase({ '../evil.ts': bytes('x') }))).toMatch(/\.\./);
    expect(errorOf(withBase({ 'a/../../evil.ts': bytes('x') }))).toMatch(/\.\./);
  });

  it('refuses absolute, C:/ and backslash paths', () => {
    expect(errorOf(withBase({ '/etc/passwd': bytes('x') }))).toMatch(/path/i);
    expect(errorOf(withBase({ 'C:/evil.ts': bytes('x') }))).toMatch(/path/i);
    expect(errorOf(withBase({ 'a\\b.ts': bytes('x') }))).toMatch(/path/i);
  });

  it('refuses a NUL character in a name', () => {
    expect(errorOf(withBase({ 'a\0b.ts': bytes('x') }))).toMatch(/path/i);
  });

  it('refuses node_modules entries', () => {
    expect(errorOf(withBase({ 'node_modules/x/index.js': bytes('x') }))).toMatch(/node_modules/);
    expect(errorOf(withBase({ 'lib/node_modules/x.js': bytes('x') }))).toMatch(/node_modules/);
  });

  it('refuses symbolic link entries', () => {
    const link: Entry = [bytes('/etc/passwd'), { attrs: (0o120777 << 16) >>> 0, os: 3 }];
    expect(errorOf(withBase({ link }))).toMatch(/link/i);
  });

  it('accepts regular files with unix attributes', () => {
    const file: Entry = [bytes('x'), { attrs: (0o100644 << 16) >>> 0, os: 3 }];
    expect(filesOf(withBase({ 'a.ts': file }))).toHaveLength(3);
  });

  it('refuses duplicate paths', () => {
    // fflate cannot write two entries with one name, so we rename one in the finished zip.
    const data = new Uint8Array(withBase({ 'aaa.ts': bytes('1'), 'bbb.ts': bytes('2') }));
    const from = bytes('bbb.ts');
    for (let i = 0; i < data.length - from.length; i++) {
      if (from.every((byte, k) => data[i + k] === byte)) {
        data.set(bytes('aaa.ts'), i);
      }
    }
    expect(errorOf(data)).toMatch(/twice/i);
  });

  it('refuses paths that differ only by case', () => {
    expect(errorOf(withBase({ 'A.ts': bytes('1'), 'a.ts': bytes('2') }))).toMatch(/twice|same/i);
  });

  it('refuses a file that is also a folder', () => {
    expect(errorOf(withBase({ lib: bytes('1'), 'lib/a.ts': bytes('2') }))).toMatch(/folder/i);
  });

  it('needs view.tsx and package.json', () => {
    expect(errorOf(zip({ 'package.json': bytes('{}') }))).toMatch(/view\.tsx/);
    expect(errorOf(zip({ 'view.tsx': bytes('v') }))).toMatch(/package\.json/);
  });

  it('refuses data that is not a zip', () => {
    expect(readAiApp(bytes('not a zip at all')).ok).toBe(false);
    expect(readAiApp(new Uint8Array(0)).ok).toBe(false);
  });

  it('refuses too many files', () => {
    const entries: Record<string, Entry> = base();
    for (let i = 0; i < 5; i++) {
      entries['f' + String(i) + '.ts'] = bytes('x');
    }
    const result = readAiApp(zip(entries), { maxFiles: 5 });
    expect(result.ok).toBe(false);
  });

  it('refuses a zip that is too big, from the headers', () => {
    const data = withBase({ 'big.bin': new Uint8Array(100_000) });
    expect(readAiApp(data, { maxBytes: 1000 }).ok).toBe(false);
    expect(readAiApp(data).ok).toBe(true);
  });

  it('checks the declared size before it inflates (zip bomb)', () => {
    const data = patchSize(withBase({}), 300 * 1024 * 1024);
    expect(errorOf(data)).toMatch(/big/i);
  });

  it('refuses a size in the header that is too small (truncated content)', () => {
    const data = patchEntry(withBase({ 'a.ts': bytes('some longer text here') }), 'a.ts', 24, 3);
    expect(readAiApp(data).ok).toBe(false);
  });

  it('refuses content with a wrong CRC-32', () => {
    const data = patchEntry(withBase({ 'a.ts': bytes('some text') }), 'a.ts', 16, 0x12345678);
    expect(errorOf(data)).toMatch(/damaged/i);
  });

  it('refuses node_modules in any letter case', () => {
    expect(errorOf(withBase({ 'Node_Modules/x.js': bytes('x') }))).toMatch(/node_modules/i);
    expect(errorOf(withBase({ 'lib/NODE_MODULES/x.js': bytes('x') }))).toMatch(/node_modules/i);
  });

  it('refuses colons and names that end in a dot or a space', () => {
    expect(errorOf(withBase({ 'view.tsx:stream': bytes('x') }))).toMatch(/path/i);
    expect(errorOf(withBase({ 'a/b:c.ts': bytes('x') }))).toMatch(/path/i);
    expect(errorOf(withBase({ 'view.tsx.': bytes('x') }))).toMatch(/path/i);
    expect(errorOf(withBase({ 'lib /a.ts': bytes('x') }))).toMatch(/path/i);
  });

  it('decodes names without the UTF-8 flag byte by byte', () => {
    const data = new Uint8Array(withBase({ 'aXb.ts': bytes('1') }));
    for (let i = 1; i < data.length - 1; i++) {
      if (data[i] === 0x58 && data[i - 1] === 0x61 && data[i + 1] === 0x62) {
        data[i] = 0x80;
      }
    }
    const result = readAiApp(data);
    expect(result.ok && result.files.map((f) => f.path)).toContain('a\x80b.ts');
  });
});

describe('writeAiApp', () => {
  it('writeAiApp -> readAiApp round trip', () => {
    const files: AppFile[] = [
      { path: 'view.tsx', bytes: bytes('v') },
      { path: 'package.json', bytes: bytes('{}') },
      { path: 'lib/ä.ts', bytes: bytes('ü') },
    ];
    const back = filesOf(writeAiApp(files));
    expect(back.map((f) => [f.path, text(f.bytes)]).sort()).toEqual(
      files.map((f) => [f.path, text(f.bytes)]).sort(),
    );
  });

  it('writes the same bytes for the same files in any order', () => {
    const a: AppFile = { path: 'view.tsx', bytes: bytes('v') };
    const b: AppFile = { path: 'package.json', bytes: bytes('{}') };
    expect(writeAiApp([a, b])).toEqual(writeAiApp([b, a]));
  });

  it('leaves node_modules out', () => {
    const files: AppFile[] = [
      { path: 'view.tsx', bytes: bytes('v') },
      { path: 'package.json', bytes: bytes('{}') },
      { path: 'node_modules/x/i.js', bytes: bytes('x') },
    ];
    expect(filesOf(writeAiApp(files)).map((f) => f.path)).not.toContain('node_modules/x/i.js');
  });
});

describe('app cache', () => {
  let root = '';
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aitb-cache-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const sample = (): Uint8Array =>
    writeAiApp([
      { path: 'view.tsx', bytes: bytes('v') },
      { path: 'package.json', bytes: bytes('{}') },
      { path: 'lib/a.ts', bytes: bytes('a') },
    ]);

  it('extracts to <cacheRoot>/apps/<sha256> and writes the marker last', async () => {
    const data = sample();
    const folder = await ensureExtracted(root, data);
    const sha = createHash('sha256').update(data).digest('hex');
    expect(folder).toBe(path.join(root, 'apps', sha));
    expect(await fs.readFile(path.join(folder, 'lib', 'a.ts'), 'utf8')).toBe('a');
    await fs.stat(path.join(folder, '.aitoolbelt-ready'));
  });

  it('reuses a ready folder and touches the marker', async () => {
    const data = sample();
    const folder = await ensureExtracted(root, data);
    const marker = path.join(folder, '.aitoolbelt-ready');
    const old = new Date(Date.now() - 10 * 24 * 3600 * 1000);
    await fs.utimes(marker, old, old);
    await fs.writeFile(path.join(folder, 'extra.txt'), 'kept');
    expect(await ensureExtracted(root, data)).toBe(folder);
    expect(await fs.readFile(path.join(folder, 'extra.txt'), 'utf8')).toBe('kept');
    expect((await fs.stat(marker)).mtimeMs).toBeGreaterThan(old.getTime() + 24 * 3600 * 1000);
  });

  it('ensureExtracted re-extracts a folder without the ready marker', async () => {
    const data = sample();
    const folder = await ensureExtracted(root, data);
    await fs.rm(path.join(folder, '.aitoolbelt-ready'));
    await fs.writeFile(path.join(folder, 'stale.txt'), 'old');
    await fs.writeFile(path.join(folder, 'view.tsx'), 'broken');
    await ensureExtracted(root, data);
    expect(await fs.readFile(path.join(folder, 'view.tsx'), 'utf8')).toBe('v');
    await expect(fs.stat(path.join(folder, 'stale.txt'))).rejects.toThrow();
    await fs.stat(path.join(folder, '.aitoolbelt-ready'));
  });

  it('handles two calls at the same time', async () => {
    const data = sample();
    const [a, b] = await Promise.all([ensureExtracted(root, data), ensureExtracted(root, data)]);
    expect(a).toBe(b);
    expect(await fs.readFile(path.join(a, 'view.tsx'), 'utf8')).toBe('v');
  });

  it('throws for a bad zip and leaves no ready marker', async () => {
    const bad = zip({
      '../evil.ts': bytes('x'),
      'view.tsx': bytes('v'),
      'package.json': bytes('{}'),
    });
    await expect(ensureExtracted(root, bad)).rejects.toThrow(/\.\./);
    await expect(fs.stat(path.join(root, 'evil.ts'))).rejects.toThrow();
    await expect(fs.stat(path.join(root, 'apps', 'evil.ts'))).rejects.toThrow();
  });

  it('pruneCache removes old folders only', async () => {
    const oldZip = sample();
    const newZip = writeAiApp([
      { path: 'view.tsx', bytes: bytes('other') },
      { path: 'package.json', bytes: bytes('{}') },
    ]);
    const oldFolder = await ensureExtracted(root, oldZip);
    const newFolder = await ensureExtracted(root, newZip);
    const day = 24 * 3600 * 1000;
    const old = new Date(Date.now() - 40 * day);
    await fs.utimes(path.join(oldFolder, '.aitoolbelt-ready'), old, old);
    await pruneCache(root, Date.now());
    await expect(fs.stat(oldFolder)).rejects.toThrow();
    await fs.stat(newFolder);
  });

  it('pruneCache removes folders without a marker that are old, and works without a cache', async () => {
    await pruneCache(path.join(root, 'missing'), Date.now());
    const folder = path.join(root, 'apps', 'abc');
    await fs.mkdir(folder, { recursive: true });
    const old = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    await fs.utimes(folder, old, old);
    await pruneCache(root, Date.now());
    await expect(fs.stat(folder)).rejects.toThrow();
  });
});
