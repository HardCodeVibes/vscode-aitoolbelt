// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { APP_LIMITS, AppFilesError, readAppFiles, readFileNoFollow } from '../src/apps/appFiles';
import { contentHash } from '../src/apps/contentHash';
import type { AppFile } from '../src/apps/contentHash';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('contentHash', () => {
  const a: AppFile = { path: 'view.tsx', bytes: bytes('one') };
  const b: AppFile = { path: 'lib/util.ts', bytes: bytes('two') };

  it('hash ignores order and node_modules', () => {
    const modules: AppFile = { path: 'node_modules/x/index.js', bytes: bytes('x') };
    expect(contentHash([a, b])).toBe(contentHash([b, a, modules]));
    expect(contentHash([a, b])).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hash changes when one byte changes', () => {
    const changed: AppFile = { path: 'view.tsx', bytes: bytes('onf') };
    expect(contentHash([a, b])).not.toBe(contentHash([changed, b]));
  });

  it('hash cannot be confused by NUL and digits in a path', () => {
    const one: AppFile = { path: 'x\x005', bytes: bytes('abc') };
    const two: AppFile = { path: 'x', bytes: bytes('3\x00abc') };
    expect(contentHash([one])).not.toBe(contentHash([two]));
  });

  it('hash treats a backslash as part of the name', () => {
    const slash: AppFile = { path: 'a/b', bytes: bytes('1') };
    const back: AppFile = { path: 'a\\b', bytes: bytes('1') };
    expect(contentHash([slash])).not.toBe(contentHash([back]));
    const hidden: AppFile = { path: 'a\\node_modules\\x.js', bytes: bytes('1') };
    expect(contentHash([a, hidden])).not.toBe(contentHash([a]));
  });

  it('hash changes when a file is renamed', () => {
    const renamed: AppFile = { path: 'view2.tsx', bytes: a.bytes };
    expect(contentHash([a, b])).not.toBe(contentHash([renamed, b]));
  });
});

describe('readAppFiles', () => {
  let root = '';

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-app-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const reason = async (promise: Promise<unknown>): Promise<string | undefined> => {
    try {
      await promise;
    } catch (error) {
      return error instanceof AppFilesError ? error.reason : 'other';
    }
    return undefined;
  };

  it('reads files with posix paths and skips node_modules', async () => {
    await fs.writeFile(path.join(root, 'view.tsx'), 'x');
    await fs.mkdir(path.join(root, 'lib'));
    await fs.writeFile(path.join(root, 'lib', 'a.ts'), 'a');
    await fs.mkdir(path.join(root, 'node_modules', 'm'), { recursive: true });
    await fs.writeFile(path.join(root, 'node_modules', 'm', 'i.js'), 'm');
    const files = await readAppFiles(root, { allowLinks: false });
    expect(files.map((f) => f.path).sort()).toEqual(['lib/a.ts', 'view.tsx']);
  });

  it.skipIf(process.platform === 'win32')('refuses names with a backslash', async () => {
    await fs.writeFile(path.join(root, 'view.tsx'), 'x');
    await fs.writeFile(path.join(root, 'a\\b.txt'), 'x');
    expect(await reason(readAppFiles(root, { allowLinks: false }))).toBe('badName');
    await fs.rm(path.join(root, 'a\\b.txt'));
    expect(await readAppFiles(root, { allowLinks: false })).toHaveLength(1);
  });

  it('readAppFiles needs view.tsx', async () => {
    await fs.writeFile(path.join(root, 'other.ts'), 'x');
    expect(await reason(readAppFiles(root, { allowLinks: false }))).toBe('noEntry');
  });

  it('readAppFiles stops at 5,001 files', async () => {
    // The limit itself is 5,000. The logic is tested with a small limit: writing 5,001 real
    // files takes longer than the test timeout on the Windows CI runners.
    expect(APP_LIMITS.maxFiles).toBe(5000);
    const maxFiles = 20;
    await fs.writeFile(path.join(root, 'view.tsx'), 'x');
    await Promise.all(
      Array.from({ length: maxFiles }, (_, i) =>
        fs.writeFile(path.join(root, `f${String(i)}.txt`), ''),
      ),
    );
    expect(await reason(readAppFiles(root, { allowLinks: false }, { maxFiles }))).toBe('tooMany');
    await fs.rm(path.join(root, 'f0.txt'));
    expect(await readAppFiles(root, { allowLinks: false }, { maxFiles })).toHaveLength(maxFiles);
  });

  it('stops when the files are too big', async () => {
    await fs.writeFile(path.join(root, 'view.tsx'), 'x');
    await fs.writeFile(path.join(root, 'big.bin'), new Uint8Array(20));
    expect(await reason(readAppFiles(root, { allowLinks: false }, { maxBytes: 10 }))).toBe(
      'tooBig',
    );
  });

  it.skipIf(process.platform === 'win32')(
    'readAppFiles refuses links when not allowed',
    async () => {
      await fs.writeFile(path.join(root, 'view.tsx'), 'x');
      // A target outside the app that exists on every system (/etc/hostname is Linux only).
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-outside-'));
      try {
        await fs.writeFile(path.join(outside, 'target.txt'), 'outside');
        await fs.symlink(path.join(outside, 'target.txt'), path.join(root, 'link.txt'));
        const error = await readAppFiles(root, { allowLinks: false }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(AppFilesError);
        expect((error as AppFilesError).reason).toBe('link');
        expect((error as AppFilesError).message).toContain('link.txt');
        const files = await readAppFiles(root, { allowLinks: true });
        expect(files.map((f) => f.path).sort()).toEqual(['link.txt', 'view.tsx']);
      } finally {
        await fs.rm(outside, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'readAppFiles refuses a link to a missing file, also when links are allowed',
    async () => {
      await fs.writeFile(path.join(root, 'view.tsx'), 'x');
      await fs.symlink(path.join(root, 'missing.txt'), path.join(root, 'link.txt'));
      const error = await readAppFiles(root, { allowLinks: true }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppFilesError);
      expect((error as AppFilesError).reason).toBe('link');
      expect((error as AppFilesError).message).toContain('link.txt');
    },
  );
});

describe('readFileNoFollow', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-nofollow-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // A container can swap a file for a link after readdir: the read itself must refuse links.
  it.each([
    ['with O_NOFOLLOW', fs.constants.O_NOFOLLOW as number | null],
    ['without O_NOFOLLOW (Windows)', null],
  ])('reads a file and refuses a symbolic link at read time %s', async (_name, flag) => {
    const secret = path.join(dir, 'secret.txt');
    await fs.writeFile(secret, 'host secret');
    const file = path.join(dir, 'view.tsx');
    await fs.writeFile(file, 'view');
    expect(new TextDecoder().decode(await readFileNoFollow(file, flag))).toBe('view');
    // The swap: the file is now a link to a file of the host.
    await fs.rm(file);
    await fs.symlink(secret, file);
    await expect(readFileNoFollow(file, flag)).rejects.toBeInstanceOf(AppFilesError);
    await expect(readFileNoFollow(file, flag)).rejects.toThrow(/symbolic link|not a file/);
  });

  it('refuses a folder', async () => {
    await expect(readFileNoFollow(dir, fs.constants.O_NOFOLLOW)).rejects.toThrow(/not a file/);
  });
});

describe('readAppFiles and links in parent folders', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-parent-')));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function app(): Promise<{ root: string; outside: string }> {
    const root = path.join(dir, 'app');
    await fs.mkdir(path.join(root, 'sub'), { recursive: true });
    await fs.writeFile(path.join(root, 'view.tsx'), 'view');
    await fs.writeFile(path.join(root, 'sub', 'a.ts'), 'inside');
    const outside = path.join(dir, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'a.ts'), 'host secret');
    return { root, outside };
  }

  it('refuses a subfolder that is a link when it is walked', async () => {
    const { root, outside } = await app();
    await fs.rm(path.join(root, 'sub'), { recursive: true });
    await fs.symlink(outside, path.join(root, 'sub'));
    await expect(readAppFiles(root, { allowLinks: false })).rejects.toMatchObject({
      reason: 'link',
    });
  });

  it('refuses a parent folder that is swapped for a link between readdir and read', async () => {
    const { root, outside } = await app();
    const sub = path.join(root, 'sub');
    const hooks = {
      beforeRead: async (file: string): Promise<void> => {
        if (file === path.join(sub, 'a.ts')) {
          await fs.rename(sub, path.join(root, 'old-sub'));
          await fs.symlink(outside, sub);
        }
      },
    };
    await expect(readAppFiles(root, { allowLinks: false }, {}, hooks)).rejects.toMatchObject({
      reason: 'link',
    });
  });

  it('refuses a parent folder that is swapped during the read', async () => {
    const { root, outside } = await app();
    const sub = path.join(root, 'sub');
    const hooks = {
      afterRead: async (file: string): Promise<void> => {
        if (file === path.join(sub, 'a.ts')) {
          await fs.rename(sub, path.join(root, 'old-sub'));
          await fs.symlink(outside, sub);
        }
      },
    };
    await expect(readAppFiles(root, { allowLinks: false }, {}, hooks)).rejects.toMatchObject({
      reason: 'link',
    });
  });

  it('reads an app without links, also from a path with a link above the app', async () => {
    const { root } = await app();
    const alias = path.join(dir, 'alias');
    await fs.symlink(root, alias);
    const files = await readAppFiles(alias, { allowLinks: false });
    expect(files.map((file) => file.path).sort()).toEqual(['sub/a.ts', 'view.tsx']);
  });
});
