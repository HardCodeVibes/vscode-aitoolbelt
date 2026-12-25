// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { APP_ENTRY } from './manifest';
import type { AppFile } from './contentHash';

export type { AppFile } from './contentHash';

export const APP_LIMITS = { maxFiles: 5000, maxBytes: 200 * 1024 * 1024 };

export type AppFilesReason = 'tooMany' | 'tooBig' | 'link' | 'noEntry' | 'badName';

/** Callers translate the reason; the message is plain English for logs. */
export class AppFilesError extends Error {
  constructor(
    readonly reason: AppFilesReason,
    message: string,
  ) {
    super(message);
    this.name = 'AppFilesError';
  }
}

/** The O_NOFOLLOW flag of this system, or null (Windows has none). */
const NO_FOLLOW: number | null = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? null;

/**
 * Reads one file and never follows a symbolic link, also not one that replaced the file after
 * the folder was listed (a container can do that). With O_NOFOLLOW (Linux, macOS) open fails on
 * a link. Without it (`noFollow` null, Windows), lstat before and fstat after the open must name
 * the same file (dev and ino compared as bigint: numbers can lose digits).
 * `noFollow` is for tests; the default is the flag of this system.
 */
export async function readFileNoFollow(
  file: string,
  noFollow: number | null = NO_FOLLOW,
): Promise<Uint8Array> {
  const link = (): AppFilesError =>
    new AppFilesError('link', `The app contains a symbolic link: ${path.basename(file)}`);
  const before = noFollow === null ? await fs.lstat(file, { bigint: true }) : undefined;
  if (before?.isSymbolicLink() === true) {
    throw link();
  }
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, fs.constants.O_RDONLY | (noFollow ?? 0));
  } catch (error) {
    // ELOOP: the path is a symbolic link (O_NOFOLLOW).
    if ((error as { code?: unknown }).code === 'ELOOP') {
      throw link();
    }
    throw error;
  }
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) {
      throw new AppFilesError(
        'link',
        `The app contains something that is not a file: ${path.basename(file)}`,
      );
    }
    if (before && (before.dev !== stat.dev || before.ino !== stat.ino)) {
      throw link();
    }
    return new Uint8Array(await handle.readFile());
  } finally {
    await handle.close();
  }
}

/** Test hooks of readAppFiles: they run around each file read (to simulate a swap). */
export interface ReadAppFilesHooks {
  beforeRead?(file: string): Promise<void>;
  afterRead?(file: string): Promise<void>;
}

/**
 * Reads all files of an app folder (without node_modules).
 * `limits` and `hooks` are for tests; production code uses APP_LIMITS and no hooks.
 * `allowLinks: true` is only for trusted apps that the user owns: links may point outside the folder.
 * `allowLinks: false` also checks the folders: before and after each readdir and each read, the
 * real path of the folder must be the expected folder below the real app root. So a folder that
 * the container swaps for a link while the files are read is refused.
 * File names with a backslash or a NUL are refused: the hash and the bundler expect posix paths.
 */
export async function readAppFiles(
  root: string,
  options: { allowLinks: boolean },
  limits: { maxFiles?: number; maxBytes?: number } = {},
  hooks: ReadAppFilesHooks = {},
): Promise<AppFile[]> {
  const maxFiles = limits.maxFiles ?? APP_LIMITS.maxFiles;
  const maxBytes = limits.maxBytes ?? APP_LIMITS.maxBytes;
  const files: AppFile[] = [];
  const seenDirs = new Set<string>();
  let total = 0;
  // A link above the app folder is fine (the caller checked the root); below it, none.
  const realRoot = await fs.realpath(root);

  /** Without allowLinks: the folder must still be the expected real folder. */
  const checkFolder = async (dir: string, rel: string): Promise<void> => {
    if (options.allowLinks) {
      return;
    }
    const expected = rel === '' ? realRoot : path.join(realRoot, ...rel.split('/'));
    if ((await fs.realpath(dir)) !== expected) {
      throw new AppFilesError(
        'link',
        `The app contains a symbolic link: ${rel === '' ? '.' : rel} is not the expected folder.`,
      );
    }
  };

  const walk = async (dir: string, rel: string): Promise<void> => {
    const real = await fs.realpath(dir);
    if (seenDirs.has(real)) {
      return;
    }
    seenDirs.add(real);
    await checkFolder(dir, rel);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    await checkFolder(dir, rel);
    for (const entry of entries) {
      if (entry.name === 'node_modules') {
        continue;
      }
      if (entry.name.includes('\\') || entry.name.includes('\0')) {
        throw new AppFilesError(
          'badName',
          `The app has a file name with a backslash or a NUL character: ${JSON.stringify(entry.name)}`,
        );
      }
      const full = path.join(dir, entry.name);
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        if (!options.allowLinks) {
          throw new AppFilesError('link', `The app contains a symbolic link: ${relPath}`);
        }
        let target: Stats;
        try {
          target = await fs.stat(full);
        } catch (error) {
          // A link to a file that does not exist: say so clearly instead of a raw ENOENT.
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            throw new AppFilesError(
              'link',
              `The app contains a symbolic link to a missing file: ${relPath}`,
            );
          }
          throw error;
        }
        isDir = target.isDirectory();
        isFile = target.isFile();
      }
      if (isDir) {
        await walk(full, relPath);
      } else if (isFile) {
        if (files.length >= maxFiles) {
          throw new AppFilesError('tooMany', `The app has more than ${String(maxFiles)} files.`);
        }
        // Check the size before the read, so a huge file is never read into memory.
        const size = (await fs.stat(full)).size;
        if (total + size > maxBytes) {
          throw new AppFilesError('tooBig', `The app is bigger than ${String(maxBytes)} bytes.`);
        }
        // Without allowLinks the read must not follow a link that appeared after readdir.
        await hooks.beforeRead?.(full);
        await checkFolder(dir, rel);
        const data = options.allowLinks
          ? new Uint8Array(await fs.readFile(full))
          : await readFileNoFollow(full);
        await hooks.afterRead?.(full);
        await checkFolder(dir, rel);
        // Count what was read: the file can change between stat and read.
        total += data.byteLength;
        if (total > maxBytes) {
          throw new AppFilesError('tooBig', `The app is bigger than ${String(maxBytes)} bytes.`);
        }
        files.push({ path: relPath, bytes: data });
      }
    }
  };

  await walk(root, '');
  if (!files.some((file) => file.path === APP_ENTRY)) {
    throw new AppFilesError('noEntry', `The app has no ${APP_ENTRY} file.`);
  }
  return files;
}
