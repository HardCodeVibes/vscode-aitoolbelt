// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The entries of an open archive with the unsaved changes. No vscode import and no file access.
//
// The base is the archive on disk, the current state is what the user sees. All marks and the save
// plan are the difference of the two. Folders often have no own entry: then they exist as long as
// something is in them. Names come from strangers, so all lookups use Map and Set, never objects.

import { canAddName } from './commands';
import { LocalError } from './l10n';
import type { ListedEntry } from './listing';
import { normalizeEntryPath } from './safePaths';
import type { AddItem, Mark, Row } from './types';

export type { AddItem, Mark, Row } from './types';

/** rawPath is '' when the entry has no name in the archive (bzip2, xz): then extract all. */
export type ContentPlace =
  { in: 'archive'; rawPath: string } | { in: 'copy'; file: string } | { in: 'lost' };

interface FileNode {
  kind: 'file';
  content: number;
  size: number;
  modified?: number;
  mode?: number;
  encrypted: boolean;
  link?: ListedEntry['link'];
}
export type Node = { kind: 'folder'; modified?: number } | FileNode;

export interface SavePlan {
  deletes: string[]; // raw paths
  adds: AddItem[];
}

export interface AddFile {
  path: string;
  copy: string;
  size: number;
  modified: number;
  /** Undefined: the mode of the file that is replaced, else the mode of the copy. */
  mode?: number;
}

/** 'lost': the old content was not kept. Then nothing changed. */
export interface Step {
  /** What this step changed. Empty: nothing. */
  readonly paths: readonly string[];
  undo(): 'done' | 'lost';
  redo(): 'done' | 'lost';
}

type Changes = ReadonlyMap<string, Node | undefined>;

interface BaseEntry {
  node: Node;
  entry: ListedEntry;
}

interface Base {
  entries: Map<string, BaseEntry>;
  tree: PathTree;
  /** Files with the same path as a folder. They are not shown and must not be deleted. */
  hidden: Set<string>;
  /** The path of each hidden file and all its parent folders, with the hidden file. */
  hiddenAt: Map<string, string>;
  /** Hard links with the path of their direct target. */
  hardLinks: { path: string; target: string }[];
}

/** Everything that follows from the base and the current state. */
interface View {
  tree: PathTree;
  plan: SavePlan;
  count: number;
  /** All folders with a change somewhere below. */
  touched: Set<string>;
}

const BACKUP_VERSION = 1;

export function parentOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), 0));
}

function nameOf(path: string): string {
  const parent = parentOf(path);
  // '/abs' stays '/abs', so that it does not look like 'abs'.
  return parent === '' ? path : path.slice(parent.length + 1);
}

/** All parent folders, the nearest one first. */
export function* parentsOf(path: string): Generator<string> {
  for (let folder = parentOf(path); folder !== ''; folder = parentOf(folder)) {
    yield folder;
  }
}

/** The paths, then all their parent folders and the top folder "". Each one once. */
export function withParents(paths: readonly string[]): string[] {
  const found = new Set(paths);
  for (const path of paths) {
    for (const folder of parentsOf(path)) {
      if (found.has(folder)) {
        break;
      }
      found.add(folder);
    }
  }
  return [...found.add('')];
}

/** Knows what is in each folder, also for folders without an own entry. */
class PathTree {
  private readonly inFolder = new Map<string, string[]>();
  private readonly known = new Set<string>();

  constructor(paths: Iterable<string>) {
    for (const path of paths) {
      for (let child = path; child !== '' && !this.known.has(child); child = parentOf(child)) {
        this.known.add(child);
        const siblings = this.inFolder.get(parentOf(child));
        if (siblings === undefined) {
          this.inFolder.set(parentOf(child), [child]);
        } else {
          siblings.push(child);
        }
      }
    }
  }

  children(folder: string): readonly string[] {
    return this.inFolder.get(folder) ?? [];
  }

  hasChildren(folder: string): boolean {
    return this.inFolder.has(folder);
  }

  /** The path itself and everything below. */
  withBelow(path: string): string[] {
    const found = [path];
    // The list grows while the loop runs.
    for (const item of found) {
      for (const child of this.children(item)) {
        found.push(child);
      }
    }
    return found;
  }
}

/** Metadata does not count: it changes a little with every save. */
function isSame(a: Node | undefined, b: Node | undefined): boolean {
  if (a?.kind === 'file' && b?.kind === 'file') {
    return a.content === b.content;
  }
  return a?.kind === b?.kind;
}

const collator = new Intl.Collator('en', { numeric: true });

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNames(a: string, b: string): number {
  return collator.compare(a, b) || compareText(a, b);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isAddFile(value: unknown): value is AddFile {
  return (
    isRecord(value) &&
    typeof value['path'] === 'string' &&
    typeof value['copy'] === 'string' &&
    typeof value['size'] === 'number' &&
    typeof value['modified'] === 'number' &&
    ['number', 'undefined'].includes(typeof value['mode'])
  );
}

function checkName(path: string): void {
  if (!canAddName(path)) {
    throw new LocalError((l10n) =>
      l10n.t('This name cannot be used in an archive: {0}', JSON.stringify(path)),
    );
  }
}

export class ArchiveModel {
  private readonly places = new Map<number, ContentPlace>();
  private lastContent = 0;
  private base: Base;
  /** Files, and folders with an own entry. */
  private current: Map<string, Node>;
  private cachedView: View | undefined;

  constructor(entries: readonly ListedEntry[]) {
    this.base = this.readBase(entries, () => undefined);
    this.current = this.baseNodes();
  }

  get dirty(): boolean {
    const { deletes, adds } = this.view().plan;
    return deletes.length + adds.length > 0;
  }

  /** Changed files, plus added or deleted empty folders. */
  changeCount(): number {
    return this.view().count;
  }

  /** All files of the current state. Unknown sizes count as 0. */
  totals(): { files: number; size: number } {
    let files = 0;
    let size = 0;
    for (const node of this.current.values()) {
      if (node.kind === 'file') {
        files += 1;
        size += node.size;
      }
    }
    return { files, size };
  }

  /** The current state, without deleted entries. */
  node(path: string): Node | undefined {
    const node = this.current.get(path);
    if (node !== undefined || !(path === '' || this.view().tree.hasChildren(path))) {
      return node;
    }
    const before = this.base.entries.get(path)?.node;
    return before?.kind === 'folder' ? before : { kind: 'folder' };
  }

  /** The paths in a folder, without deleted entries. */
  children(folder: string): string[] {
    return [...this.view().tree.children(folder)];
  }

  /** Folders first, then by name, with deleted entries. */
  rows(folder: string): Row[] {
    const paths = new Set([
      ...this.base.tree.children(folder),
      ...this.view().tree.children(folder),
    ]);
    return [...paths]
      .map((path) => this.row(path))
      .sort((a, b) => Number(b.folder) - Number(a.folder) || compareNames(a.name, b.name));
  }

  /** Files in the whole archive by their path, with deleted files. */
  search(text: string): Row[] {
    if (text === '') {
      return [];
    }
    const wanted = text.toLowerCase();
    return [...new Set([...this.base.entries.keys(), ...this.current.keys()])]
      .filter((path) => path.toLowerCase().includes(wanted))
      .map((path) => this.row(path))
      .filter((row) => !row.folder)
      .sort((a, b) => compareNames(a.path, b.path));
  }

  place(content: number): ContentPlace {
    return this.places.get(content) ?? { in: 'lost' };
  }

  /** Files that exist are replaced. Throws when a file and a folder would have the same path. */
  addFiles(files: readonly AddFile[], folders: readonly string[] = []): Step {
    const changes = new Map<string, Node>();
    for (const path of folders) {
      checkName(path);
      const before = this.node(path);
      if (before?.kind === 'file') {
        throw this.conflict(path);
      }
      if (before === undefined) {
        changes.set(path, { kind: 'folder' });
      }
    }
    for (const file of files) {
      checkName(file.path);
      if (changes.get(file.path)?.kind === 'folder' || this.node(file.path)?.kind === 'folder') {
        throw this.conflict(file.path);
      }
      changes.set(file.path, this.copyNode(file, this.current.get(file.path)));
    }
    return this.change(changes);
  }

  /** Removes the entries with everything below. */
  remove(paths: readonly string[]): Step {
    const changes = new Map<string, undefined>();
    for (const path of paths) {
      const hidden = this.base.hiddenAt.get(path);
      if (hidden !== undefined) {
        // 7-Zip can only delete both, and the user has never seen the file.
        throw new LocalError((l10n) =>
          l10n.t(
            'Cannot delete "{0}": the archive has a file and a folder with the same name: "{1}".',
            ...[path, hidden],
          ),
        );
      }
      for (const item of this.view().tree.withBelow(path)) {
        if (this.current.has(item)) {
          changes.set(item, undefined);
        }
      }
    }
    return this.change(changes);
  }

  /** Brings back deleted entries with everything below, and their parent folders. */
  restore(paths: readonly string[]): Step {
    const changes = new Map<string, Node>();
    for (const path of paths) {
      for (const item of [...this.base.tree.withBelow(path), ...parentsOf(path)]) {
        const before = this.base.entries.get(item)?.node;
        const now = this.current.get(item);
        if (before !== undefined && now === undefined) {
          changes.set(item, before);
        } else if (before !== undefined && now?.kind !== before.kind) {
          throw this.conflict(item);
        }
      }
    }
    return this.change(changes);
  }

  /** Replaces the content of a file. */
  edit(path: string, file: Omit<AddFile, 'path'>): Step {
    const before = this.current.get(path);
    if (before?.kind !== 'file') {
      throw new LocalError((l10n) => l10n.t('There is no file "{0}" in the archive.', path));
    }
    checkName(path);
    return this.change(new Map([[path, this.copyNode(file, before)]]));
  }

  savePlan(): SavePlan {
    const { deletes, adds } = this.view().plan;
    return { deletes: [...deletes], adds: adds.map((item) => ({ ...item })) };
  }

  /**
   * Content that a save removes from the archive (needed for undo after Save). Symbolic links are
   * not in it: 7-Zip would add their content as a normal file.
   */
  contentToKeep(): { content: number; rawPath: string }[] {
    const keep: { content: number; rawPath: string }[] = [];
    for (const [path, { node }] of this.base.entries) {
      if (
        node.kind === 'file' &&
        node.link?.kind !== 'symbolic' &&
        !isSame(node, this.current.get(path))
      ) {
        const place = this.place(node.content);
        if (place.in === 'archive') {
          keep.push({ content: node.content, rawPath: place.rawPath });
        }
      }
    }
    return keep;
  }

  /** After a save: the saved state is the base, places are updated. Undo steps stay valid. */
  saved(entries: readonly ListedEntry[], kept: ReadonlyMap<number, string>): void {
    const before = this.current;
    this.rebase(
      entries,
      ({ path }) => {
        const node = before.get(path);
        return node?.kind === 'file' ? node.content : undefined;
      },
      kept,
    );
    // Some formats store parent folders on their own. They are no change of the user, so an undo
    // that removes the last file in such a folder also removes the folder.
    for (const [path, node] of this.current) {
      if (node.kind === 'folder' && !before.has(path) && this.base.tree.hasChildren(path)) {
        this.current.delete(path);
      }
    }
  }

  /** Drops all changes. The archive on disk can be a different one now. */
  revert(entries: readonly ListedEntry[]): void {
    const before = this.base.entries;
    this.rebase(
      entries,
      (entry) => {
        const old = before.get(entry.path);
        const unchanged =
          old?.node.kind === 'file' &&
          old.entry.size === entry.size &&
          old.entry.modified === entry.modified &&
          old.entry.link?.target === entry.link?.target &&
          old.entry.rawPaths.join('\n') === entry.rawPaths.join('\n');
        return unchanged && old.node.kind === 'file' ? old.node.content : undefined;
      },
      new Map(),
    );
  }

  /** The changes as JSON data, with the paths of the copies. */
  toBackup(): unknown {
    const removed: object[] = [];
    for (const [path, { node, entry }] of this.base.entries) {
      if (!isSame(node, this.current.get(path))) {
        const { folder, size, modified } = entry;
        removed.push({ path, folder, size, modified });
      }
    }
    const files: AddFile[] = [];
    const folders: string[] = [];
    for (const [path, node] of this.current) {
      if (isSame(node, this.base.entries.get(path)?.node)) {
        continue;
      }
      if (node.kind === 'folder') {
        folders.push(path);
      } else {
        files.push({
          path,
          copy: this.copyOf(node),
          size: node.size,
          modified: node.modified ?? 0,
          ...(node.mode === undefined ? {} : { mode: node.mode }),
        });
      }
    }
    return { version: BACKUP_VERSION, removed, folders, files };
  }

  /** Returns false when the backup does not fit to the archive. Then nothing changed. */
  applyBackup(value: unknown): boolean {
    if (!isRecord(value) || value['version'] !== BACKUP_VERSION) {
      return false;
    }
    const { removed, folders, files } = value;
    if (
      !Array.isArray(removed) ||
      !Array.isArray(folders) ||
      !Array.isArray(files) ||
      !files.every(isAddFile)
    ) {
      return false;
    }
    const next = this.baseNodes();
    for (const item of removed as unknown[]) {
      const path = isRecord(item) ? item['path'] : undefined;
      const entry = typeof path === 'string' ? this.base.entries.get(path)?.entry : undefined;
      if (
        !isRecord(item) ||
        entry?.folder !== item['folder'] ||
        entry?.size !== item['size'] ||
        entry?.modified !== item['modified'] ||
        entry === undefined
      ) {
        return false;
      }
      next.delete(entry.path);
    }
    for (const path of folders as unknown[]) {
      if (typeof path !== 'string' || !canAddName(path) || next.has(path)) {
        return false;
      }
      next.set(path, { kind: 'folder' });
    }
    for (const file of files) {
      if (!canAddName(file.path) || next.has(file.path)) {
        return false;
      }
      next.set(file.path, this.copyNode(file));
    }
    const before = this.current;
    this.setCurrent(next);
    if (this.problemOf(next.keys()) !== undefined) {
      this.setCurrent(before);
      return false;
    }
    return true;
  }

  private setCurrent(current: Map<string, Node>): void {
    this.current = current;
    this.cachedView = undefined;
  }

  private baseNodes(): Map<string, Node> {
    return new Map([...this.base.entries].map(([path, { node }]) => [path, node]));
  }

  private newContent(place: ContentPlace): number {
    this.lastContent += 1;
    this.places.set(this.lastContent, place);
    return this.lastContent;
  }

  private copyNode(file: Omit<AddFile, 'path'>, before?: Node): Node {
    const content = this.newContent({ in: 'copy', file: file.copy });
    const { size, modified } = file;
    // The mode of a symbolic link says nothing about a file.
    const old =
      before?.kind === 'file' && before.link?.kind !== 'symbolic' ? before.mode : undefined;
    const mode = file.mode ?? old;
    return {
      ...{ kind: 'file', content, size, modified, encrypted: false },
      ...(mode === undefined ? {} : { mode }),
    };
  }

  private copyOf(node: FileNode): string {
    const place = this.place(node.content);
    if (place.in !== 'copy') {
      throw new Error('The content of a changed file is missing.');
    }
    return place.file;
  }

  private conflict(path: string): Error {
    return new LocalError((l10n) =>
      l10n.t('A file and a folder cannot have the same name: "{0}".', path),
    );
  }

  /** contentOf: the known content of an entry, or undefined for a new one. */
  private readBase(
    entries: readonly ListedEntry[],
    contentOf: (entry: ListedEntry) => number | undefined,
  ): Base {
    const tree = new PathTree(entries.map((entry) => entry.path));
    const folders = new Set(entries.filter((entry) => entry.folder).map((entry) => entry.path));
    const base: Base = {
      entries: new Map(),
      tree,
      hidden: new Set(),
      hiddenAt: new Map(),
      hardLinks: [],
    };
    for (const entry of entries) {
      const { path, modified, link } = entry;
      const time = modified === undefined ? {} : { modified };
      if (entry.folder) {
        base.entries.set(path, { entry, node: { kind: 'folder', ...time } });
      } else if (folders.has(path) || tree.hasChildren(path)) {
        base.hidden.add(path);
        for (const place of [path, ...parentsOf(path), '']) {
          if (!base.hiddenAt.has(place)) {
            base.hiddenAt.set(place, path);
          }
        }
      } else {
        const place: ContentPlace = { in: 'archive', rawPath: entry.rawPaths.at(-1) ?? '' };
        const known = contentOf(entry);
        const content = known ?? this.newContent(place);
        this.places.set(content, place);
        const { size = 0, encrypted, mode } = entry;
        base.entries.set(path, {
          entry,
          node: {
            ...{ kind: 'file', content, size, ...time, encrypted },
            ...(mode === undefined ? {} : { mode }),
            ...(link === undefined ? {} : { link }),
          },
        });
      }
    }
    this.readHardLinks(base);
    return base;
  }

  /** 7-Zip cannot extract a hard link alone, so its content is read from the target. */
  private readHardLinks(base: Base): void {
    const targetOf = (path: string): string | undefined => {
      const link = base.entries.get(path)?.entry.link;
      const target = link?.kind === 'hard' ? normalizeEntryPath(link.target) : undefined;
      return target !== undefined && base.entries.get(target)?.node.kind === 'file'
        ? target
        : undefined;
    };
    for (const [path, { node }] of base.entries) {
      const target = targetOf(path);
      if (target === undefined || node.kind !== 'file') {
        continue;
      }
      base.hardLinks.push({ path, target });
      const seen = new Set([path]);
      let last = target;
      for (
        let next = targetOf(last);
        next !== undefined && !seen.has(last);
        next = targetOf(last)
      ) {
        seen.add(last);
        last = next;
      }
      const rawPath = base.entries.get(last)?.entry.rawPaths.at(-1) ?? '';
      this.places.set(node.content, { in: 'archive', rawPath });
    }
  }

  /** Uses a new list as base and as current state. Content that is not in it is kept or lost. */
  private rebase(
    entries: readonly ListedEntry[],
    contentOf: (entry: ListedEntry) => number | undefined,
    kept: ReadonlyMap<number, string>,
  ): void {
    this.base = this.readBase(entries, contentOf);
    const inArchive = new Set<number>();
    for (const { node } of this.base.entries.values()) {
      if (node.kind === 'file') {
        inArchive.add(node.content);
      }
    }
    for (const [content, place] of this.places) {
      if (place.in === 'archive' && !inArchive.has(content)) {
        const file = kept.get(content);
        this.places.set(content, file === undefined ? { in: 'lost' } : { in: 'copy', file });
      }
    }
    this.setCurrent(this.baseNodes());
  }

  /** Makes a change of the user. Throws, and changes nothing, when it is not possible. */
  private change(after: Changes): Step {
    const before = new Map([...after.keys()].map((path) => [path, this.current.get(path)]));
    this.put(after);
    const problem = this.problemOf(after.keys());
    if (problem !== undefined) {
      this.put(before);
      throw problem;
    }
    return {
      paths: [...after.keys()],
      undo: () => this.apply(before, after),
      redo: () => this.apply(after, before),
    };
  }

  /**
   * One direction of a step, maybe after a save. expected: the state before this direction. It can
   * be another one when a step was lost or another program changed the archive.
   */
  private apply(nodes: Changes, expected: Changes): 'done' | 'lost' {
    const changes = new Map<string, Node | undefined>();
    for (const [path, node] of nodes) {
      const place = node?.kind === 'file' ? this.place(node.content) : undefined;
      const isInArchive = isSame(node, this.base.entries.get(path)?.node);
      if (
        place?.in === 'lost' ||
        !this.isExpected(path, expected.get(path), node) ||
        (node !== undefined && !isInArchive && !canAddName(path))
      ) {
        return 'lost';
      }
      changes.set(path, this.refresh(path, node, place));
    }
    const before = new Map([...nodes.keys()].map((path) => [path, this.current.get(path)]));
    this.put(changes);
    if (this.problemOf(changes.keys()) !== undefined) {
      this.put(before);
      return 'lost';
    }
    return 'done';
  }

  private isExpected(path: string, expected: Node | undefined, wanted: Node | undefined): boolean {
    const now = this.current.get(path);
    return (
      isSame(now, expected) ||
      isSame(now, wanted) ||
      // A folder can lose its own entry with a save.
      (now === undefined && expected?.kind === 'folder')
    );
  }

  private refresh(path: string, node: Node | undefined, place?: ContentPlace): Node | undefined {
    const inBase = this.base.entries.get(path)?.node;
    if (inBase !== undefined && isSame(node, inBase)) {
      return inBase; // the newest size and time
    }
    if (node?.kind === 'file' && place?.in === 'copy') {
      // A hard link comes back as a normal file.
      const file = { ...node };
      delete file.link;
      return file;
    }
    return node;
  }

  private put(nodes: Changes): void {
    for (const [path, node] of nodes) {
      if (node === undefined) {
        this.current.delete(path);
      } else {
        this.current.set(path, node);
      }
    }
    this.cachedView = undefined;
  }

  /** Why the current state cannot be saved, after a change of these paths. */
  private problemOf(paths: Iterable<string>): Error | undefined {
    const conflict = this.findConflict(paths) ?? this.touchedHiddenFile();
    if (conflict !== undefined) {
      return this.conflict(conflict);
    }
    const link = this.brokenHardLink();
    return link === undefined
      ? undefined
      : new LocalError((l10n) =>
          l10n.t('"{0}" is a hard link that needs another file of this change.', link),
        );
  }

  /** A hidden file that a save would replace, or delete together with a folder. */
  private touchedHiddenFile(): string | undefined {
    const { tree } = this.view();
    for (const [path, hidden] of this.base.hiddenAt) {
      const now = this.current.get(path);
      if (now?.kind === 'file') {
        return hidden;
      }
      const deleted = now === undefined && !tree.hasChildren(path);
      if (deleted && this.base.entries.has(path)) {
        return hidden;
      }
    }
    return undefined;
  }

  /** The first of these paths where a file and a folder are at the same place. */
  private findConflict(paths: Iterable<string>): string | undefined {
    const { tree } = this.view();
    for (const path of paths) {
      const node = this.current.get(path);
      if (node === undefined) {
        continue;
      }
      if (node.kind === 'file' && tree.hasChildren(path)) {
        return path;
      }
      for (const parent of parentsOf(path)) {
        if (this.current.get(parent)?.kind === 'file') {
          return parent;
        }
      }
    }
    return undefined;
  }

  /**
   * A hard link that stays in the archive while its target is changed or deleted. It would lose
   * its content.
   */
  private brokenHardLink(): string | undefined {
    const stays = (path: string): boolean =>
      isSame(this.base.entries.get(path)?.node, this.current.get(path));
    return this.base.hardLinks.find(({ path, target }) => stays(path) && !stays(target))?.path;
  }

  private row(path: string): Row {
    const node = this.node(path);
    const base = this.base.entries.get(path);
    const shown = node ?? base?.node ?? { kind: 'folder' };
    const row = {
      ...{ path, name: nameOf(path), parent: parentOf(path), folder: shown.kind === 'folder' },
      ...(shown.modified === undefined ? {} : { modified: shown.modified }),
      mark: this.mark(path, node),
    };
    if (shown.kind === 'folder') {
      return row;
    }
    // The size of some entries is not known (bzip2).
    const size = isSame(shown, base?.node) ? base?.entry.size : shown.size;
    return {
      ...row,
      ...(size === undefined ? {} : { size }),
      ...(shown.link === undefined ? {} : { link: shown.link.target }),
    };
  }

  private mark(path: string, node: Node | undefined): Mark {
    if (node === undefined) {
      return 'D';
    }
    const before = this.base.entries.get(path)?.node;
    if (node.kind === 'file') {
      return before?.kind !== 'file' ? 'A' : isSame(node, before) ? undefined : 'M';
    }
    if (before?.kind !== 'folder' && !this.base.tree.hasChildren(path)) {
      return 'A';
    }
    return this.view().touched.has(path) ? 'contains' : undefined;
  }

  private view(): View {
    this.cachedView ??= this.createView();
    return this.cachedView;
  }

  private createView(): View {
    const { base, current } = this;
    const tree = new PathTree(current.keys());
    const deletes = new Set<string>();
    const adds: AddItem[] = [];
    const touched = new Set<string>();
    let count = 0;
    const touch = (path: string): void => {
      for (const parent of parentsOf(path)) {
        if (touched.has(parent)) {
          break;
        }
        touched.add(parent);
      }
    };
    for (const [path, node] of current) {
      if (isSame(node, base.entries.get(path)?.node)) {
        continue;
      }
      if (node.kind === 'file') {
        adds.push({ path, copy: this.copyOf(node) });
        count += 1;
      } else {
        const wasThere = base.tree.hasChildren(path);
        if (wasThere && tree.hasChildren(path)) {
          continue; // a folder without an own entry
        }
        adds.push({ path });
        count += wasThere || tree.hasChildren(path) ? 0 : 1;
      }
      touch(path);
    }
    for (const [path, { node, entry }] of base.entries) {
      const now = current.get(path);
      // The name of a folder also deletes everything in it, so it must be empty now.
      if (isSame(node, now) || (node.kind === 'folder' && tree.hasChildren(path))) {
        continue;
      }
      entry.rawPaths.forEach((raw) => deletes.add(raw));
      if (node.kind === 'file' ? now?.kind !== 'file' : !base.tree.hasChildren(path)) {
        count += 1;
      }
      touch(path);
    }
    const plan = {
      deletes: [...deletes].sort(compareText),
      adds: adds.sort((a, b) => compareText(a.path, b.path)),
    };
    return { tree, plan, count, touched };
  }
}
