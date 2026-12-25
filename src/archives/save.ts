// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Writes the changes of the model into the archive. No vscode import.
//
// This code replaces files of the user. All work happens on a copy. Only a copy that 7-Zip has
// tested, and whose list is the expected one, takes the place of the original with one rename. So
// after any error the original is still there, and the model still has all changes.

import type { Stats } from 'node:fs';
import {
  access,
  chmod,
  constants,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { readOnlyText } from './archiveView';
import { addJob, deleteBatches, deleteJob, packJob, testJob } from './commands';
import { CanceledError, type Engine, type EngineOptions } from './engine/client';
import type { SevenZipJob } from './engine/core';
import { LOW_SPACE, extractContent, extractContents, readFreeSpace } from './extract';
import { errorCode, orMissing } from './extractTarget';
import { type PackType, type WriteType, writeSupport } from './formats';
import type { ArchiveModel, SavePlan } from './model';
import {
  ArchiveError,
  type OpenedArchive,
  STOPPED,
  hidesNames,
  jobError,
  openArchive,
  toArchiveError,
} from './reader';
import { SaveCheckError, checkEntries, expectEntries, fitPlan } from './saveCheck';
import { withCopies } from './saveCopies';
import { addGlobalHeader, readGlobalHeader } from './tar';

export { SaveCheckError } from './saveCheck';

export interface SaveRequest {
  engine: Engine;
  archive: OpenedArchive;
  model: ArchiveModel;
  /** The archive itself, or the file of Save As. Save As does not change the model. */
  target: string;
  workDir: string;
  password: string;
  /**
   * The archive changed on disk since it was opened. With true the changes go into the new
   * version, so nothing of the other program is lost, except what the user replaced or deleted.
   * Also called when the file of Save As changed during the save. With true it is replaced.
   */
  onChangedOnDisk: () => Promise<boolean>;
  /** Some old content cannot be kept for undo, mostly because there is not enough space. */
  onCannotKeep: () => Promise<boolean>;
  freeSpace?: (dir: string) => Promise<number>; // default: fs.statfs
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

type Stamp = OpenedArchive['stamp'];

interface Target {
  file: string; // a real path
  /** The target is the archive itself, maybe through a link. */
  isArchive: boolean;
  /** The file that is there now. */
  existing?: Stats;
}

interface Context {
  request: SaveRequest;
  freeSpace: (dir: string) => Promise<number>;
  /** The real file of the archive. */
  original: string;
  target: Target;
  /** What the user has changed. */
  plan: SavePlan;
}

/** One version of the archive with the changes for it. */
interface Source {
  archive: OpenedArchive;
  plan: SavePlan;
}

const PACK_ENDINGS: Record<PackType, string> = { gzip: 'tar.gz', bzip2: 'tar.bz2', xz: 'tar.xz' };
/** On Windows a virus scanner can lock a file for a short time. About one second in total. */
const RENAME_WAITS = [50, 100, 200, 300, 400];
const MAX_NAME_BYTES = 255;

/**
 * Normal save: the model is updated with model.saved(...). On failure the model and the file are
 * unchanged. Rejects with ArchiveError, SaveCheckError or CanceledError. The kept content for undo
 * is in workDir. The caller must not change the model while this runs.
 */
export async function saveArchive(request: SaveRequest): Promise<OpenedArchive> {
  try {
    return await save(request);
  } catch (error) {
    throw error instanceof SaveCheckError ? error : toArchiveError(error, request.password);
  }
}

async function save(request: SaveRequest): Promise<OpenedArchive> {
  const { archive, model, workDir } = request;
  checkAbort(request);
  const original = await orMissing(realpath(archive.file));
  if (original === undefined) {
    throw missingArchive();
  }
  if (archive.packedIn === undefined && archive.listedFile !== original) {
    throw new ArchiveError('failed', (l10n) =>
      l10n.t('The link to the archive leads to another file now.'),
    );
  }
  const plan = model.savePlan();
  let target = await findTarget(request.target, original);
  if (!hasChanges(plan) && target.isArchive) {
    return archive;
  }
  checkSupport(archive, plan, original);
  const freeSpace = request.freeSpace ?? readFreeSpace;
  const scratch = await mkdtemp(path.join(workDir, 'save-'));
  let saved: OpenedArchive | undefined;
  try {
    let source: Source = { archive, plan };
    // Each new round needs an answer of the user.
    for (let round = 0; saved === undefined; round += 1) {
      const dir = path.join(scratch, String(round));
      await mkdir(dir);
      const changed = !isSameStamp(await stampOf(original), source.archive.stamp);
      if (changed || round > 0) {
        // Before the question: a change after it must be noticed.
        target = await findTarget(request.target, original);
        if (!(await request.onChangedOnDisk())) {
          throw new CanceledError();
        }
      }
      const context: Context = { request, freeSpace, original, target, plan };
      if (changed) {
        source = await readAgain(context, dir);
      }
      saved = await writeAndReplace(context, source, dir);
    }
    return saved;
  } finally {
    if (saved === undefined) {
      await removeQuietly(scratch);
    }
  }
}

function hasChanges({ deletes, adds }: SavePlan): boolean {
  return deletes.length + adds.length > 0;
}

function checkAbort({ signal }: SaveRequest): void {
  if (signal?.aborted === true) {
    throw new CanceledError();
  }
}

function missingArchive(): ArchiveError {
  return new ArchiveError('failed', (l10n) => l10n.t('The archive does not exist anymore.'));
}

async function stampOf(file: string): Promise<Stamp> {
  const { size, mtimeMs } = await statOriginal(file);
  return { size, mtimeMs };
}

function isSameStamp(a: Stamp, b: Stamp): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/** A problem here must not hide the real error, or make a finished save fail. */
async function removeQuietly(place: string): Promise<void> {
  await rm(place, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

async function findTarget(wanted: string, original: string): Promise<Target> {
  const found = await orMissing(realpath(wanted));
  if (found === undefined) {
    if ((await orMissing(lstat(wanted))) !== undefined) {
      throw new ArchiveError('failed', (l10n) =>
        l10n.t('The target is a link to a file that does not exist.'),
      );
    }
    const folder = await realpath(path.dirname(wanted));
    return { file: path.join(folder, path.basename(wanted)), isArchive: false };
  }
  const existing = await stat(found);
  if (!existing.isFile()) {
    throw new ArchiveError('failed', (l10n) => l10n.t('The target is not a file.'));
  }
  // A rename would also replace a write-protected file.
  await access(found, constants.W_OK);
  return { file: found, isArchive: found === original, existing };
}

function checkSupport(archive: OpenedArchive, plan: SavePlan, original: string): void {
  if (!hasChanges(plan)) {
    // Save As only copies the file, so every type works. But this is only one part of several.
    if (archive.split) {
      throw new ArchiveError('failed', (l10n) =>
        l10n.t('An archive with several parts cannot be saved as one file.'),
      );
    }
    return;
  }
  const support = writeSupport({
    ...{ type: archive.type, fileName: path.basename(original), split: archive.split },
    ...(archive.packedIn === undefined ? {} : { packedIn: archive.packedIn }),
    warning: archive.warning !== undefined,
    ...(archive.readOnly === undefined ? {} : { readOnly: archive.readOnly }),
    // The caller knows these.
    ...{ nested: false, fileWritable: true, trusted: true },
  });
  if (!support.ok) {
    throw new ArchiveError('failed', (l10n) => readOnlyText(l10n, support.reason, archive));
  }
}

/** The archive changed on disk, and the user agreed to use the new version. */
async function readAgain(context: Context, dir: string): Promise<Source> {
  const { request, original, plan } = context;
  const { engine, password } = request;
  const { file } = request.archive;
  const options = { file, workDir: dir, password, ...signalOf(request) };
  const archive = await openArchive(engine, options);
  checkSupport(archive, plan, original);
  return { archive, plan: fitPlan(plan, archive.entries) };
}

function signalOf({ signal }: SaveRequest): EngineOptions {
  return signal === undefined ? {} : { signal };
}

/** Returns undefined when another program wrote one of the files. Then nothing is replaced. */
async function writeAndReplace(
  context: Context,
  source: Source,
  dir: string,
): Promise<OpenedArchive | undefined> {
  const { request, target } = context;
  const { archive } = source;
  // Only we can open this folder, so nobody else can read a copy of a private archive.
  const temporary = await mkdtemp(path.join(path.dirname(target.file), '.aitoolbelt-save-'));
  // 7-Zip needs the ending of the type.
  const file = path.join(temporary, 'archive.' + endingOf(archive));
  let written: Written;
  let stamp: Stamp;
  try {
    written = hasChanges(source.plan)
      ? await writeChanged(context, source, file, dir)
      : await copyUnchanged(context, archive, file);
    stamp = await finishFile(context, file);
    if (JSON.stringify(request.model.savePlan()) !== JSON.stringify(context.plan)) {
      throw new ArchiveError('failed', (l10n) =>
        l10n.t('The archive was changed while it was saved. Save it again.'),
      );
    }
    if (!(await replace(context, archive.stamp, file))) {
      return undefined;
    }
  } finally {
    await removeQuietly(temporary);
  }
  // The save is complete. From here on nothing may fail.
  const { opened, kept } = written;
  if (target.isArchive) {
    request.model.saved(opened.entries, kept);
  }
  return {
    ...opened,
    file: request.target,
    listedFile: opened.packedIn === undefined ? target.file : opened.listedFile,
    stamp,
  };
}

interface Written {
  opened: OpenedArchive;
  kept: ReadonlyMap<number, string>;
}

function endingOf({ type, packedIn }: OpenedArchive): string {
  if (packedIn !== undefined) {
    return PACK_ENDINGS[packedIn.toLowerCase() as PackType];
  }
  return type.toLowerCase();
}

/** The copy must be writable, also when the original is not. */
async function copyForWork(from: string, to: string): Promise<void> {
  await copyFile(from, to, constants.COPYFILE_EXCL);
  await chmod(to, 0o600);
}

async function checkSpace(context: Context, dir: string, needed: number): Promise<void> {
  if ((await context.freeSpace(dir)) < needed) {
    throw new ArchiveError('noSpace');
  }
}

async function copyUnchanged(
  context: Context,
  archive: OpenedArchive,
  file: string,
): Promise<Written> {
  await checkSpace(context, path.dirname(file), archive.stamp.size);
  await copyForWork(context.original, file);
  return { opened: archive, kept: new Map() };
}

/** Writes the changed archive to "file" and checks it. */
async function writeChanged(
  context: Context,
  { archive, plan }: Source,
  file: string,
  dir: string,
): Promise<Written> {
  const { request, target } = context;
  const { engine, model, password } = request;
  const { listedFile, entries, packedIn } = archive;
  const type = archive.type.toLowerCase() as WriteType;
  const packType = packedIn?.toLowerCase() as PackType | undefined;
  await checkPassword(context, archive);
  if (type === 'zip' && plan.adds.length > 0 && !/^[ -~]*$/.test(password)) {
    throw new ArchiveError('failed', (l10n) =>
      l10n.t(
        '7-Zip cannot add files to this zip file, because its password has special characters.',
      ),
    );
  }

  // The tar in a tar.gz is changed in the work folder.
  const packDir = path.join(dir, 'pack');
  const changed =
    packType === undefined ? file : path.join(packDir, innerName(path.basename(target.file)));
  await mkdir(packDir);
  await checkSpace(context, path.dirname(changed), await neededSpace(listedFile, type, plan));

  const batches = deleteBatches(type, entries, plan.deletes);
  // The test job is always there.
  const others = [target.isArchive, plan.adds.length > 0, packType !== undefined, true];
  const options = progressOf(request, batches.length + others.filter(Boolean).length);
  const kept = target.isArchive
    ? await keepContent(context, archive, path.join(dir, 'kept'), options)
    : new Map<number, string>();
  checkAbort(request);

  await copyForWork(listedFile, changed);
  for (const names of batches) {
    await run(context, changed, deleteJob(changed, type, names, password), options());
  }
  const hideNames =
    type === '7z' && password !== '' && (entries.length === 0 || (await hidesNames(listedFile)));
  if (plan.adds.length > 0) {
    const secret = entries.filter(({ encrypted }) => encrypted);
    const aes = secret.length === 0 || secret.some(({ method }) => method.includes('AES'));
    const addDir = path.join(dir, 'adds');
    await mkdir(addDir);
    await withCopies(plan.adds, model, addDir, async (adds) => {
      const job = addJob(changed, type, adds, password, aes, hideNames);
      await run(context, changed, job, options());
    });
    await removeQuietly(addDir);
  }
  // 7-Zip drops it.
  const globalHeader = type === 'tar' ? await readGlobalHeader(listedFile) : undefined;
  if (globalHeader !== undefined) {
    await addGlobalHeader(changed, globalHeader, request.signal).catch((error: unknown) => {
      checkAbort(request);
      throw error;
    });
  }
  if (packType !== undefined) {
    await run(context, file, packJob(packType, changed, file), options());
  }
  await removeQuietly(packDir);

  await run(context, file, testJob(file, password), options());
  const opened = await openArchive(engine, {
    ...{ file, workDir: dir, password },
    ...signalOf(request),
  });
  if (
    opened.type !== archive.type ||
    opened.packedIn !== packedIn ||
    opened.split ||
    opened.warning !== undefined ||
    opened.readOnly !== undefined
  ) {
    throw new SaveCheckError((l10n) =>
      l10n.t('"{0}" has another type or a warning.', path.basename(target.file)),
    );
  }
  const encrypts = password !== '' && (type === '7z' || type === 'zip');
  checkEntries(expectEntries(entries, plan, model, encrypts), opened.entries);
  if (globalHeader !== undefined) {
    const written = await readGlobalHeader(opened.listedFile);
    if (written?.equals(globalHeader) !== true) {
      throw new SaveCheckError((l10n) =>
        l10n.t('"{0}" has another global header.', path.basename(target.file)),
      );
    }
  }
  // Without a file the 7z has no list that could be hidden.
  if (hideNames && opened.entries.some(({ size = 0 }) => size > 0) && !(await hidesNames(file))) {
    throw new SaveCheckError((l10n) =>
      l10n.t('"{0}" does not hide its names.', path.basename(target.file)),
    );
  }
  return { opened, kept };
}

/** gzip stores this name. It must end with .tar, so that the archive opens as a tar again. */
function innerName(name: string): string {
  const stem = name.replace(/(\.tar)?\.[^.]+$/i, '') || 'archive';
  return Buffer.byteLength(stem + '.tar') > MAX_NAME_BYTES ? 'archive.tar' : stem + '.tar';
}

/** Less than this is never enough. When it is still too small, 7-Zip aborts later. */
async function neededSpace(file: string, type: WriteType, { adds }: SavePlan): Promise<number> {
  let needed = (await stat(file)).size;
  for (const { copy } of adds) {
    // Also for other types: a missing copy must stop the save before the work.
    const size = copy === undefined ? 0 : (await stat(copy)).size;
    needed += type === 'tar' ? size : 0;
  }
  return needed;
}

/** Gives the options for the next job. The values of all jobs together go from 0 to 100. */
function progressOf(request: SaveRequest, jobs: number): () => EngineOptions {
  let done = 0;
  let last = -1;
  return () => {
    const before = done;
    done += 1;
    return {
      ...signalOf(request),
      onProgress: (percent) => {
        const total = Math.min(Math.floor((before * 100 + percent) / jobs), 100);
        if (total > last) {
          last = total;
          request.onProgress?.(total);
        }
      },
    };
  };
}

/** Only the exit code 0 is good here. "file" is what the job writes or tests. */
async function run(
  context: Context,
  file: string,
  job: SevenZipJob,
  options: EngineOptions,
): Promise<void> {
  const { engine, password } = context.request;
  const result = await engine(job, options);
  if (result.code === 0) {
    return;
  }
  // On a full disk 7-Zip aborts without a text.
  if (result.code === 'aborted' && (await context.freeSpace(path.dirname(file))) < LOW_SPACE) {
    throw new ArchiveError('noSpace');
  }
  if (result.code === 'aborted') {
    // The password is right, so jobError must not guess.
    throw new ArchiveError('failed', STOPPED);
  }
  throw await jobError(file, password, job, result);
}

/** 7-Zip would add files with a second password. So the password must open an existing file. */
async function checkPassword(context: Context, archive: OpenedArchive): Promise<void> {
  const { request, freeSpace } = context;
  const { engine, password, workDir } = request;
  const encrypted = archive.entries.filter((entry) => entry.encrypted);
  if (encrypted.length === 0) {
    return;
  }
  // An empty file cannot show that the password is right.
  const [smallest] = encrypted
    .filter(({ link, size = 0 }) => link === undefined && size > 0)
    .sort((a, b) => (a.size ?? 0) - (b.size ?? 0));
  const rawPath = smallest?.rawPaths.at(-1);
  if (rawPath === undefined) {
    const job = testJob(archive.listedFile, password);
    await run(context, archive.listedFile, job, signalOf(request));
    return;
  }
  const dir = await mkdtemp(path.join(workDir, 'password-'));
  try {
    const outFile = path.join(dir, 'file');
    const options = { engine, archive, rawPath, outFile, password, freeSpace };
    await extractContent({ ...options, ...signalOf(request) });
  } finally {
    await removeQuietly(dir);
  }
}

/** Copies the content that this save removes from the archive, for undo after the save. */
async function keepContent(
  context: Context,
  archive: OpenedArchive,
  outDir: string,
  options: () => EngineOptions,
): Promise<Map<number, string>> {
  const { request, freeSpace } = context;
  const { engine, password, model } = request;
  const wanted = model.contentToKeep();
  const jobOptions = options();
  if (wanted.length === 0) {
    return new Map();
  }
  // Another program can have removed an entry.
  const known = new Set(archive.entries.flatMap(({ rawPaths }) => rawPaths));
  // A hard link and its target have the same content.
  const rawPaths = [...new Set(wanted.map(({ rawPath }) => rawPath))].filter((raw) =>
    known.has(raw),
  );
  let files = new Map<string, string>();
  await mkdir(outDir);
  try {
    const from = { engine, archive, rawPaths, outDir, password, freeSpace };
    files = await extractContents({ ...from, ...jobOptions });
  } catch (error) {
    // The password is right, so 'wrongPassword' means a damaged file here.
    const codes = ['noSpace', 'damaged', 'wrongPassword'];
    if (!(error instanceof ArchiveError && codes.includes(error.code))) {
      throw error;
    }
    await removeQuietly(outDir);
  }
  const kept = new Map<number, string>();
  for (const { content, rawPath } of wanted) {
    const file = files.get(rawPath);
    if (file !== undefined) {
      kept.set(content, file);
    }
  }
  if (kept.size < wanted.length && !(await request.onCannotKeep())) {
    throw new CanceledError();
  }
  return kept;
}

/** Gives the new file the mode and the owner of the old one, and writes it to the disk. */
async function finishFile({ original, target }: Context, file: string): Promise<Stamp> {
  const old = target.existing;
  // A new file must be writable, also when the original is not.
  const mode = old === undefined ? (await statOriginal(original)).mode | 0o200 : old.mode;
  const handle = await open(file, 'r+');
  try {
    const now = await handle.stat();
    if (old !== undefined && (old.uid !== now.uid || old.gid !== now.gid)) {
      // Only an administrator can do this. Else the file belongs to the user who saves.
      await handle.chown(old.uid, old.gid).catch(() => undefined);
    }
    if ((mode & 0o777) !== (now.mode & 0o777)) {
      await handle.chmod(mode & 0o777);
    }
    await handle.sync();
    const { size, mtimeMs } = await handle.stat();
    return { size, mtimeMs };
  } finally {
    await handle.close();
  }
}

async function statOriginal(original: string): Promise<Stats> {
  const stats = await orMissing(stat(original));
  if (stats === undefined) {
    throw missingArchive();
  }
  return stats;
}

/** Did another program write the archive, or the file of Save As? */
async function isUntouched({ original, target }: Context, stamp: Stamp): Promise<boolean> {
  if (!isSameStamp(await stampOf(original), stamp)) {
    return false;
  }
  const now = target.isArchive ? undefined : await orMissing(lstat(target.file));
  return now === undefined || (target.existing !== undefined && isSameStamp(now, target.existing));
}

/**
 * The only step that changes the target. A cancel works until the rename starts. Returns false,
 * and replaces nothing, when another program wrote one of the files. stamp: of the original.
 */
async function replace(context: Context, stamp: Stamp, from: string): Promise<boolean> {
  for (const wait of [...RENAME_WAITS, undefined]) {
    // Before each try: another program can write while we wait.
    if (!(await isUntouched(context, stamp))) {
      return false;
    }
    checkAbort(context.request);
    try {
      await rename(from, context.target.file);
      return true;
    } catch (error) {
      const isLocked = ['EPERM', 'EACCES', 'EBUSY'].includes(String(errorCode(error)));
      if (!isLocked || wait === undefined) {
        throw error;
      }
      await sleep(wait);
    }
  }
  return false;
}
