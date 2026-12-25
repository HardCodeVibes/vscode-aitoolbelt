// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readAiApp } from '../src/apps/aiAppZip';
import type { AppFile } from '../src/apps/contentHash';
import {
  AppExistsError,
  SaveAppError,
  agentSaveLocation,
  filesToSave,
  npmSafeName,
  saveApp,
} from '../src/apps/saveApp';

const encoder = new TextEncoder();

function appFile(p: string, text: string): AppFile {
  return { path: p, bytes: encoder.encode(text) };
}

const FILES: AppFile[] = [
  appFile('view.tsx', 'export default function View() { return null; }'),
  appFile('.manifest', '{ displayName: "My App" }'),
  appFile('lib/util.ts', 'export const x = 1;'),
  appFile('package.json', '{ "private": true }'),
  appFile('node_modules/left-pad/index.js', 'module.exports = 1;'),
  appFile('lib/node_modules/x/index.js', 'module.exports = 2;'),
];

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt save '));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function listFiles(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .sort();
}

describe('saveApp', () => {
  it('saveApp never writes node_modules', async () => {
    const result = await saveApp(FILES, { form: 'folder', dir, root: dir, name: 'my-app' });
    const saved = result.path;
    expect(saved).toBe(path.join(dir, 'my-app'));
    expect(result.addedPackageJson).toBe(false);
    expect(result.files.map((file) => file.path).sort()).toEqual([
      '.manifest',
      'lib/util.ts',
      'package.json',
      'view.tsx',
    ]);
    expect(await listFiles(saved)).toEqual([
      '.manifest',
      'lib/util.ts',
      'package.json',
      'view.tsx',
    ]);
    expect(await fs.readFile(path.join(saved, 'lib', 'util.ts'), 'utf8')).toBe(
      'export const x = 1;',
    );
    // No temp folder stays behind.
    expect(await fs.readdir(dir)).toEqual(['my-app']);
  });

  it('saveApp as .ai-app round-trips with readAiApp', async () => {
    const saved = (await saveApp(FILES, { form: 'aiApp', dir, root: dir, name: 'my-app' })).path;
    expect(saved).toBe(path.join(dir, 'my-app.ai-app'));
    const result = readAiApp(new Uint8Array(await fs.readFile(saved)));
    if (!result.ok) {
      throw new Error(result.error);
    }
    const read = result.files
      .map((file) => [file.path, new TextDecoder().decode(file.bytes)])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(read).toEqual([
      ['.manifest', '{ displayName: "My App" }'],
      ['lib/util.ts', 'export const x = 1;'],
      ['package.json', '{ "private": true }'],
      ['view.tsx', 'export default function View() { return null; }'],
    ]);
    expect(await fs.readdir(dir)).toEqual(['my-app.ai-app']);
  });

  it('saveApp refuses to overwrite', async () => {
    await fs.mkdir(path.join(dir, 'my-app'));
    await fs.writeFile(path.join(dir, 'my-app', 'old.txt'), 'old');
    await fs.writeFile(path.join(dir, 'my-app.ai-app'), 'old');
    await expect(
      saveApp(FILES, { form: 'folder', dir, root: dir, name: 'my-app' }),
    ).rejects.toBeInstanceOf(AppExistsError);
    await expect(
      saveApp(FILES, { form: 'aiApp', dir, root: dir, name: 'my-app' }),
    ).rejects.toBeInstanceOf(AppExistsError);
    expect(await fs.readFile(path.join(dir, 'my-app', 'old.txt'), 'utf8')).toBe('old');
    expect(await fs.readFile(path.join(dir, 'my-app.ai-app'), 'utf8')).toBe('old');
  });

  it('replaces an existing app only with replace: true', async () => {
    await fs.mkdir(path.join(dir, 'my-app'));
    await fs.writeFile(path.join(dir, 'my-app', 'old.txt'), 'old');
    await fs.writeFile(path.join(dir, 'my-app.ai-app'), 'old');
    const folder = (
      await saveApp(FILES, { form: 'folder', dir, root: dir, name: 'my-app' }, { replace: true })
    ).path;
    expect(await listFiles(folder)).toEqual([
      '.manifest',
      'lib/util.ts',
      'package.json',
      'view.tsx',
    ]);
    const zip = (
      await saveApp(FILES, { form: 'aiApp', dir, root: dir, name: 'my-app' }, { replace: true })
    ).path;
    expect(readAiApp(new Uint8Array(await fs.readFile(zip))).ok).toBe(true);
    expect((await fs.readdir(dir)).sort()).toEqual(['my-app', 'my-app.ai-app']);
  });

  // A junction needs no admin rights on Windows. Node.js shows it as a symbolic link.
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  it('never replaces or follows a symbolic link at the target', async () => {
    const outside = path.join(dir, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'keep.txt'), 'keep');
    const base = path.join(dir, 'base');
    await fs.mkdir(base);
    await fs.symlink(outside, path.join(base, 'my-app'), linkType);
    await expect(
      saveApp(FILES, { form: 'folder', dir: base, root: dir, name: 'my-app' }, { replace: true }),
    ).rejects.toThrow(/symbolic link/);
    expect(await fs.readdir(outside)).toEqual(['keep.txt']);
    expect((await fs.lstat(path.join(base, 'my-app'))).isSymbolicLink()).toBe(true);
    expect(await fs.readdir(base)).toEqual(['my-app']);
  });

  it('refuses a folder that is a symbolic link', async () => {
    const outside = path.join(dir, 'outside');
    await fs.mkdir(outside);
    const link = path.join(dir, 'apps');
    await fs.symlink(outside, link, linkType);
    for (const form of ['folder', 'aiApp'] as const) {
      await expect(saveApp(FILES, { form, dir: link, root: dir, name: 'my-app' })).rejects.toThrow(
        /symbolic link/,
      );
    }
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('adds a minimal package.json to an .ai-app without one', async () => {
    const files = FILES.filter((file) => file.path !== 'package.json');
    const result = await saveApp(files, { form: 'aiApp', dir, root: dir, name: 'My App' });
    expect(result.addedPackageJson).toBe(true);
    const read = readAiApp(new Uint8Array(await fs.readFile(result.path)));
    if (!read.ok) {
      throw new Error(read.error);
    }
    const packageJson = read.files.find((file) => file.path === 'package.json');
    expect(JSON.parse(new TextDecoder().decode(packageJson?.bytes))).toEqual({
      name: 'my-app',
      private: true,
    });
    // The returned files are exactly the saved ones (the approval uses them).
    const byPath = (a: AppFile, b: AppFile) => (a.path < b.path ? -1 : 1);
    expect([...read.files].sort(byPath)).toEqual([...result.files].sort(byPath));
  });

  it('adds no package.json to a folder', async () => {
    const files = FILES.filter((file) => file.path !== 'package.json');
    const result = await saveApp(files, { form: 'folder', dir, root: dir, name: 'my-app' });
    expect(result.addedPackageJson).toBe(false);
    expect(await listFiles(result.path)).toEqual(['.manifest', 'lib/util.ts', 'view.tsx']);
  });

  it('refuses names that are not one plain folder name', async () => {
    for (const name of ['', '.', '..', 'a/b', 'a\\b']) {
      await expect(saveApp(FILES, { form: 'folder', dir, root: dir, name })).rejects.toMatchObject({
        code: 'badName',
      });
    }
  });

  /** <dir>/env/workspace/.aitools/apps and <dir>/outside/apps/my-app/keep.txt */
  async function environmentWithOutside(): Promise<{ env: string; apps: string; outside: string }> {
    const env = path.join(dir, 'env');
    const apps = path.join(env, 'workspace', '.aitools', 'apps');
    await fs.mkdir(apps, { recursive: true });
    const outside = path.join(dir, 'outside');
    await fs.mkdir(path.join(outside, 'apps', 'my-app'), { recursive: true });
    await fs.writeFile(path.join(outside, 'apps', 'my-app', 'keep.txt'), 'keep');
    return { env, apps, outside };
  }

  async function swapForLink(folder: string, to: string): Promise<void> {
    await fs.rm(folder, { recursive: true, force: true });
    await fs.symlink(to, folder, linkType);
  }

  it('refuses a link in the folder chain below the root (swapped after the pick)', async () => {
    const { env, apps, outside } = await environmentWithOutside();
    // The agent turns workspace/.aitools into a link while the Replace question is open.
    await swapForLink(path.join(env, 'workspace', '.aitools'), outside);
    const error: unknown = await saveApp(
      FILES,
      { form: 'folder', dir: apps, root: env, name: 'my-app' },
      { replace: true },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveAppError);
    expect((error as SaveAppError).code).toBe('link');
    expect(await fs.readdir(path.join(outside, 'apps', 'my-app'))).toEqual(['keep.txt']);
    expect(await fs.readdir(path.join(outside, 'apps'))).toEqual(['my-app']);
  });

  it('checks the chain again right before the old app is replaced', async () => {
    const { env, apps, outside } = await environmentWithOutside();
    await fs.mkdir(path.join(apps, 'my-app'));
    await fs.writeFile(path.join(apps, 'my-app', 'old.txt'), 'old');
    const error: unknown = await saveApp(
      FILES,
      { form: 'folder', dir: apps, root: env, name: 'my-app' },
      { replace: true },
      {
        beforeCommit: () => swapForLink(path.join(env, 'workspace', '.aitools'), outside),
      },
    ).catch((e: unknown) => e);
    expect((error as SaveAppError).code).toBe('link');
    expect(await fs.readdir(path.join(outside, 'apps'))).toEqual(['my-app']);
    expect(await fs.readdir(path.join(outside, 'apps', 'my-app'))).toEqual(['keep.txt']);
  });

  it('refuses a folder outside of the root', async () => {
    const other = path.join(dir, 'other');
    await fs.mkdir(other);
    const root = path.join(dir, 'root');
    await fs.mkdir(root);
    await expect(
      saveApp(FILES, { form: 'folder', dir: other, root, name: 'my-app' }),
    ).rejects.toMatchObject({ code: 'outsideRoot' });
    expect(await fs.readdir(other)).toEqual([]);
  });

  it('keeps the old app when the replace fails', async () => {
    await fs.mkdir(path.join(dir, 'my-app'));
    await fs.writeFile(path.join(dir, 'my-app', 'old.txt'), 'old');
    const error: unknown = await saveApp(
      FILES,
      { form: 'folder', dir, root: dir, name: 'my-app' },
      { replace: true },
      {
        afterMoveOld: () => Promise.reject(new Error('disk full')),
      },
    ).catch((e: unknown) => e);
    expect((error as Error).message).toBe('disk full');
    expect(await fs.readdir(dir)).toEqual(['my-app']);
    expect(await fs.readFile(path.join(dir, 'my-app', 'old.txt'), 'utf8')).toBe('old');
  });

  it('names the hidden path of the old app when it cannot be moved back', async () => {
    await fs.mkdir(path.join(dir, 'my-app'));
    await fs.writeFile(path.join(dir, 'my-app', 'old.txt'), 'old');
    const error: unknown = await saveApp(
      FILES,
      { form: 'folder', dir, root: dir, name: 'my-app' },
      { replace: true },
      {
        // Something takes the place of the app: the new app and the old app cannot move in.
        afterMoveOld: async () => {
          await fs.mkdir(path.join(dir, 'my-app'));
          await fs.writeFile(path.join(dir, 'my-app', 'other.txt'), 'other');
          throw new Error('disk full');
        },
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SaveAppError);
    const saveError = error as SaveAppError;
    expect(saveError.code).toBe('restoreFailed');
    expect(path.dirname(saveError.target)).toBe(dir);
    expect(path.basename(saveError.target)).toMatch(/^\.my-app\.aitoolbelt-old-/);
    expect(saveError.message).toContain(saveError.target);
    expect(await fs.readFile(path.join(saveError.target, 'old.txt'), 'utf8')).toBe('old');
  });

  it('refuses file paths outside of the app', async () => {
    await expect(
      saveApp([appFile('../evil.txt', 'x')], { form: 'folder', dir, root: dir, name: 'my-app' }),
    ).rejects.toThrow(/outside/);
    expect(await fs.readdir(dir)).toEqual([]);
  });
});

describe('filesToSave', () => {
  it('keeps an own package.json', () => {
    const result = filesToSave(FILES, 'aiApp', 'my-app');
    expect(result.addedPackageJson).toBe(false);
    expect(result.files.filter((file) => file.path === 'package.json')).toHaveLength(1);
  });
});

describe('npmSafeName', () => {
  it('makes names that npm accepts', () => {
    expect(npmSafeName('my-app')).toBe('my-app');
    expect(npmSafeName('My Cool App!')).toBe('my-cool-app-');
    expect(npmSafeName('.hidden')).toBe('hidden');
    expect(npmSafeName('___')).toBe('ai-app');
    expect(npmSafeName('x'.repeat(300))).toHaveLength(214);
  });
});

describe('agentSaveLocation', () => {
  it('gives the container path below <environment>/workspace', () => {
    expect(agentSaveLocation('/env/workspace/.aitools/apps/my-app', '/env')).toBe(
      '/workspace/.aitools/apps/my-app',
    );
    expect(
      agentSaveLocation(
        'C:\\Users\\Ana Maria\\env\\workspace\\.aitools\\.my\\apps\\my app.ai-app',
        'C:\\Users\\Ana Maria\\env',
        path.win32,
      ),
    ).toBe('/workspace/.aitools/.my/apps/my app.ai-app');
  });

  it('gives undefined for places outside the container', () => {
    expect(agentSaveLocation('/home/ana/.aitools/apps/my-app', '/env')).toBeUndefined();
    expect(agentSaveLocation('/env/other/my-app', '/env')).toBeUndefined();
    expect(agentSaveLocation('/env/workspace-old/my-app', '/env')).toBeUndefined();
  });
});
