// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  PathChangedError,
  checkInside,
  readRealPath,
  resolveArgumentPath,
  resolveInside,
  toContainerPath,
} from '../src/prompts/paths';

describe('resolveArgumentPath', () => {
  it('resolves a relative path from the prompt folder', () => {
    expect(
      resolveArgumentPath('./a/../b.txt', '/env/workspace/p', '/env/workspace', path.posix),
    ).toBe('/env/workspace/p/b.txt');
  });
  it('maps /workspace to the workspace folder', () => {
    expect(
      resolveArgumentPath('/workspace/src', '/env/workspace/p', '/env/workspace', path.posix),
    ).toBe('/env/workspace/src');
    expect(
      resolveArgumentPath('/workspace', '/env/workspace/p', '/env/workspace', path.posix),
    ).toBe('/env/workspace');
  });
  it('keeps other absolute paths', () => {
    expect(
      resolveArgumentPath('/etc/../tmp/x', '/env/workspace/p', '/env/workspace', path.posix),
    ).toBe('/tmp/x');
  });
  it('works on Windows', () => {
    expect(
      resolveArgumentPath(
        '/workspace/src',
        'C:\\env\\workspace\\p',
        'C:\\env\\workspace',
        path.win32,
      ),
    ).toBe('C:\\env\\workspace\\src');
    expect(
      resolveArgumentPath('.\\a.txt', 'C:\\env\\workspace\\p', 'C:\\env\\workspace', path.win32),
    ).toBe('C:\\env\\workspace\\p\\a.txt');
  });
});

describe('toContainerPath', () => {
  it('maps a Windows path', () => {
    expect(toContainerPath('C:\\env\\workspace\\src\\a.ts', 'C:\\env\\workspace', path.win32)).toBe(
      '/workspace/src/a.ts',
    );
  });
  it('maps the workspace itself', () => {
    expect(toContainerPath('/env/workspace', '/env/workspace', path.posix)).toBe('/workspace');
  });
  it('returns undefined outside', () => {
    expect(toContainerPath('C:\\env\\other', 'C:\\env\\workspace', path.win32)).toBeUndefined();
    expect(toContainerPath('/env/workspace2/a', '/env/workspace', path.posix)).toBeUndefined();
  });
});

describe('checkInside', () => {
  const real = (map: Record<string, string>) => (p: string) =>
    map[p] === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(map[p]);
  it('says inside', async () => {
    const fn = real({ '/env': '/env', '/env/a': '/env/a' });
    expect(await checkInside('/env', '/env/a', fn, path.posix)).toBe('inside');
  });
  it('says outside for a link that leaves', async () => {
    const fn = real({ '/env': '/env', '/env/link': '/etc/passwd' });
    expect(await checkInside('/env', '/env/link', fn, path.posix)).toBe('outside');
  });
  it('says missing when realpath throws', async () => {
    const fn = real({ '/env': '/env' });
    expect(await checkInside('/env', '/env/gone', fn, path.posix)).toBe('missing');
    expect(await checkInside('/nope', '/env', fn, path.posix)).toBe('missing');
  });
});

describe('resolveInside', () => {
  it('returns the real path when inside', async () => {
    const fn = (p: string): Promise<string> =>
      Promise.resolve(p === '/env/link' ? '/env/real/a.txt' : p);
    expect(await resolveInside('/env', '/env/link', fn, path.posix)).toEqual({
      status: 'inside',
      realPath: '/env/real/a.txt',
    });
  });
  it('returns no path when outside or missing', async () => {
    const outside = (p: string): Promise<string> =>
      Promise.resolve(p === '/env/link' ? '/etc/passwd' : p);
    expect(await resolveInside('/env', '/env/link', outside, path.posix)).toEqual({
      status: 'outside',
    });
    const missing = (): Promise<string> => Promise.reject(new Error('ENOENT'));
    expect(await resolveInside('/env', '/env/a', missing, path.posix)).toEqual({
      status: 'missing',
    });
  });
});

describe('readRealPath', () => {
  it('reads the real path and returns the result when it did not change', async () => {
    const read: string[] = [];
    const result = await readRealPath(
      '/env/a.txt',
      (p) => {
        read.push(p);
        return Promise.resolve('content');
      },
      (p) => Promise.resolve(p),
    );
    expect(result).toBe('content');
    expect(read).toEqual(['/env/a.txt']);
  });

  it('fails when the path became a link while it was read', async () => {
    // An agent in the container swaps a folder for a link between the check and the read.
    let calls = 0;
    const realpathFn = (p: string): Promise<string> => {
      calls++;
      return Promise.resolve(calls === 1 ? '/etc/secret.txt' : p);
    };
    await expect(
      readRealPath('/env/a.txt', () => Promise.resolve('secret'), realpathFn),
    ).rejects.toBeInstanceOf(PathChangedError);
  });

  it('fails when the path is gone after the read', async () => {
    await expect(
      readRealPath(
        '/env/a.txt',
        () => Promise.resolve('x'),
        () => Promise.reject(new Error('ENOENT')),
      ),
    ).rejects.toBeInstanceOf(PathChangedError);
  });
});
