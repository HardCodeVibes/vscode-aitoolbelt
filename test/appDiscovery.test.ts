// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  APP_FOLDERS_LIMIT,
  FILE_TYPE,
  classifyAppEntry,
  planLocalFolder,
  toAppEntryParts,
  appFolderPaths,
  baseFolders,
  isBelowEnvironmentWorkspace,
  localFolderParts,
  safeFolderParts,
  sharedFolderParts,
} from '../src/apps/discovery';

describe('baseFolders', () => {
  it('gives the user folder first', () => {
    const result = baseFolders(
      '/home/ana',
      [{ path: '/work/repo', isEnvironment: false }],
      path.posix,
    );
    expect(result[0]).toEqual({ source: 'user', path: '/home/ana/.aitools/apps' });
  });

  it('gives team and local below the folder for a normal folder', () => {
    expect(
      baseFolders('/home/ana', [{ path: '/work/repo', isEnvironment: false }], path.posix),
    ).toEqual([
      { source: 'user', path: '/home/ana/.aitools/apps' },
      { source: 'team', path: '/work/repo/.aitools/apps' },
      { source: 'local', path: '/work/repo/.aitools/.my/apps' },
    ]);
  });

  it('gives folders below workspace/ for an environment folder', () => {
    expect(
      baseFolders('/home/ana', [{ path: '/work/env', isEnvironment: true }], path.posix),
    ).toEqual([
      { source: 'user', path: '/home/ana/.aitools/apps' },
      { source: 'team', path: '/work/env/workspace/.aitools/apps' },
      { source: 'local', path: '/work/env/workspace/.aitools/.my/apps' },
    ]);
  });

  it('handles several folders and Windows paths', () => {
    const result = baseFolders(
      'C:\\Users\\Ana Maria',
      [
        { path: 'C:\\code\\a', isEnvironment: false },
        { path: 'C:\\code\\env', isEnvironment: true },
      ],
      path.win32,
    );
    expect(result.map((entry) => entry.path)).toEqual([
      'C:\\Users\\Ana Maria\\.aitools\\apps',
      'C:\\code\\a\\.aitools\\apps',
      'C:\\code\\a\\.aitools\\.my\\apps',
      'C:\\code\\env\\workspace\\.aitools\\apps',
      'C:\\code\\env\\workspace\\.aitools\\.my\\apps',
    ]);
  });
});

describe('isBelowEnvironmentWorkspace', () => {
  const composeFiles = new Set(['/work/env/docker-compose.yaml']);
  const isFile = (file: string): Promise<boolean> => Promise.resolve(composeFiles.has(file));

  it('is true below <env>/workspace when <env>/docker-compose.yaml is a file', async () => {
    expect(
      await isBelowEnvironmentWorkspace('/work/env/workspace/.aitools/apps/x', isFile, path.posix),
    ).toBe(true);
    expect(await isBelowEnvironmentWorkspace('/work/env/workspace/x', isFile, path.posix)).toBe(
      true,
    );
    expect(
      await isBelowEnvironmentWorkspace('/work/env/workspace/a/workspace/x', isFile, path.posix),
    ).toBe(true);
  });

  it('is false for the workspace folder itself and for other folders', async () => {
    expect(await isBelowEnvironmentWorkspace('/work/env/workspace', isFile, path.posix)).toBe(
      false,
    );
    expect(await isBelowEnvironmentWorkspace('/work/env/Dockerfile', isFile, path.posix)).toBe(
      false,
    );
    expect(
      await isBelowEnvironmentWorkspace('/work/env/workspace-other/x', isFile, path.posix),
    ).toBe(false);
    expect(await isBelowEnvironmentWorkspace('/home/ana/.aitools/apps/x', isFile, path.posix)).toBe(
      false,
    );
    // No docker-compose.yaml next to this workspace folder.
    expect(await isBelowEnvironmentWorkspace('/work/other/workspace/x', isFile, path.posix)).toBe(
      false,
    );
  });

  it('works with Windows paths and ignores the letter case of workspace', async () => {
    const winFile = (file: string): Promise<boolean> =>
      Promise.resolve(file === 'C:\\Code\\Env\\docker-compose.yaml');
    expect(
      await isBelowEnvironmentWorkspace('C:\\Code\\Env\\Workspace\\apps\\x', winFile, path.win32),
    ).toBe(true);
    expect(
      await isBelowEnvironmentWorkspace('D:\\Code\\Env\\workspace\\x', winFile, path.win32),
    ).toBe(false);
  });
});

describe('localFolderParts', () => {
  it('splits a normal local folder', () => {
    expect(localFolderParts('/work/repo/.aitools/.my/apps')).toEqual({
      root: '/work/repo',
      parts: ['.aitools', '.my', 'apps'],
    });
  });

  it('includes workspace for an environment', () => {
    expect(localFolderParts('/work/env/workspace/.aitools/.my/apps')).toEqual({
      root: '/work/env',
      parts: ['workspace', '.aitools', '.my', 'apps'],
    });
  });

  it('works with Windows paths', () => {
    expect(localFolderParts('C:\\code\\env\\workspace\\.aitools\\.my\\apps', path.win32)).toEqual({
      root: 'C:\\code\\env',
      parts: ['workspace', '.aitools', '.my', 'apps'],
    });
  });

  it('returns undefined for other folders', () => {
    expect(localFolderParts('/work/repo/.aitools/apps')).toBeUndefined();
  });
});

describe('sharedFolderParts and safeFolderParts', () => {
  it('splits a team folder of an environment down from the environment folder', () => {
    expect(sharedFolderParts('/work/env/workspace/.aitools/apps')).toEqual({
      root: '/work/env',
      parts: ['workspace', '.aitools', 'apps'],
    });
  });

  it('splits a team folder of a normal folder and the user folder', () => {
    expect(sharedFolderParts('/work/repo/.aitools/apps')).toEqual({
      root: '/work/repo',
      parts: ['.aitools', 'apps'],
    });
    expect(safeFolderParts({ source: 'user', path: '/home/ana/.aitools/apps' })).toEqual({
      root: '/home/ana',
      parts: ['.aitools', 'apps'],
    });
  });

  it('works with Windows paths', () => {
    expect(
      safeFolderParts(
        { source: 'team', path: 'C:\\Users\\Ana Maria\\env\\workspace\\.aitools\\apps' },
        path.win32,
      ),
    ).toEqual({ root: 'C:\\Users\\Ana Maria\\env', parts: ['workspace', '.aitools', 'apps'] });
  });

  it('uses the local split for local folders', () => {
    expect(
      safeFolderParts({ source: 'local', path: '/work/env/workspace/.aitools/.my/apps' }),
    ).toEqual({
      root: '/work/env',
      parts: ['workspace', '.aitools', '.my', 'apps'],
    });
  });

  it('returns undefined for other folders', () => {
    expect(safeFolderParts({ source: 'other', path: '/x/.aitools/apps' })).toBeUndefined();
    expect(safeFolderParts({ source: 'team', path: '/x/apps' })).toBeUndefined();
    expect(safeFolderParts({ source: 'team', path: '/x/.aitools/.my/apps' })).toBeUndefined();
  });
});

describe('appFolderPaths', () => {
  it('gives the unique folders of view.tsx files, sorted', () => {
    expect(appFolderPaths(['/b/x/view.tsx', '/a/view.tsx', '/b/x/view.tsx'])).toEqual([
      '/a',
      '/b/x',
    ]);
  });

  it('works with Windows paths', () => {
    expect(appFolderPaths(['C:\\a b\\app\\view.tsx'], path.win32)).toEqual(['C:\\a b\\app']);
  });

  it('keeps at most the limit', () => {
    const files = Array.from(
      { length: APP_FOLDERS_LIMIT + 5 },
      (_unused, n) => `/a/${String(n)}/view.tsx`,
    );
    expect(appFolderPaths(files)).toHaveLength(APP_FOLDERS_LIMIT);
  });
});

describe('baseFolders duplicates', () => {
  it('removes duplicate paths and keeps the first', () => {
    const result = baseFolders('/home/ana', [
      { path: '/work/repo', isEnvironment: false },
      { path: '/work/repo', isEnvironment: false },
    ]);
    expect(result).toHaveLength(3);
  });

  it('ignores the letter case on Windows only', () => {
    const folders = [
      { path: 'C:\\Code\\A', isEnvironment: false },
      { path: 'c:\\code\\a', isEnvironment: false },
    ];
    expect(baseFolders('C:\\Users\\x', folders, path.win32)).toHaveLength(3);
    expect(
      baseFolders(
        '/home/x',
        [
          { path: '/Code/A', isEnvironment: false },
          { path: '/code/a', isEnvironment: false },
        ],
        path.posix,
      ),
    ).toHaveLength(5);
  });
});

describe('classifyAppEntry', () => {
  it('accepts a folder with view.tsx', () => {
    expect(classifyAppEntry('my', FILE_TYPE.directory, ['view.tsx', 'x'])).toBe('folderApp');
  });

  it('accepts a link to a folder with view.tsx', () => {
    expect(classifyAppEntry('my', FILE_TYPE.directory | FILE_TYPE.symbolicLink, ['view.tsx'])).toBe(
      'folderApp',
    );
  });

  it('skips a folder without view.tsx', () => {
    expect(classifyAppEntry('my', FILE_TYPE.directory, ['index.tsx'])).toBe('skip');
  });

  it('accepts .ai-app files in any letter case', () => {
    expect(classifyAppEntry('a.ai-app', FILE_TYPE.file)).toBe('aiApp');
    expect(classifyAppEntry('a.AI-APP', FILE_TYPE.file)).toBe('aiApp');
  });

  it('skips other files', () => {
    expect(classifyAppEntry('a.zip', FILE_TYPE.file)).toBe('skip');
    expect(classifyAppEntry('a.ai-app', FILE_TYPE.directory, [])).toBe('skip');
  });
});

describe('planLocalFolder', () => {
  const dir = FILE_TYPE.directory;
  it('lists the missing folders', () => {
    expect(
      planLocalFolder([
        { name: '.aitools', type: dir },
        { name: '.my', type: undefined },
        { name: 'apps', type: undefined },
      ]),
    ).toEqual({ create: ['.my', 'apps'] });
  });

  it('creates nothing when all exist', () => {
    expect(planLocalFolder([{ name: 'apps', type: dir }])).toEqual({ create: [] });
  });

  it('refuses a symbolic link', () => {
    const plan = planLocalFolder([
      { name: 'workspace', type: dir | FILE_TYPE.symbolicLink },
      { name: '.aitools', type: undefined },
    ]);
    expect(plan).toEqual({
      error: expect.stringContaining('workspace') as string,
      reason: 'link',
      name: 'workspace',
    });
    expect('error' in plan && plan.error).toContain('symbolic link');
  });

  it('refuses a file', () => {
    const plan = planLocalFolder([{ name: '.my', type: FILE_TYPE.file }]);
    expect('error' in plan && plan.error).toContain('not a folder');
    expect('reason' in plan && plan.reason).toBe('notFolder');
  });
});

describe('toAppEntryParts', () => {
  it('reads the manifest and picks the icon', () => {
    expect(toAppEntryParts('{ displayName: "X" }', ['view.tsx', 'icon.png', 'icon.svg'])).toEqual({
      manifest: { displayName: 'X' },
      icon: 'icon.svg',
    });
  });

  it('works without a manifest', () => {
    expect(toAppEntryParts(undefined, [])).toEqual({ manifest: {} });
  });

  it('gives a problem for an invalid manifest', () => {
    const parts = toAppEntryParts('{ version: "x" }', ['icon.png']);
    expect(parts.manifest).toEqual({});
    expect(parts.problem).toContain('version');
    expect(parts.icon).toBe('icon.png');
  });
});
