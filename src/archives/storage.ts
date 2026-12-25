// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Folders and backups in the global storage of the extension. No vscode import.
//
// <globalStorage>/archives/<random>/          copies of added files, unpacked tars, old content
// <globalStorage>/archive-backups/<random>.json   unsaved changes for the next start (hot exit)
//
// The backups are not in the folder that VS Code suggests: that one belongs to one workspace, and
// each window must know which work folders are still needed.

import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const MAX_BACKUP_AGE_MS = 180 * 24 * 3600 * 1000;
const BACKUP_VERSION = 1;

export interface ArchiveBackup {
  /** The folders with the copied files. */
  workDirs: string[];
  /** From ArchiveModel.toBackup. It never has a password. */
  changes: unknown;
}

function workRoot(root: string): string {
  return path.join(root, 'archives');
}

function backupRoot(root: string): string {
  return path.join(root, 'archive-backups');
}

/** A new, empty folder that only the user can open. root: the global storage. */
export async function createWorkDir(root: string): Promise<string> {
  await mkdir(workRoot(root), { recursive: true });
  return mkdtemp(path.join(workRoot(root), 'work-'));
}

/** Never fails: the next start tries again. */
export async function removeWorkDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

/** The folders are in use: their age starts again. Never fails. */
export async function touchWorkDirs(dirs: readonly string[]): Promise<void> {
  const now = new Date();
  await Promise.all(dirs.map((dir) => utimes(dir, now, now).catch(() => undefined)));
}

/**
 * Removes backups older than 180 days with their folders. VS Code has forgotten them. Not when a
 * folder is younger: then a window still uses it.
 */
export async function pruneBackups(root: string, now: number): Promise<void> {
  const isOld = async (file: string): Promise<boolean> => {
    const stats = await lstat(file).catch(() => undefined);
    return stats === undefined || now - stats.mtimeMs > MAX_BACKUP_AGE_MS;
  };
  const backups = await listBackups(root);
  const areOld = await Promise.all(
    backups.map(async ({ file, workDirs }) =>
      (await Promise.all([file, ...workDirs].map(isOld))).every(Boolean),
    ),
  );
  const kept = new Set(backups.flatMap(({ workDirs }, index) => (areOld[index] ? [] : workDirs)));
  for (const [index, { file, workDirs }] of backups.entries()) {
    if (areOld[index] === true) {
      await Promise.all(workDirs.filter((dir) => !kept.has(dir)).map(removeWorkDir));
      await removeBackup(file);
    }
  }
}

/** Removes folders older than 30 days, except those that a backup names. */
export async function pruneWorkDirs(
  root: string,
  now: number,
  keep: ReadonlySet<string>,
): Promise<void> {
  for (const name of await readdir(workRoot(root)).catch((): string[] => [])) {
    const dir = path.join(workRoot(root), name);
    const stats = await lstat(dir).catch(() => undefined);
    if (stats !== undefined && !keep.has(dir) && now - stats.mtimeMs > MAX_AGE_MS) {
      await removeWorkDir(dir);
    }
  }
}

/** Returns the path of the new backup. */
export async function writeBackup(root: string, backup: ArchiveBackup): Promise<string> {
  await mkdir(backupRoot(root), { recursive: true });
  const file = path.join(backupRoot(root), randomUUID() + '.json');
  const text = JSON.stringify({ version: BACKUP_VERSION, ...backup });
  await writeFile(file, text, { flag: 'wx', mode: 0o600 });
  return file;
}

/** Undefined when the file is missing or no backup of this version. */
export async function readBackup(root: string, file: string): Promise<ArchiveBackup | undefined> {
  if (path.dirname(path.resolve(file)) !== path.resolve(backupRoot(root))) {
    return undefined;
  }
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown> | null;
    const { version, workDirs, changes } = value ?? {};
    const isOurs = (dir: unknown): dir is string =>
      typeof dir === 'string' && path.dirname(path.resolve(dir)) === path.resolve(workRoot(root));
    return version === BACKUP_VERSION && Array.isArray(workDirs) && workDirs.every(isOurs)
      ? { workDirs, changes }
      : undefined;
  } catch {
    return undefined;
  }
}

async function listBackups(root: string): Promise<{ file: string; workDirs: string[] }[]> {
  const names = await readdir(backupRoot(root)).catch((): string[] => []);
  return Promise.all(
    names.map(async (name) => {
      const file = path.join(backupRoot(root), name);
      return { file, workDirs: (await readBackup(root, file))?.workDirs ?? [] };
    }),
  );
}

/** All work folders that a backup of any window names. */
export async function backedUpWorkDirs(root: string): Promise<Set<string>> {
  return new Set((await listBackups(root)).flatMap(({ workDirs }) => workDirs));
}

/** Removes the backups that name one of these folders. Never fails. */
export async function removeBackups(root: string, dirs: readonly string[]): Promise<void> {
  for (const { file, workDirs } of await listBackups(root)) {
    if (workDirs.some((dir) => dirs.includes(dir))) {
      await removeBackup(file);
    }
  }
}

export async function removeBackup(file: string): Promise<void> {
  await rm(file, { force: true }).catch(() => undefined);
}
