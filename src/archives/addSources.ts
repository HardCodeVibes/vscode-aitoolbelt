// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds and copies the files that the user adds to an archive. No vscode import.

import { constants, copyFile, lstat, readdir, stat } from 'node:fs/promises';
import * as path from 'node:path';

import { CanceledError } from './engine/client';
import { readFreeSpace } from './extract';
import type { AddFile } from './model';
import { ArchiveError, isDiskFull } from './reader';

export interface SourceFile {
  path: string; // in the archive
  source: string; // on the disk
}

export interface Sources {
  files: SourceFile[];
  /** Folders with nothing to add in them. All others exist through their files. */
  emptyFolders: string[];
  /** Symbolic links and special files. They are not added. */
  skipped: string[];
  /** The entries for what the user has picked. */
  picked: string[];
}

/** The files and folders with everything below. folder: the folder in the archive, or ''. */
export async function collectSources(
  sources: readonly string[],
  folder: string,
  signal?: AbortSignal,
): Promise<Sources> {
  const found: Sources = { files: [], emptyFolders: [], skipped: [], picked: [] };
  const visit = async (source: string, entry: string): Promise<boolean> => {
    if (signal?.aborted === true) {
      throw new CanceledError();
    }
    const stats = await lstat(source);
    if (stats.isFile()) {
      found.files.push({ path: entry, source });
      return true;
    }
    if (!stats.isDirectory()) {
      found.skipped.push(source);
      return false;
    }
    let isUsed = false;
    for (const name of (await readdir(source)).sort()) {
      isUsed = (await visit(path.join(source, name), entry + '/' + name)) || isUsed;
    }
    if (!isUsed) {
      found.emptyFolders.push(entry);
    }
    return true;
  };
  for (const source of sources) {
    const entry = path.posix.join(folder, path.basename(source));
    if (await visit(source, entry)) {
      found.picked.push(entry);
    }
  }
  return found;
}

export interface CopyOptions {
  signal: AbortSignal;
  onProgress?: ((percent: number) => void) | undefined;
  /** The text of the error for a file that cannot be copied. */
  failed: (source: string) => string;
}

/** Copies the files into the empty folder dir. A later change of a source then does not matter. */
export async function copySources(
  files: readonly SourceFile[],
  dir: string,
  { signal, onProgress, failed }: CopyOptions,
): Promise<AddFile[]> {
  const sizes = await Promise.all(
    files.map(({ source }) =>
      stat(source).then(
        ({ size }) => size,
        () => 0,
      ),
    ),
  );
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (total > 0 && (await readFreeSpace(dir)) < total) {
    throw new ArchiveError('noSpace');
  }
  const copies: AddFile[] = [];
  let done = 0;
  for (const [index, { path: entry, source }] of files.entries()) {
    if (signal.aborted) {
      throw new CanceledError();
    }
    const copy = path.join(dir, String(index));
    try {
      const { mtimeMs } = await stat(source);
      await copyFile(source, copy, constants.COPYFILE_EXCL);
      const { size } = await stat(copy);
      copies.push({ path: entry, copy, size, modified: mtimeMs });
    } catch (error) {
      throw isDiskFull(error)
        ? new ArchiveError('noSpace')
        : new ArchiveError('failed', failed(source));
    }
    done += sizes[index] ?? 0;
    onProgress?.(total === 0 ? 100 : Math.min(100, Math.floor((done * 100) / total)));
  }
  return copies;
}
