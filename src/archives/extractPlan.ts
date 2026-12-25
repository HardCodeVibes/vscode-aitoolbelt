// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Decides what extract may write, before 7-Zip starts. No vscode import and no file access.
// The archive comes from a stranger: when in doubt, an entry is skipped.

import type { ListedEntry } from './listing';
import { type ArchiveModel, parentsOf } from './model';
import {
  type NameProblem,
  entryNameProblem,
  foldName,
  linkIsInside,
  normalizeEntryPath,
} from './safePaths';

export type SkipReason = NameProblem | 'link' | 'damaged' | 'exists' | 'failed';

export interface Skipped {
  path: string;
  reason: SkipReason;
}

export interface PlannedEntry {
  path: string; // in the archive
  target: string; // below the target folder
}

export interface PlannedFile extends PlannedEntry {
  /** The name of the content for 7-Zip, or a file on disk with unsaved content. */
  source: { rawPath: string } | { copy: string };
  size: number; // from the archive, so it can be wrong
  modified?: number;
  encrypted: boolean;
}

export interface PlannedLink extends PlannedEntry {
  linkTarget: string;
}

export interface ExtractPlan {
  files: PlannedFile[];
  links: PlannedLink[];
  /** Only folders with nothing in them. */
  emptyFolders: PlannedEntry[];
  skipped: Skipped[];
}

export interface PlanOptions {
  model: ArchiveModel;
  /** The entries of the archive on disk. */
  entries: readonly ListedEntry[];
  paths: readonly string[] | 'all';
  base: string;
  platform: NodeJS.Platform;
  /** The target folder ignores upper and lower case, also when the platform does not. */
  ignoresCase: boolean;
}

const MAX_NAME_LENGTH = 255;

/** Gives names that are the same file in the target folder the same key. */
export function nameKey(platform: NodeJS.Platform, ignoresCase: boolean): (path: string) => string {
  if (platform === 'win32') {
    return (path) => foldName(path, 'win32');
  }
  // On Linux this can be a drive of Windows or a folder of macOS, so the strictest rule counts.
  return platform === 'darwin' || ignoresCase ? (path) => foldName(path, 'darwin') : (path) => path;
}

/** The limit of the disk for one name. Some drives allow less: then the entry fails later. */
function hasLongName(path: string, platform: NodeJS.Platform): boolean {
  const byUnits = platform === 'win32' || platform === 'darwin';
  return path
    .split('/')
    .some((name) => (byUnits ? name.length : Buffer.byteLength(name, 'utf8')) > MAX_NAME_LENGTH);
}

/** The selected entries with everything below, in the current state. */
function collect(model: ArchiveModel, paths: readonly string[]): string[] {
  const found = new Set<string>();
  const waiting = [...paths];
  // The list grows while the loop runs.
  for (const path of waiting) {
    if (found.has(path) || model.node(path) === undefined) {
      continue;
    }
    found.add(path);
    for (const child of model.children(path)) {
      waiting.push(child);
    }
  }
  return [...found];
}

/** Files with the path of a folder. The model does not show them, so the user must hear of them. */
function hiddenFiles(o: PlanOptions, selected: readonly string[]): Skipped[] {
  const folders = new Set<string>();
  for (const { path, folder } of o.entries) {
    if (folder) {
      folders.add(path);
    }
    for (const parent of parentsOf(path)) {
      folders.add(parent);
    }
  }
  const wanted = new Set(selected);
  return o.entries
    .filter(({ path, folder }) => !folder && folders.has(path) && wanted.has(path))
    .map(({ path, link }) => ({
      path,
      reason:
        entryNameProblem(path, o.platform) ?? (link?.kind === 'symbolic' ? 'link' : 'sameName'),
    }));
}

function targetPath(path: string, base: string): string {
  if (base !== '' && !path.startsWith(base + '/')) {
    throw new Error(`"${path}" is not in the folder "${base}".`);
  }
  return base === '' ? path : path.slice(base.length + 1);
}

export function planExtract(o: PlanOptions): ExtractPlan {
  const { model, base, platform } = o;
  const selected = collect(model, o.paths === 'all' ? model.children(base) : o.paths);
  const skipped = hiddenFiles(o, selected);
  const skip = (path: string, reason: SkipReason): void => {
    skipped.push({ path, reason });
  };
  // A Linux folder without upper and lower case is mostly a drive of Windows.
  const nameRules = o.ignoresCase && platform !== 'darwin' ? 'win32' : platform;
  const problemOf = (path: string): NameProblem | undefined =>
    entryNameProblem(path, nameRules) ?? (hasLongName(path, platform) ? 'invalidName' : undefined);
  // 7-Zip has no content for them.
  const linkNames = new Set(
    o.entries.filter((entry) => entry.link !== undefined).map((entry) => entry.rawPaths.at(-1)),
  );
  const files: PlannedFile[] = [];
  const links: PlannedLink[] = [];
  const emptyFolders: PlannedEntry[] = [];
  for (const path of selected) {
    const node = model.node(path);
    const target = targetPath(path, base);
    if (node === undefined || (node.kind === 'folder' && model.children(path).length > 0)) {
      continue;
    }
    // The full path, because 7-Zip also creates the folders above "base".
    const problem = problemOf(path);
    if (problem !== undefined) {
      skip(path, problem);
    } else if (node.kind === 'folder') {
      emptyFolders.push({ path, target });
    } else if (node.link?.kind === 'symbolic') {
      const linkTarget = node.link.target;
      if (platform !== 'win32' && linkIsInside(target, linkTarget)) {
        links.push({ path, target, linkTarget });
      } else {
        skip(path, 'link');
      }
    } else {
      const { size, modified, encrypted } = node;
      const place = model.place(node.content);
      if (place.in === 'lost') {
        skip(path, 'damaged');
        continue;
      }
      if (place.in === 'archive' && place.rawPath !== '') {
        // For a hard link this is the name of its target. It is still a link when the target is
        // missing, a symbolic link, or in a circle.
        if (
          linkNames.has(place.rawPath) ||
          problemOf(normalizeEntryPath(place.rawPath)) !== undefined
        ) {
          skip(path, 'link');
          continue;
        }
        if (/[\r\n]/.test(place.rawPath)) {
          skip(path, 'invalidName');
          continue;
        }
      }
      files.push({
        ...{ path, target, size, encrypted },
        source: place.in === 'copy' ? { copy: place.file } : { rawPath: place.rawPath },
        ...(modified === undefined ? {} : { modified }),
      });
    }
  }
  return withoutConflicts(
    { files, links, emptyFolders, skipped },
    nameKey(platform, o.ignoresCase),
  );
}

/** Leaves out what would be at the same place as something else. Folders win, then files. */
function withoutConflicts(plan: ExtractPlan, key: (path: string) => string): ExtractPlan {
  const skipped = [...plan.skipped];
  const folders = new Set<string>();
  const linkBlockers = new Set<string>();
  // A link must never be a folder of another entry, so this ignores the case on every platform.
  const linkKey = (path: string): string => foldName(path, 'darwin');
  for (const { target } of [...plan.files, ...plan.links, ...plan.emptyFolders]) {
    for (const parent of parentsOf(target)) {
      folders.add(key(parent));
      linkBlockers.add(linkKey(parent));
    }
  }
  const taken = new Set<string>();
  const isFree = ({ path, target }: PlannedEntry): boolean => {
    const name = key(target);
    if (folders.has(name) || taken.has(name)) {
      skipped.push({ path, reason: 'sameName' });
      return false;
    }
    taken.add(name);
    return true;
  };
  const files = plan.files.filter(isFree);
  const links = plan.links.filter((link) => {
    if (linkBlockers.has(linkKey(link.target))) {
      skipped.push({ path: link.path, reason: 'link' });
      return false;
    }
    return isFree(link);
  });
  const emptyFolders = plan.emptyFolders.filter((folder) => {
    // The same folder with another case is no problem: it is there then.
    if (!taken.has(key(folder.target))) {
      return true;
    }
    skipped.push({ path: folder.path, reason: 'sameName' });
    return false;
  });
  return { files, links, emptyFolders, skipped };
}

/**
 * Names that 7-Zip can extract into one folder, and names that need an own folder: '' (extract
 * all), and names that would be at the same place as another one.
 */
export function planStaging(
  rawPaths: Iterable<string>,
  key: (path: string) => string,
): { together: string[]; alone: string[] } {
  const together: string[] = [];
  const alone: string[] = [];
  const files = new Set<string>();
  const folders = new Set<string>();
  for (const rawPath of new Set(rawPaths)) {
    const name = key(normalizeEntryPath(rawPath));
    const parents = [...parentsOf(name)];
    if (
      rawPath === '' ||
      files.has(name) ||
      folders.has(name) ||
      parents.some((parent) => files.has(parent))
    ) {
      alone.push(rawPath);
      continue;
    }
    together.push(rawPath);
    files.add(name);
    parents.forEach((parent) => folders.add(parent));
  }
  return { together, alone };
}
