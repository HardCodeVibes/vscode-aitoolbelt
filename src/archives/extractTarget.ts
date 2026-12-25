// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The last step of extract: puts files, folders and links into the target folder. No vscode import.
// The disk can have links and mounts that lead out of the target, so only real paths are used.
// A problem with one entry skips this entry. Only a full disk stops the rest.

import { randomUUID } from 'node:crypto';
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
} from 'node:fs/promises';
import * as path from 'node:path';

import { CanceledError } from './engine/client';
import type { PlannedEntry, PlannedFile, PlannedLink, SkipReason } from './extractPlan';
import { isDiskFull } from './reader';
import { linkIsInside } from './safePaths';

export type AskForConflicts = (
  paths: readonly string[],
) => Promise<'overwrite' | 'skip' | 'cancel'>;

/** A file of the user that could not go back to its place. It must not be deleted. */
export interface KeptFile {
  path: string; // of the entry that took its place
  file: string;
}

interface CreatedLink {
  entry: PlannedLink;
  folder: string;
  file: string;
  /** The file of the user that was here before. */
  old?: string;
}

/** More links in a row are refused by every system. */
const MAX_LINK_STEPS = 64;

export function errorCode(error: unknown): unknown {
  return (error as { code?: unknown } | undefined)?.code;
}

/** Gives undefined when there is nothing at this path. */
export async function orMissing<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(String(errorCode(error)))) {
      return undefined;
    }
    throw error;
  }
}

/** Tells if two paths are the same file. Some network drives do not know it. */
export function fileId({ dev, ino }: { dev: bigint; ino: bigint }): string | undefined {
  return ino === 0n ? undefined : `${dev}:${ino}`;
}

export function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

type FolderProblem = 'outside' | 'exists';

/** The folders below the target. Only real paths are used, so no link can lead out of it. */
export class TargetFolders {
  private readonly known = new Map<string, string>();

  constructor(readonly root: string) {}

  /** The real path of a folder, why it cannot be used, or undefined when it does not exist. */
  async find(
    folder: string,
    create: boolean,
  ): Promise<{ real: string } | { problem: FolderProblem } | undefined> {
    let real = this.root;
    let current = '';
    for (const name of folder === '' ? [] : folder.split('/')) {
      current = path.posix.join(current, name);
      const known = this.known.get(current);
      if (known !== undefined) {
        real = known;
        continue;
      }
      const next = path.join(real, name);
      if ((await orMissing(lstat(next))) === undefined) {
        if (!create) {
          return undefined;
        }
        await mkdir(next);
      }
      const found = await orMissing(realpath(next));
      if (found === undefined || !isInside(this.root, found)) {
        return { problem: 'outside' };
      }
      if (!(await stat(found)).isDirectory()) {
        return { problem: 'exists' };
      }
      this.known.set(current, found);
      real = found;
    }
    return { real };
  }
}

function splitTarget(target: string): { folder: string; name: string } {
  return { folder: path.posix.dirname('/' + target).slice(1), name: path.posix.basename(target) };
}

/**
 * Does this path stay in root, also with all links on the way? Its end can be missing, and then
 * realpath gives no answer. "folder" is a real path.
 */
async function leadsInside(root: string, folder: string, target: string): Promise<boolean> {
  let real = folder;
  const waiting = target.split('/').reverse();
  let links = 0;
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    const next = path.join(real, name);
    if ((await orMissing(lstat(next)))?.isSymbolicLink() !== true) {
      real = next;
      continue;
    }
    links += 1;
    if (links > MAX_LINK_STEPS) {
      return true; // a circle leads nowhere
    }
    const nextTarget = await readlink(next);
    real = path.isAbsolute(nextTarget) ? path.parse(nextTarget).root : real;
    waiting.push(...nextTarget.split('/').reverse());
  }
  return isInside(root, real);
}

/**
 * A rename that also works when a folder in the target is on another drive. Then "from" stays, so
 * no content is lost.
 */
async function moveTo(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
    return;
  } catch (error) {
    if (errorCode(error) !== 'EXDEV') {
      throw error;
    }
  }
  const copy = path.join(path.dirname(to), '.aitoolbelt-extract-' + randomUUID());
  try {
    const stats = await lstat(from);
    if (stats.isSymbolicLink()) {
      await symlink(await readlink(from), copy);
    } else if (!stats.isFile()) {
      throw new Error('Only files and links can go to another drive.');
    } else {
      await copyFile(from, copy, constants.COPYFILE_EXCL);
      await utimes(copy, stats.atime, stats.mtime);
    }
    await rename(copy, to);
  } catch (error) {
    await rm(copy, { force: true });
    throw error;
  }
}

/** Moves files and links to their places in the target folder. */
export class Mover {
  /** Files that this run has written. */
  private readonly written = new Set<string>();
  private readonly createdLinks: CreatedLink[] = [];
  private oldFiles = 0;
  /** Existing files that the user agreed to replace. */
  private replace = new Set<PlannedEntry>();
  moved = 0;
  readonly kept: KeptFile[] = [];

  constructor(
    private readonly folders: TargetFolders,
    private readonly staging: string,
    private readonly skip: (entry: PlannedEntry, reason: SkipReason) => void,
  ) {}

  /** Changes nothing. Returns the entries that can be moved. */
  async askForConflicts<T extends PlannedEntry>(
    entries: readonly T[],
    onConflict: AskForConflicts,
  ): Promise<T[]> {
    const possible: T[] = [];
    const conflicts = new Set<PlannedEntry>();
    for (const entry of entries) {
      await this.attempt(entry, async () => {
        const { folder, name } = splitTarget(entry.target);
        const parent = await this.folders.find(folder, false);
        if (parent !== undefined && 'problem' in parent) {
          this.skip(entry, parent.problem);
          return;
        }
        const existing =
          parent === undefined ? undefined : await orMissing(lstat(path.join(parent.real, name)));
        if (existing?.isDirectory() === true) {
          this.skip(entry, 'exists');
          return;
        }
        if (existing !== undefined) {
          conflicts.add(entry);
        }
        possible.push(entry);
      });
    }
    if (conflicts.size === 0) {
      return possible;
    }
    const answer = await onConflict([...conflicts].map((entry) => entry.path));
    if (answer === 'cancel') {
      throw new CanceledError();
    }
    if (answer === 'overwrite') {
      this.replace = conflicts;
      return possible;
    }
    conflicts.forEach((entry) => {
      this.skip(entry, 'exists');
    });
    return possible.filter((entry) => !conflicts.has(entry));
  }

  moveFile(entry: PlannedFile, file: string): Promise<void> {
    return this.attempt(entry, async () => {
      const place = await this.findPlace(entry);
      if (place !== undefined) {
        await this.move(file, place.file);
      }
    });
  }

  createFolder(entry: PlannedEntry): Promise<void> {
    return this.attempt(entry, async () => {
      const folder = await this.folders.find(entry.target, true);
      if (folder !== undefined && 'problem' in folder) {
        this.skip(entry, folder.problem);
      }
    });
  }

  /** Call it after all files are moved: then no file can go through a new link. */
  createLink(entry: PlannedLink): Promise<void> {
    return this.attempt(entry, async () => {
      const place = await this.findPlace(entry);
      if (place === undefined) {
        return;
      }
      const { root } = this.folders;
      const { folder, file } = place;
      const { linkTarget } = entry;
      // The real folder can be another one than in the archive.
      const name = path.relative(root, file).split(path.sep).join('/');
      if (!linkIsInside(name, linkTarget) || !(await leadsInside(root, folder, linkTarget))) {
        this.skip(entry, 'link');
        return;
      }
      // First with another name, because a rename can replace a file and symlink cannot.
      const link = path.join(this.staging, 'link-' + String(this.createdLinks.length));
      await rm(link, { force: true });
      try {
        await symlink(linkTarget, link);
      } catch (error) {
        // Some drives have no links.
        const codes = ['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL', 'ENAMETOOLONG'];
        if (codes.includes(String(errorCode(error)))) {
          this.skip(entry, 'link');
          return;
        }
        throw error;
      }
      if (!place.exists) {
        await this.move(link, file);
        this.createdLinks.push({ entry, folder, file });
        return;
      }
      // The link can still turn out to be bad.
      const old = path.join(this.staging, 'old-' + String(this.oldFiles));
      this.oldFiles += 1;
      await moveTo(file, old);
      try {
        await this.move(link, file);
      } catch (error) {
        await this.giveBack({ entry, file, old });
        throw error;
      }
      this.createdLinks.push({ entry, folder, file, old });
    });
  }

  private async giveBack({ entry, file, old }: Omit<CreatedLink, 'folder'>): Promise<void> {
    if (old === undefined) {
      return;
    }
    try {
      await moveTo(old, file);
    } catch {
      this.kept.push({ path: entry.path, file: old });
    }
  }

  /**
   * Call it after all links are created, also when the disk is full. A new link can go through a
   * later one, and then through a link that the user already had.
   */
  async removeBadLinks(): Promise<void> {
    const bad: CreatedLink[] = [];
    for (const link of this.createdLinks) {
      const { root } = this.folders;
      if (!(await leadsInside(root, link.folder, link.entry.linkTarget).catch(() => false))) {
        bad.push(link);
      }
    }
    for (const link of bad) {
      const { entry, file, old } = link;
      this.moved -= 1;
      try {
        await rm(file, { force: true });
      } catch {
        this.skip(entry, 'failed');
        if (old !== undefined) {
          this.kept.push({ path: entry.path, file: old });
        }
        continue;
      }
      this.skip(entry, 'link');
      await this.giveBack(link);
    }
  }

  /** An error of the disk belongs to this entry only, but not when the disk is full. */
  private async attempt(entry: PlannedEntry, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (isDiskFull(error)) {
        throw error;
      }
      this.skip(entry, errorCode(error) === 'ENAMETOOLONG' ? 'invalidName' : 'failed');
    }
  }

  private async move(from: string, to: string): Promise<void> {
    await moveTo(from, to);
    this.moved += 1;
    const stats = await lstat(to, { bigint: true }).catch(() => undefined);
    const id = stats === undefined ? undefined : fileId(stats);
    if (id !== undefined) {
      this.written.add(id);
    }
  }

  private async findPlace(
    entry: PlannedEntry,
  ): Promise<{ folder: string; file: string; exists: boolean } | undefined> {
    const { folder, name } = splitTarget(entry.target);
    const parent = await this.folders.find(folder, true);
    if (parent === undefined || 'problem' in parent) {
      this.skip(entry, parent?.problem ?? 'outside');
      return undefined;
    }
    const file = path.join(parent.real, name);
    const existing = await orMissing(lstat(file, { bigint: true }));
    if (existing !== undefined) {
      // Two entries can still have one place, for example through a link of the user.
      if (this.written.has(fileId(existing) ?? '')) {
        this.skip(entry, 'sameName');
        return undefined;
      }
      if (existing.isDirectory() || !this.replace.has(entry)) {
        this.skip(entry, 'exists');
        return undefined;
      }
    }
    return { folder: parent.real, file, exists: existing !== undefined };
  }
}
