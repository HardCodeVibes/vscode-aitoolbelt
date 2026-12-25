// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// One open archive: its entries, unsaved changes, mode and work folder. No vscode import.
//
// All tabs and file tabs of an archive in this window share one document. The model is the only
// source of truth: a save writes what the model has, whatever VS Code thinks about unsaved changes.

import {
  access,
  constants,
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';

import { type SourceFile, copySources } from './addSources';
import type { Engine } from './engine/client';
import { type ExtractRequest, type ExtractResult, extractContent, extractEntries } from './extract';
import { isInside } from './extractTarget';
import { type ReadOnlyReason, writeSupport } from './formats';
import { ENGLISH, type L10n } from './l10n';
import { ArchiveModel, type Step, withParents } from './model';
import { READ_ONLY_TEXTS } from './protocol';
import { ArchiveError, type OpenedArchive, openArchive } from './reader';
import { type SaveRequest, saveArchive } from './save';
import { type ArchiveBackup, removeWorkDir, touchWorkDirs } from './storage';
import { WorkQueue } from './workQueue';

export interface ArchiveDocumentOptions {
  engine: Engine;
  file: string;
  workDir: string;
  nested: boolean;
  isTrusted: () => boolean;
  /** Entry paths with unsaved text in an open file tab. */
  unsavedTabs: () => readonly string[];
  onChangedOnDisk: SaveRequest['onChangedOnDisk'];
  onCannotKeep: SaveRequest['onCannotKeep'];
  /** Runs before each read, for example to copy the archive from another place to "file". */
  prepare?: () => Promise<void>;
  /**
   * Runs after each save, and the next change waits for it. isOwn: false for Save As. VS Code must
   * know that the save has ended, else it marks the next change as saved.
   */
  afterSave?: (isOwn: boolean) => Promise<void>;
  /** "changedAt" of an earlier document of this archive. No mtime is older. */
  since?: number;
  l10n?: L10n;
}

export type ArchiveState =
  | { kind: 'loading'; percent?: number }
  | { kind: 'password'; wrong: boolean }
  | { kind: 'error'; error: unknown }
  | { kind: 'ready' };

export type ExtractOptions = Omit<
  ExtractRequest,
  'engine' | 'archive' | 'model' | 'password' | 'platform'
>;

/** What a renamed archive takes with it. Only in memory: it has the password. */
export interface ArchiveHandover {
  password: string;
  write: boolean;
  backup?: ArchiveBackup;
}

interface Opened {
  archive: OpenedArchive;
  model: ArchiveModel;
  fileWritable: boolean;
}

type Stamp = OpenedArchive['stamp'];
type Listener<T extends unknown[]> = (...args: T) => void;

function listen<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function failure(text: string): ArchiveError {
  return new ArchiveError('failed', text);
}

/** Undefined when there is no file that we can see. */
async function readStamp(file: string): Promise<Stamp | undefined> {
  const stats = await stat(file).catch(() => undefined);
  return stats === undefined ? undefined : { size: stats.size, mtimeMs: stats.mtimeMs };
}

function isSameStamp(a: Stamp | undefined, b: Stamp | undefined): boolean {
  return a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;
}

/** A save replaces the file, so it also needs the folder. */
async function isWritable(file: string): Promise<boolean> {
  try {
    const real = await realpath(file);
    await access(real, constants.W_OK);
    await access(path.dirname(real), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function isSameFile(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all([a, b].map((file) => realpath(file).catch(() => file)));
  return first === second;
}

/** Do all copied files of a backup still exist in our folders? */
async function hasCopies(changes: unknown, dirs: readonly string[]): Promise<boolean> {
  const { files } = (changes ?? {}) as { files?: unknown };
  for (const file of Array.isArray(files) ? (files as unknown[]) : []) {
    const { copy } = (file ?? {}) as { copy?: unknown };
    if (typeof copy !== 'string' || !dirs.some((dir) => isInside(dir, path.resolve(copy)))) {
      return false;
    }
    const stats = await lstat(copy).catch(() => undefined);
    if (stats?.isFile() !== true) {
      return false;
    }
  }
  return true;
}

export class ArchiveDocument {
  /** With the folders of restored changes. */
  readonly workDirs: string[];
  /** Another program changed or deleted the file while there are unsaved changes. */
  diskChange: 'changed' | 'missing' | undefined;
  /** The changes of the last session do not fit to the archive. Their copied files stay. */
  isRestoreFailed = false;

  private readonly l10n: L10n;
  private readonly queue = new WorkQueue();
  private readonly stopOpen = new AbortController();
  private readonly stopAll = new AbortController();
  private readonly editListeners = new Set<Listener<[label: string, step: Step]>>();
  private readonly changeListeners = new Set<Listener<[paths: readonly string[] | 'all']>>();
  private readonly updateListeners = new Set<Listener<[]>>();
  private readonly times = new Map<string, { content: number; time: number }>();
  private currentFile: string;
  private lastTime: number;
  private lastChange: number | undefined;
  /** No entry is older. It rises when the file on the disk is another one. */
  private oldestTime: number;
  private opened: Opened | undefined;
  private currentState: ArchiveState = { kind: 'loading' };
  /** The file at the last try to read it. */
  private knownStamp: Stamp | undefined;
  private password = '';
  private writeMode = false;
  private waitingChanges = 0;
  private saves = 0;
  /** Changes of the last session that are not in the model yet. */
  private toRestore: unknown;

  constructor(private readonly options: ArchiveDocumentOptions) {
    this.currentFile = options.file;
    this.oldestTime = options.since ?? 0;
    this.lastTime = this.oldestTime;
    this.workDirs = [options.workDir];
    this.l10n = options.l10n ?? ENGLISH;
  }

  /** The path on the disk. It changes when VS Code renames the archive. */
  get file(): string {
    return this.currentFile;
  }

  get write(): boolean {
    return this.writeMode;
  }

  /** Undefined until opened. */
  get model(): ArchiveModel | undefined {
    return this.opened?.model;
  }

  get archive(): OpenedArchive | undefined {
    return this.opened?.archive;
  }

  get state(): ArchiveState {
    return this.currentState;
  }

  /** There are changes that are not in the file, also when they wait for the password. */
  get hasUnsavedChanges(): boolean {
    return this.toRestore !== undefined || this.opened?.model.dirty === true;
  }

  /** True until VS Code knows that the save has ended. */
  get isSaving(): boolean {
    return this.saves > 0;
  }

  /** Why the archive cannot be written, or undefined. */
  get readOnlyReason(): ReadOnlyReason | undefined {
    if (this.opened === undefined) {
      return undefined;
    }
    const { archive, fileWritable } = this.opened;
    const { type, packedIn, split, warning, readOnly, listedFile } = archive;
    const support = writeSupport({
      ...{ type, split, fileWritable, warning: warning !== undefined },
      // The real file behind a link.
      fileName: path.basename(packedIn === undefined ? listedFile : this.file),
      ...{ nested: this.options.nested, trusted: this.options.isTrusted() },
      ...(packedIn === undefined ? {} : { packedIn }),
      ...(readOnly === undefined ? {} : { readOnly }),
    });
    return support.ok ? undefined : support.reason;
  }

  /** Does nothing when the archive is open. Rejects like openArchive; "state" has the reason too. */
  open(password?: string): Promise<void> {
    return this.queue.write(async () => {
      if (this.currentState.kind !== 'ready') {
        await this.read(password ?? this.password);
      }
    });
  }

  /** Unsaved changes of the last session. They get into the model when the archive is open. */
  restore({ workDirs, changes }: ArchiveBackup): Promise<void> {
    this.workDirs.push(...workDirs);
    return this.queue.change(async () => {
      if (this.hasUnsavedChanges) {
        // Another tab of this archive came first. Its changes are mostly the same ones.
        if (JSON.stringify(this.backup()) !== JSON.stringify(changes)) {
          await this.failRestore();
        }
      } else {
        this.toRestore = changes;
        if (this.opened !== undefined && this.currentState.kind === 'ready') {
          await this.applyRestored(this.opened.model);
          this.emitChange('all');
        }
      }
      this.emitUpdate();
    });
  }

  /** Another document uses the files of this one now. */
  leaveFiles(): void {
    this.workDirs.length = 0;
  }

  /**
   * The same archive has another path now. Changes, mode, password and undo steps stay. If the file
   * is not the same anymore, checkDisk() sees it.
   */
  moveTo(file: string): Promise<void> {
    return this.queue.change(async () => {
      this.currentFile = file;
      const { opened } = this;
      if (opened === undefined || this.currentState.kind !== 'ready' || opened.archive.split) {
        // The next open() reads it from the new place, for example with the new names of its parts.
        this.setState({ kind: 'loading' });
        return;
      }
      const { archive } = opened;
      const listedFile =
        archive.packedIn === undefined
          ? await realpath(file).catch(() => file)
          : archive.listedFile;
      this.opened = {
        ...opened,
        ...{ archive: { ...archive, file, listedFile }, fileWritable: await isWritable(file) },
      };
      this.diskChange = undefined;
      // The type of some archives depends on the name.
      this.writeMode &&= this.readOnlyReason === undefined;
      this.refresh();
    });
  }

  /** For an archive that replaces another open one: gives everything to that document. */
  release(): Promise<ArchiveHandover> {
    return this.queue.change(() => {
      const { password, writeMode: write } = this;
      if (!this.hasUnsavedChanges) {
        return { password, write };
      }
      const backup = { workDirs: [...this.workDirs], changes: this.backup() };
      this.leaveFiles();
      this.toRestore = undefined;
      this.opened?.model.revert(this.opened.archive.entries);
      this.writeMode = false;
      this.emitUpdate();
      return { password, write, backup };
    });
  }

  /** The other side of release(). Own changes belong to a file that was replaced, so they go. */
  adopt({ password, write, backup }: ArchiveHandover): Promise<void> {
    if (backup !== undefined) {
      this.workDirs.push(...backup.workDirs);
    }
    return this.queue.write(async () => {
      this.toRestore = backup?.changes;
      this.opened?.model.revert(this.opened.archive.entries);
      await this.read(password);
      if (write && this.readOnlyReason === undefined) {
        this.writeMode = true;
        this.emitChange('all');
        this.emitUpdate();
      }
    });
  }

  private async read(password: string): Promise<void> {
    const { engine, prepare } = this.options;
    const before = this.opened;
    this.setState({ kind: 'loading' });
    try {
      await prepare?.();
      const stamp = await readStamp(this.file);
      this.knownStamp = stamp;
      const archive = await openArchive(engine, {
        ...{ file: this.file, workDir: this.options.workDir, password },
        signal: AbortSignal.any([this.stopOpen.signal, this.stopAll.signal]),
        onProgress: (percent) => {
          this.setState({ kind: 'loading', percent });
        },
      });
      this.knownStamp = archive.stamp;
      const fileWritable = await isWritable(this.file);
      const model = before?.model ?? new ArchiveModel(archive.entries);
      // The steps that VS Code knows belong to this model, so it stays.
      before?.model.revert(archive.entries);
      this.opened = { archive, model, fileWritable };
      this.password = password;
      if (before !== undefined) {
        await this.removeOldTar(before.archive);
        if (!isSameStamp(before.archive.stamp, archive.stamp)) {
          this.renewTimes();
        }
      }
    } catch (error) {
      const code = error instanceof ArchiveError ? error.code : undefined;
      this.setState(
        code === 'passwordNeeded' || code === 'wrongPassword'
          ? { kind: 'password', wrong: code === 'wrongPassword' }
          : { kind: 'error', error },
      );
      throw error;
    }
    this.diskChange = undefined;
    await this.applyRestored(this.opened.model);
    if (this.readOnlyReason !== undefined) {
      this.writeMode = false;
    }
    this.setState({ kind: 'ready' });
    this.emitChange('all');
  }

  private async applyRestored(model: ArchiveModel): Promise<void> {
    if (this.toRestore === undefined) {
      return;
    }
    if ((await hasCopies(this.toRestore, this.workDirs)) && model.applyBackup(this.toRestore)) {
      this.toRestore = undefined;
      this.isRestoreFailed = false;
      this.writeMode = this.readOnlyReason === undefined;
    } else {
      await this.failRestore();
    }
  }

  private async failRestore(): Promise<void> {
    this.isRestoreFailed = true;
    // The user has 30 days from now to get the files.
    await touchWorkDirs(this.workDirs);
  }

  /** Refused (false) with unsaved changes or unsaved file tabs. */
  setWrite(write: boolean): boolean {
    if (write === this.writeMode) {
      return true;
    }
    const isAllowed = write
      ? this.currentState.kind === 'ready' && this.readOnlyReason === undefined
      : this.opened?.model.dirty !== true &&
        this.waitingChanges === 0 &&
        this.options.unsavedTabs().length === 0;
    if (isAllowed) {
      this.writeMode = write;
      this.emitChange('all');
      this.emitUpdate();
    }
    return isAllowed;
  }

  /** Runs changes one after the other. A change waits while a save runs. */
  async change(label: string, action: (model: ArchiveModel) => Step): Promise<void> {
    await this.runChange(label, action, true);
  }

  private async runChange(
    label: string,
    action: (model: ArchiveModel) => Step,
    checkTabs: boolean,
  ): Promise<Step> {
    this.writable();
    this.waitingChanges += 1;
    try {
      return await this.queue.change(() => {
        // The archive can be another one after the wait.
        const step = action(this.writable().model);
        if (step.paths.length === 0) {
          return step;
        }
        const tabs = new Set(checkTabs ? this.options.unsavedTabs() : []);
        const blocked = step.paths.find((entry) => tabs.has(entry));
        if (blocked !== undefined) {
          step.undo();
          throw failure(
            this.l10n.t(
              '"{0}" has unsaved text in an open tab. Save or close this file first.',
              blocked,
            ),
          );
        }
        this.touch(step.paths);
        this.editListeners.forEach((listener) => {
          listener(label, step);
        });
        this.emitChange(step.paths);
        return step;
      });
    } finally {
      this.waitingChanges -= 1;
      this.emitUpdate();
    }
  }

  /** Undo or redo of a step from onDidEdit. 'lost': nothing changed. */
  applyStep(step: Step, direction: 'undo' | 'redo'): Promise<'done' | 'lost'> {
    return this.queue.change(() => {
      const result =
        this.opened === undefined || this.currentState.kind !== 'ready'
          ? 'lost'
          : direction === 'undo'
            ? step.undo()
            : step.redo();
      if (result === 'done') {
        this.touch(step.paths);
        // An undo after a save is a new change, so the user must see that it can be saved.
        this.writeMode ||= this.opened?.model.dirty === true;
        this.emitChange(step.paths);
      }
      this.emitUpdate();
      return result;
    });
  }

  /**
   * Copies the files at once, and adds them in one step. Existing files are replaced. onAdded runs
   * before the listeners.
   */
  async addFiles(
    label: string,
    files: readonly SourceFile[],
    emptyFolders: readonly string[],
    signal?: AbortSignal,
    onProgress?: (percent: number) => void,
    onAdded?: () => void,
  ): Promise<void> {
    this.writable();
    const dir = await mkdtemp(path.join(this.options.workDir, 'add-'));
    try {
      const copies = await copySources(files, dir, {
        ...{ signal: this.signalFor(signal), onProgress },
        failed: (source) => this.l10n.t('Could not copy "{0}".', source),
      });
      await this.change(label, (model) => {
        const step = model.addFiles(copies, emptyFolders);
        onAdded?.();
        return step;
      });
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** target: for Save As. An error keeps the file and all changes. */
  async save(
    target?: string,
    signal?: AbortSignal,
    onProgress?: (percent: number) => void,
  ): Promise<void> {
    this.saves += 1;
    let isDone = false;
    try {
      await this.queue.write(
        () => this.runSave(target, this.signalFor(signal), onProgress),
        async (isOwn) => {
          try {
            await this.options.afterSave?.(isOwn);
          } finally {
            this.saves -= 1;
          }
        },
      );
      isDone = true;
    } finally {
      if (!isDone) {
        this.saves -= 1;
      }
    }
  }

  /** Returns false for Save As. */
  private async runSave(
    target: string | undefined,
    signal: AbortSignal,
    onProgress?: (percent: number) => void,
  ): Promise<boolean> {
    const isOwn = target === undefined || (await isSameFile(target, this.file));
    if (this.currentState.kind !== 'ready' && isOwn && !this.hasUnsavedChanges) {
      return true;
    }
    const opened = this.ready();
    const { archive, model } = opened;
    if (isOwn && model.dirty && !this.options.isTrusted()) {
      throw failure(this.l10n.t(READ_ONLY_TEXTS.untrusted));
    }
    const { engine, onChangedOnDisk, onCannotKeep } = this.options;
    // The result of Save As is not used, so all its files can go.
    const workDir = isOwn
      ? this.options.workDir
      : await mkdtemp(path.join(this.options.workDir, 'save-as-'));
    let mergedVersions = 0;
    try {
      const saved = await saveArchive({
        ...{ engine, archive, model, workDir, signal, onCannotKeep },
        ...{ target: target ?? this.file, password: this.password },
        ...(onProgress === undefined ? {} : { onProgress }),
        onChangedOnDisk: async () => {
          const isAgreed = await onChangedOnDisk();
          mergedVersions += isAgreed ? 1 : 0;
          return isAgreed;
        },
      });
      if (isOwn && saved !== archive) {
        this.opened = { ...opened, archive: { ...saved, file: this.file } };
        this.knownStamp = saved.stamp;
        this.diskChange = undefined;
        await this.removeOldTar(archive);
      }
    } finally {
      if (!isOwn) {
        await removeWorkDir(workDir);
      }
    }
    if (isOwn) {
      // The user went on without these changes.
      this.toRestore = undefined;
      if (mergedVersions > 0) {
        this.renewTimes();
        this.emitChange('all');
      }
      this.emitUpdate();
    }
    return isOwn;
  }

  /** Drops all changes and reads the file again. */
  revert(): Promise<void> {
    return this.queue.write(async () => {
      this.toRestore = undefined;
      if (this.opened === undefined) {
        this.emitUpdate();
        return;
      }
      // First from the known list: the changes must also go when the file cannot be read.
      this.opened.model.revert(this.opened.archive.entries);
      await this.read(this.password);
    });
  }

  /** For a copy when its source has other content. A copy is read-only, so no changes can get lost. */
  reload(): Promise<void> {
    return this.queue.write(async () => {
      if (!this.stopOpen.signal.aborted) {
        await this.read(this.password);
      }
    });
  }

  /** Another program may have changed the file. Without unsaved changes it is read again. */
  async checkDisk(): Promise<void> {
    const isWaiting = this.opened === undefined && this.currentState.kind !== 'error';
    if (this.stopOpen.signal.aborted || isWaiting) {
      return;
    }
    if (isSameStamp(await readStamp(this.file), this.knownStamp)) {
      this.setDiskChange(undefined);
      return;
    }
    await this.queue.write(async () => {
      // Our own save may have ended in the meantime.
      const stamp = await readStamp(this.file);
      if (this.stopOpen.signal.aborted || isSameStamp(stamp, this.knownStamp)) {
        this.setDiskChange(undefined);
      } else if (stamp === undefined) {
        this.setDiskChange('missing');
      } else if (this.currentState.kind === 'ready' && this.opened?.model.dirty === true) {
        this.setDiskChange('changed');
      } else {
        // The state shows an error.
        await this.read(this.password).catch(() => undefined);
      }
    });
  }

  private setDiskChange(change: 'changed' | 'missing' | undefined): void {
    if (this.diskChange !== change) {
      this.diskChange = change;
      this.emitUpdate();
    }
  }

  extract(options: ExtractOptions): Promise<ExtractResult> {
    return this.queue.read(() => {
      const { archive, model } = this.ready();
      return extractEntries({
        ...options,
        ...{ engine: this.options.engine, archive, model },
        ...{ password: this.password, platform: process.platform },
        signal: this.signalFor(options.signal),
      });
    });
  }

  /** The content with unsaved changes. */
  async readContent(entry: string): Promise<Uint8Array> {
    await this.checkDisk();
    return this.queue.read(async () => {
      const { model } = this.ready();
      const node = model.node(entry);
      if (node?.kind !== 'file') {
        throw failure(this.l10n.t('There is no file "{0}" in the archive.', entry));
      }
      const place = model.place(node.content);
      if (place.in === 'lost') {
        throw failure(this.l10n.t('The content of "{0}" was not kept.', entry));
      }
      return place.in === 'copy' ? readFile(place.file) : this.extractBytes(place.rawPath);
    });
  }

  private async extractBytes(rawPath: string, password = this.password): Promise<Uint8Array> {
    const dir = await mkdtemp(path.join(this.options.workDir, 'read-'));
    try {
      const outFile = path.join(dir, 'file');
      const { engine } = this.options;
      const { archive } = this.ready();
      await extractContent({
        ...{ engine, archive, rawPath, outFile, password },
        signal: this.stopAll.signal,
      });
      return await readFile(outFile);
    } finally {
      await removeWorkDir(dir);
    }
  }

  /**
   * One undo step, for the text of an open file tab. Use applyStep() to take it back. check: runs
   * directly before the change, after the wait for other work. When it throws, nothing changes.
   */
  async writeContent(
    entry: string,
    bytes: Uint8Array,
    check: () => void = () => undefined,
  ): Promise<Step> {
    this.writable();
    const dir = await mkdtemp(path.join(this.options.workDir, 'edit-'));
    try {
      const copy = path.join(dir, 'file');
      await writeFile(copy, bytes);
      const label = this.l10n.t('Edit {0}', path.posix.basename(entry));
      const file = { copy, size: bytes.byteLength, modified: Date.now() };
      const change = (model: ArchiveModel): Step => {
        check();
        return model.edit(entry, file);
      };
      return await this.runChange(label, change, false);
    } catch (error) {
      await removeWorkDir(dir);
      throw error;
    }
  }

  /**
   * For an archive that shows its names without the password. Returns false when the password does
   * not open the smallest encrypted file.
   */
  unlock(password: string): Promise<boolean> {
    return this.queue.read(async () => {
      const [smallest] = this.ready()
        .archive.entries.filter(
          ({ encrypted, link, size = 0 }) => encrypted && link === undefined && size > 0,
        )
        .sort((a, b) => (a.size ?? 0) - (b.size ?? 0));
      const rawPath = smallest?.rawPaths.at(-1);
      try {
        if (rawPath !== undefined) {
          await this.extractBytes(rawPath, password);
        }
      } catch (error) {
        if (
          error instanceof ArchiveError &&
          ['passwordNeeded', 'wrongPassword'].includes(error.code)
        ) {
          return false;
        }
        throw error;
      }
      this.password = password;
      return true;
    });
  }

  /** Later after every change of the entry, also undo. 0 when there is no such entry. */
  mtime(entry: string): number {
    const node = this.opened?.model.node(entry);
    if (node === undefined) {
      return 0;
    }
    const content = node.kind === 'file' ? node.content : -1;
    let known = this.times.get(entry);
    if (known?.content !== content) {
      const time =
        known === undefined
          ? Math.max(Math.floor(node.modified ?? 0), this.oldestTime)
          : this.nextTime();
      known = { content, time };
      this.times.set(entry, known);
    }
    this.lastTime = Math.max(this.lastTime, known.time);
    return known.time;
  }

  private nextTime(): number {
    this.lastTime = Math.max(Date.now(), this.lastTime + 1);
    this.lastChange = this.lastTime;
    return this.lastTime;
  }

  /** The mtime of the last change, or undefined when nothing has changed. */
  get changedAt(): number | undefined {
    return this.lastChange;
  }

  private touch(entries: readonly string[]): void {
    const time = this.nextTime();
    for (const entry of withParents(entries)) {
      const node = this.opened?.model.node(entry);
      this.times.set(entry, { content: node?.kind === 'file' ? node.content : -1, time });
    }
  }

  private renewTimes(): void {
    this.times.clear();
    this.oldestTime = this.nextTime();
  }

  /** The unsaved changes as JSON data, without the password. */
  backup(): unknown {
    const model = this.opened?.model;
    return model?.dirty === true ? model.toBackup() : (this.toRestore ?? model?.toBackup());
  }

  /** Both return a function that removes the listener. */
  onDidEdit(listener: (label: string, step: Step) => void): () => void {
    return listen(this.editListeners, listener);
  }

  /** The content or the rights of these entries are other ones now. */
  onDidChange(listener: (paths: readonly string[] | 'all') => void): () => void {
    return listen(this.changeListeners, listener);
  }

  /** Something that a tab shows is another one now. */
  onDidUpdate(listener: () => void): () => void {
    return listen(this.updateListeners, listener);
  }

  /** For example after the workspace became trusted. */
  refresh(): void {
    this.emitChange('all');
    this.emitUpdate();
  }

  /** The tab is closed. Running work may end, then the work folders go. */
  async dispose(): Promise<void> {
    this.stopOpen.abort();
    await this.queue.idle();
    if (!this.isRestoreFailed) {
      await this.removeWorkDirs();
    }
  }

  /** VS Code ends. All work stops, and unsaved changes stay for the next start. */
  async shutdown(): Promise<void> {
    this.stopOpen.abort();
    this.stopAll.abort();
    await this.queue.idle();
    if (!this.hasUnsavedChanges && !this.isRestoreFailed) {
      await this.removeWorkDirs();
    }
  }

  private async removeWorkDirs(): Promise<void> {
    await Promise.all(this.workDirs.map(removeWorkDir));
  }

  /** The unpacked tar of an older version. Nothing reads it anymore. */
  private async removeOldTar({ packedIn, listedFile }: OpenedArchive): Promise<void> {
    if (packedIn !== undefined && listedFile !== this.opened?.archive.listedFile) {
      await removeWorkDir(path.dirname(listedFile));
    }
  }

  private ready(): Opened {
    const state = this.currentState;
    if (state.kind === 'ready' && this.opened !== undefined) {
      return this.opened;
    }
    if (state.kind === 'error') {
      throw state.error;
    }
    throw state.kind === 'password'
      ? new ArchiveError('passwordNeeded', this.l10n.t('This archive needs a password.'))
      : failure(this.l10n.t('The archive is not open.'));
  }

  private writable(): Opened {
    const opened = this.ready();
    if (!this.writeMode) {
      throw failure(this.l10n.t('The archive is in Read-only mode. Switch to Write first.'));
    }
    return opened;
  }

  private signalFor(signal: AbortSignal | undefined): AbortSignal {
    return signal === undefined
      ? this.stopAll.signal
      : AbortSignal.any([signal, this.stopAll.signal]);
  }

  private setState(state: ArchiveState): void {
    this.currentState = state;
    this.emitUpdate();
  }

  private emitChange(paths: readonly string[] | 'all'): void {
    this.changeListeners.forEach((listener) => {
      listener(paths);
    });
  }

  private emitUpdate(): void {
    this.updateListeners.forEach((listener) => {
      listener();
    });
  }
}
