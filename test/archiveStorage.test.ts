// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  backedUpWorkDirs,
  createWorkDir,
  pruneBackups,
  pruneWorkDirs,
  readBackup,
  removeBackups,
  touchWorkDirs,
  writeBackup,
} from '../src/archives/storage';
import { tempDir } from './helpers/sevenZip';

const DAY = 24 * 3600 * 1000;

async function oldWorkDir(root: string, days: number): Promise<string> {
  const dir = await createWorkDir(root);
  await writeFile(path.join(dir, 'copy'), 'x');
  const time = (Date.now() - days * DAY) / 1000;
  await utimes(dir, time, time);
  return dir;
}

describe('work folders', () => {
  it('removes old folders, and keeps new ones and those of a backup', async () => {
    const root = await tempDir();
    const old = await oldWorkDir(root, 31);
    const fresh = await oldWorkDir(root, 29);
    const used = await oldWorkDir(root, 400);
    await writeBackup(root, { workDirs: [used], changes: {} });
    await pruneWorkDirs(root, Date.now(), await backedUpWorkDirs(root));
    const names = await readdir(path.join(root, 'archives'));
    expect(names.sort()).toEqual([fresh, used].map((dir) => path.basename(dir)).sort());
    expect(names).not.toContain(path.basename(old));
  });

  it('does nothing without a storage folder', async () => {
    const root = path.join(await tempDir(), 'missing');
    await pruneWorkDirs(root, Date.now(), await backedUpWorkDirs(root));
    await removeBackups(root, ['x']);
    await expect(readdir(root)).rejects.toThrow('ENOENT');
  });
});

describe('old backups', () => {
  it('go after 180 days with their folders, but not when a folder is in use', async () => {
    const root = await tempDir();
    const days = (count: number): Date => new Date(Date.now() - count * 24 * 3600 * 1000);
    const dirs = [];
    for (const [backupAge, dirAge] of [
      [181, 181],
      [181, 1],
      [179, 181],
    ] as const) {
      const dir = await createWorkDir(root);
      const file = await writeBackup(root, { workDirs: [dir], changes: {} });
      await utimes(file, days(backupAge), days(backupAge));
      await utimes(dir, days(dirAge), days(dirAge));
      dirs.push(path.basename(dir));
    }
    await pruneBackups(root, Date.now());
    await pruneWorkDirs(root, Date.now(), await backedUpWorkDirs(root));
    expect(await readdir(path.join(root, 'archive-backups'))).toHaveLength(2);
    expect((await readdir(path.join(root, 'archives'))).sort()).toEqual(dirs.slice(1).sort());
  });

  it('do not take the folder of a tab that is open for a long time', async () => {
    const root = await tempDir();
    const dir = await createWorkDir(root);
    await utimes(dir, new Date(0), new Date(0));
    await touchWorkDirs([dir, path.join(root, 'missing')]);
    await pruneWorkDirs(root, Date.now(), new Set());
    expect(await readdir(path.join(root, 'archives'))).toEqual([path.basename(dir)]);
  });
});

describe('backups', () => {
  it('reads what it wrote, and removes the backups of a folder', async () => {
    const root = await tempDir();
    const [a, b] = [await createWorkDir(root), await createWorkDir(root)];
    const first = await writeBackup(root, { workDirs: [a], changes: { n: 1 } });
    await writeBackup(root, { workDirs: [a, b], changes: { n: 2 } });
    const other = await writeBackup(root, { workDirs: [b], changes: { n: 3 } });
    expect(await readBackup(root, first)).toEqual({ workDirs: [a], changes: { n: 1 } });
    await removeBackups(root, [a]);
    expect(await readBackup(root, first)).toBeUndefined();
    expect(await readdir(path.dirname(other))).toEqual([path.basename(other)]);
  });

  it('refuses files and folders of another place, and broken files', async () => {
    const root = await tempDir();
    const outside = await writeBackup(root, { workDirs: [root], changes: {} });
    expect(await readBackup(root, outside)).toBeUndefined();
    const text = await readFile(outside, 'utf8');
    const elsewhere = path.join(root, 'backup.json');
    await writeFile(elsewhere, text.replace(JSON.stringify(root), '""'));
    expect(await readBackup(root, elsewhere)).toBeUndefined();
    await mkdir(path.join(root, 'archive-backups'), { recursive: true });
    for (const broken of ['', 'null', '[]', '{"version":2,"workDirs":[]}']) {
      const file = path.join(root, 'archive-backups', 'broken.json');
      await writeFile(file, broken);
      expect(await readBackup(root, file)).toBeUndefined();
    }
  });
});
