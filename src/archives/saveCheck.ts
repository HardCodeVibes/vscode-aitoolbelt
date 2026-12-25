// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// What must be in the archive after a save. No vscode import and no file access.
// 7-Zip gives the exit code 0 also when it did not find a name, so only the new list counts.

import { LocalError, type LocalText } from './l10n';
import type { ListedEntry } from './listing';
import { type ArchiveModel, type SavePlan, parentsOf } from './model';
import { ArchiveError } from './reader';
import { normalizeEntryPath } from './safePaths';

/** The new list is not the expected one. */
export class SaveCheckError extends LocalError {
  constructor(problem: LocalText) {
    super((l10n) => l10n.t('The new archive is not as expected: {0}', problem(l10n)));
    this.name = 'SaveCheckError';
  }
}

export interface ExpectedFile {
  size?: number;
  /** Undefined for a new file. Several names: the last one wins, so the order counts. */
  rawPaths?: readonly string[];
  encrypted: boolean;
  link?: ListedEntry['link'];
}

export interface Expected {
  /** With files that the model hides, because a folder has the same path. */
  files: Map<string, ExpectedFile>;
  folders: Set<string>;
}

function allParents(paths: Iterable<string>): Set<string> {
  return new Set([...paths].flatMap((path) => [...parentsOf(path)]));
}

/** entries: the archive before the save. encrypts: new files get the password of the archive. */
export function expectEntries(
  entries: readonly ListedEntry[],
  plan: SavePlan,
  model: ArchiveModel,
  encrypts: boolean,
): Expected {
  const files: Expected['files'] = new Map();
  const folders: Expected['folders'] = new Set();
  const deleted = new Set(plan.deletes);
  for (const { path, rawPaths, folder, size, encrypted, link } of entries) {
    if (rawPaths.every((raw) => deleted.has(raw))) {
      continue;
    }
    if (folder) {
      folders.add(path);
    } else {
      files.set(path, {
        ...{ rawPaths, encrypted },
        ...(size === undefined ? {} : { size }),
        ...(link === undefined ? {} : { link }),
      });
    }
  }
  for (const { path, copy } of plan.adds) {
    const node = model.node(path);
    if (copy === undefined) {
      folders.add(path);
    } else if (node?.kind === 'file') {
      // A 7z does not encrypt an empty file: there is nothing to encrypt.
      files.set(path, { size: node.size, encrypted: encrypts && node.size > 0 });
    } else {
      throw new SaveCheckError((l10n) => l10n.t('"{0}" is not a file.', path));
    }
  }
  return { files, folders };
}

const mustNotBeThere =
  (path: string): LocalText =>
  (l10n) =>
    l10n.t('"{0}" must not be there.', path);

const isMissing =
  (path: string): LocalText =>
  (l10n) =>
    l10n.t('"{0}" is missing.', path);

function fileProblem(
  expected: ExpectedFile | undefined,
  entry: ListedEntry,
): LocalText | undefined {
  const { path } = entry;
  if (expected === undefined) {
    return mustNotBeThere(path);
  }
  const { rawPaths } = expected;
  if (rawPaths === undefined && entry.rawPaths.length !== 1) {
    return (l10n) => l10n.t('"{0}" is there several times.', path);
  }
  if (rawPaths !== undefined && rawPaths.join('\n') !== entry.rawPaths.join('\n')) {
    return (l10n) => l10n.t('"{0}" has other names or another order.', path);
  }
  if (entry.size !== expected.size) {
    return (l10n) => l10n.t('"{0}" has a wrong size.', path);
  }
  if (expected.encrypted && !entry.encrypted) {
    return (l10n) => l10n.t('"{0}" is not encrypted.', path);
  }
  if (entry.link?.kind !== expected.link?.kind || entry.link?.target !== expected.link?.target) {
    return (l10n) => l10n.t('"{0}" has a wrong link target.', path);
  }
  return undefined;
}

/** Throws SaveCheckError. Folders only count when nothing else shows that they exist. */
export function checkEntries(expected: Expected, entries: readonly ListedEntry[]): void {
  const files = new Set<string>();
  const folders = new Set<string>();
  for (const entry of entries) {
    (entry.folder ? folders : files).add(entry.path);
    // 7-Zip sorts a tar by name. Other programs cannot unpack a hard link before its target.
    const target = entry.link?.kind === 'hard' ? normalizeEntryPath(entry.link.target) : '';
    if (expected.files.has(target) && !files.has(target)) {
      throw new SaveCheckError((l10n) =>
        l10n.t('"{0}" is a hard link and now comes before "{1}".', entry.path, target),
      );
    }
    const problem = entry.folder ? undefined : fileProblem(expected.files.get(entry.path), entry);
    if (problem !== undefined) {
      throw new SaveCheckError(problem);
    }
  }
  for (const path of expected.files.keys()) {
    if (!files.has(path)) {
      throw new SaveCheckError(isMissing(path));
    }
  }
  const needed = allParents([...expected.files.keys(), ...expected.folders]);
  for (const path of folders) {
    if (!expected.folders.has(path) && !needed.has(path)) {
      throw new SaveCheckError(mustNotBeThere(path));
    }
  }
  const implied = allParents([...files, ...folders]);
  for (const path of expected.folders) {
    if (!folders.has(path) && !implied.has(path)) {
      throw new SaveCheckError(isMissing(path));
    }
  }
}

/**
 * The same changes for an archive that another program has changed. What the other program added
 * stays, also in a folder that the user deleted.
 */
export function fitPlan(plan: SavePlan, entries: readonly ListedEntry[]): SavePlan {
  const added = new Set(plan.adds.filter(({ copy }) => copy !== undefined).map(({ path }) => path));
  const gone = new Set([...plan.deletes.map(normalizeEntryPath), ...added]);
  const staying = entries.filter(({ path }) => !gone.has(path));
  const stayingFiles = new Set(staying.filter(({ folder }) => !folder).map(({ path }) => path));
  const usedFolders = allParents(staying.map(({ path }) => path));
  for (const { path } of plan.adds) {
    const isUsed = added.has(path) && usedFolders.has(path);
    if (isUsed || [path, ...parentsOf(path)].some((place) => stayingFiles.has(place))) {
      throw new ArchiveError('failed', (l10n) =>
        l10n.t(
          'Another program changed the archive, and "{0}" cannot be added to it anymore.',
          path,
        ),
      );
    }
  }
  const link = staying.find(
    (entry) => entry.link?.kind === 'hard' && gone.has(normalizeEntryPath(entry.link.target)),
  );
  if (link !== undefined) {
    throw new ArchiveError('failed', (l10n) =>
      l10n.t(
        'Another program changed the archive, and "{0}" is a hard link that needs a file of your changes.',
        link.path,
      ),
    );
  }
  const deletes = entries
    .filter(({ path, folder }) => gone.has(path) && !(folder && usedFolders.has(path)))
    .flatMap(({ rawPaths }) => rawPaths);
  return { deletes: [...new Set(deletes)], adds: plan.adds };
}
