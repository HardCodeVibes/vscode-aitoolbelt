// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Extracts entries into a folder of the user. No vscode import.
//
// The archive comes from a stranger, and no file or link may land outside the target folder. So
// 7-Zip only writes normal files with checked names into a new hidden folder. Then each file is
// moved to its place, and only to a real folder inside the target. Links are created last.

import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  utimes,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import process from 'node:process';

import { extractInMemoryJob, extractJob } from './commands';
import { CanceledError, type Engine, type EngineOptions } from './engine/client';
import type { SevenZipJob, SevenZipResult } from './engine/core';
import {
  type PlannedEntry,
  type PlannedFile,
  type SkipReason,
  type Skipped,
  nameKey,
  planExtract,
  planStaging,
} from './extractPlan';
import {
  type AskForConflicts,
  type KeptFile,
  Mover,
  TargetFolders,
  errorCode,
  fileId,
  isInside,
  orMissing,
} from './extractTarget';
import type { ListedEntry } from './listing';
import type { ArchiveModel } from './model';
import {
  ArchiveError,
  type OpenedArchive,
  isDiskFull,
  isOnlyDataAfterEnd,
  jobError,
  toArchiveError,
} from './reader';
import { entryNameProblem, foldName, normalizeEntryPath } from './safePaths';

export type { SkipReason } from './extractPlan';

export interface ExtractRequest {
  engine: Engine;
  archive: OpenedArchive;
  model: ArchiveModel;
  /** 'all': everything below "base". */
  paths: readonly string[] | 'all';
  /** Names are kept below this folder. '' = full paths (also for search results). */
  base: string;
  targetDir: string;
  password: string;
  platform: NodeJS.Platform;
  onConflict: AskForConflicts;
  freeSpace?: (dir: string) => Promise<number>; // default: fs.statfs
  /** Starts also when the archive seems too large. Its sizes can be wrong. */
  ignoreSpace?: boolean;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export interface ExtractResult {
  files: number; // with links
  skipped: Skipped[];
  /** The disk was full in the last step. The other entries are not in the target. */
  stopped?: 'noSpace';
  /** Old files of the user that could not go back to their places. Tell the user where they are. */
  kept?: KeptFile[];
}

/** What every 7-Zip job here needs. */
interface JobContext {
  engine: Engine;
  archive: OpenedArchive;
  password: string;
  platform: NodeJS.Platform;
  freeSpace: (dir: string) => Promise<number>;
}

/** Less free space than this after an abort means that the disk is full. */
export const LOW_SPACE = 4 * 1024 * 1024;

export async function readFreeSpace(dir: string): Promise<number> {
  const { bavail, bsize, blocks } = await statfs(dir);
  // Some network drives do not know their size.
  return blocks === 0 ? Infinity : bavail * bsize;
}

/** A problem here must not hide the result or the real error. */
async function removeFolder(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

/** Removes the staging folder, but never the only copy of a file of the user. */
async function removeStaging(staging: string, kept: readonly KeptFile[]): Promise<void> {
  if (kept.length === 0) {
    await removeFolder(staging);
    return;
  }
  const keep = new Set(kept.map(({ file }) => path.basename(file)));
  for (const name of await readdir(staging).catch((): string[] => [])) {
    if (!keep.has(name)) {
      await removeFolder(path.join(staging, name));
    }
  }
}

async function runExtract(
  context: JobContext,
  rawPaths: readonly string[] | 'all',
  outDir: string,
  options: EngineOptions,
  job = extractJob(context.archive.listedFile, rawPaths, outDir, context.password),
): Promise<{ job: SevenZipJob; result: SevenZipResult }> {
  const result = await context.engine(job, options);
  // On a full disk 7-Zip aborts without a text.
  if (result.code === 'aborted' && (await context.freeSpace(outDir)) < LOW_SPACE) {
    throw new ArchiveError('noSpace');
  }
  return { job, result };
}

/** Extracts one entry into the empty folder dir. Returns undefined when 7-Zip gives no file. */
async function extractOne(
  context: JobContext,
  rawPath: string,
  dir: string,
  options: EngineOptions = {},
): Promise<string | undefined> {
  const names = rawPath === '' ? 'all' : [rawPath];
  const { archive, password, platform } = context;
  // Windows cannot store a name like "a?b", and "a:b" would lose its content.
  const isInMemory =
    platform === 'win32' &&
    rawPath !== '' &&
    entryNameProblem(normalizeEntryPath(rawPath), platform) !== undefined;
  const { job, result } = await runExtract(
    ...([context, names, dir, options] as const),
    isInMemory ? extractInMemoryJob(archive.listedFile, rawPath, dir, password) : undefined,
  );
  if (result.code !== 0 && result.code !== 1 && !isOnlyDataAfterEnd(result)) {
    throw await jobError(archive.listedFile, password, job, result);
  }
  // 7-Zip changes some names, for example "../x". So look for the only file.
  const found = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(
    (item) => !item.isDirectory(),
  );
  const [file] = found;
  if (file === undefined || found.length > 1 || !file.isFile()) {
    return undefined;
  }
  const staged = path.join(file.parentPath, file.name);
  await makeReadable(staged);
  return staged;
}

/** The archive also decides about the file mode. We must be able to copy the file. */
async function makeReadable(file: string): Promise<void> {
  const { mode } = await lstat(file);
  if ((mode & 0o400) === 0) {
    await chmod(file, (mode & 0o777) | 0o400);
  }
}

/** The wanted names in the errors of 7-Zip. unknown: we cannot tell which files are good. */
function readDamaged(
  result: SevenZipResult,
  rawPaths: readonly string[],
  entries: readonly ListedEntry[],
): { damaged: Set<string>; unknown: boolean } {
  const wanted = new Map(rawPaths.map((rawPath) => [normalizeEntryPath(rawPath), rawPath]));
  const listed = new Set(entries.flatMap((entry) => entry.rawPaths));
  const damaged = new Set<string>();
  let unknown = false;
  let elsewhere = false;
  for (const line of result.stderr.split('\n')) {
    // "ERROR: message : name", "ERROR: message : name : target of a link", or "ERROR: message : errno=1 : text : /out/name"
    const match = /^ERROR: (.*?) : (.*)$/.exec(line);
    if (match === null) {
      unknown ||= line.startsWith('ERROR: ');
      continue;
    }
    const [, message = '', name = ''] = match;
    const output = /^(?:.*? : )?\/out\/(.*)$/.exec(name)?.[1];
    const rawPath = wanted.get(normalizeEntryPath(name)) ?? wanted.get(output ?? '');
    if (rawPath !== undefined) {
      damaged.add(rawPath);
    } else if (message === 'Dangerous link path was ignored') {
      // The name and the target can hold " : " too, so each possible name counts.
      const parts = normalizeEntryPath(name).split(' : ');
      const names = parts.map((_, index) => wanted.get(parts.slice(0, index).join(' : ')));
      const found = names.filter((wantedName) => wantedName !== undefined);
      found.forEach((wantedName) => damaged.add(wantedName));
      unknown ||= found.length === 0;
    } else if (listed.has(name) || /^#\d+$/.test(name)) {
      // 7-Zip also unpacks other entries of the same block of a 7z file. "#0" is such a block.
      elsewhere = true;
    } else if (message !== 'Cannot create hard link') {
      unknown = true;
    }
  }
  return { damaged, unknown: unknown || (damaged.size === 0 && !elsewhere) };
}

type Staged = { file: string } | { problem: SkipReason };

/** Extracts all contents into the staging folder. The keys of the result are the raw paths. */
async function extractToStaging(
  context: JobContext,
  files: readonly Pick<PlannedFile, 'source' | 'encrypted'>[],
  staging: string,
  key: (name: string) => string,
  { signal, onProgress }: EngineOptions,
  needsOwnFolder: (rawPath: string) => boolean = () => false,
): Promise<Map<string, Staged>> {
  const encrypted = new Map<string, boolean>();
  for (const { source, encrypted: isEncrypted } of files) {
    if ('rawPath' in source) {
      encrypted.set(source.rawPath, isEncrypted || encrypted.get(source.rawPath) === true);
    }
  }
  const names = [...encrypted.keys()];
  const { together, alone } = planStaging(
    names.filter((name) => !needsOwnFolder(name)),
    key,
  );
  alone.push(...names.filter(needsOwnFolder));
  const jobs = alone.length + (together.length > 0 ? 1 : 0);
  let done = 0;
  const options = (): EngineOptions => {
    const before = done;
    done += 1;
    return {
      ...(signal === undefined ? {} : { signal }),
      onProgress: (percent) => onProgress?.(Math.floor((before * 100 + percent) / jobs)),
    };
  };
  const staged = new Map<string, Staged>();
  let passwordWorks = false;
  if (together.length > 0) {
    const dir = path.join(staging, 'out');
    await mkdir(dir);
    passwordWorks = await extractTogether(context, together, encrypted, dir, options(), staged);
  }
  for (const rawPath of alone) {
    const dir = await mkdtemp(path.join(staging, 'one-'));
    try {
      const file = await extractOne(context, rawPath, dir, options());
      staged.set(rawPath, file === undefined ? { problem: 'invalidName' } : { file });
      passwordWorks ||= file !== undefined && (await provesPassword(file, rawPath, encrypted));
    } catch (error) {
      const code = error instanceof ArchiveError ? error.code : undefined;
      if (code !== 'damaged' && !(code === 'wrongPassword' && passwordWorks)) {
        throw error;
      }
      staged.set(rawPath, { problem: 'damaged' });
    }
  }
  return staged;
}

/** 7-Zip could read this encrypted file, so the password is right. */
async function provesPassword(
  file: string,
  rawPath: string,
  encrypted: ReadonlyMap<string, boolean>,
): Promise<boolean> {
  return encrypted.get(rawPath) === true && (await lstat(file)).size > 0;
}

/** Fills "staged". Returns true when the password is right for sure. */
async function extractTogether(
  context: JobContext,
  rawPaths: readonly string[],
  encrypted: ReadonlyMap<string, boolean>,
  dir: string,
  options: EngineOptions,
  staged: Map<string, Staged>,
): Promise<boolean> {
  const { job, result } = await runExtract(context, rawPaths, dir, options);
  const complete = result.code === 0 || result.code === 1 || isOnlyDataAfterEnd(result);
  const { damaged, unknown } = complete
    ? { damaged: new Set<string>(), unknown: false }
    : readDamaged(result, rawPaths, context.archive.entries);
  const byId = new Map<string, string>();
  // The work folder itself can be behind a link.
  const realDir = await realpath(dir);
  let passwordWorks = false;
  for (const rawPath of rawPaths) {
    const file = path.join(dir, ...normalizeEntryPath(rawPath).split('/'));
    const stats = await orMissing(lstat(file, { bigint: true })).catch((error: unknown) => {
      if (errorCode(error) === 'ENAMETOOLONG') {
        return 'tooLong' as const;
      }
      throw error;
    });
    if (stats === 'tooLong') {
      staged.set(rawPath, { problem: 'invalidName' });
      continue;
    }
    if (damaged.has(rawPath) || stats === undefined) {
      // Without an error, 7-Zip lists the name in another way than it is in the archive.
      staged.set(rawPath, { problem: complete ? 'invalidName' : 'damaged' });
      continue;
    }
    if (!stats.isFile() || !isInside(realDir, await realpath(file))) {
      staged.set(rawPath, { problem: 'link' });
      continue;
    }
    const id = fileId(stats);
    const other = id === undefined ? undefined : byId.get(id);
    if (other !== undefined) {
      // The disk has its own rules for names, and one file has replaced the other one.
      staged.set(rawPath, { problem: 'sameName' });
      staged.set(other, { problem: 'sameName' });
      continue;
    }
    if (id !== undefined) {
      byId.set(id, rawPath);
    }
    await makeReadable(file);
    staged.set(rawPath, { file });
    passwordWorks ||= await provesPassword(file, rawPath, encrypted);
  }
  if (complete) {
    return passwordWorks;
  }
  const error = await jobError(context.archive.listedFile, context.password, job, result);
  const isDamaged = error.code === 'damaged' || (error.code === 'wrongPassword' && passwordWorks);
  if (result.code !== 2 || !isDamaged || unknown) {
    throw error;
  }
  return passwordWorks;
}

/** Does the drive of this new folder ignore upper and lower case? */
async function ignoresCase(dir: string): Promise<boolean> {
  await writeFile(path.join(dir, 'CASE-PROBE'), '');
  return (await orMissing(lstat(path.join(dir, 'case-probe')))) !== undefined;
}

/**
 * Some archives have times without a zone. 7-Zip reads them with the offset of today, which is wrong
 * in the other season. A right time stays as it is, because it is more exact than "modified".
 */
async function correctTime(file: string, modified: number | undefined): Promise<void> {
  if (modified === undefined || Math.abs((await stat(file)).mtimeMs - modified) < 1000) {
    return;
  }
  // The content is more important than its time, for example when the file is write-protected.
  await utimes(file, modified / 1000, modified / 1000).catch(() => undefined);
}

/** Puts each file at an own place in the staging folder, ready to be moved. */
async function prepareFiles(
  files: readonly PlannedFile[],
  contents: ReadonlyMap<string, Staged>,
  staging: string,
  skip: (entry: PlannedEntry, reason: SkipReason) => void,
  checkAbort: () => void,
): Promise<{ entry: PlannedFile; file: string }[]> {
  const copies = path.join(staging, 'copies');
  await mkdir(copies);
  const used = new Set<string>();
  const ready: { entry: PlannedFile; file: string }[] = [];
  for (const entry of files) {
    checkAbort();
    const { source, modified } = entry;
    const copy = path.join(copies, String(ready.length));
    if ('copy' in source) {
      await copyFile(source.copy, copy);
      if (modified !== undefined) {
        await utimes(copy, modified / 1000, modified / 1000);
      }
      ready.push({ entry, file: copy });
      continue;
    }
    const content = contents.get(source.rawPath) ?? { problem: 'damaged' };
    if ('problem' in content) {
      skip(entry, content.problem);
    } else if (used.has(content.file)) {
      // A hard link becomes a normal copy.
      await copyFile(content.file, copy);
      const { atime, mtime } = await stat(content.file);
      await utimes(copy, atime, mtime);
      ready.push({ entry, file: copy });
    } else {
      used.add(content.file);
      await correctTime(content.file, modified);
      ready.push({ entry, file: content.file });
    }
  }
  return ready;
}

/**
 * Rejects with ArchiveError or CanceledError. The paths in the result and for onConflict are the
 * paths in the archive.
 */
export async function extractEntries(request: ExtractRequest): Promise<ExtractResult> {
  try {
    return await extract(request);
  } catch (error) {
    throw toArchiveError(error, request.password);
  }
}

async function extract(request: ExtractRequest): Promise<ExtractResult> {
  const { archive, model, paths, base, platform, signal } = request;
  const context: JobContext = { ...request, freeSpace: request.freeSpace ?? readFreeSpace };
  const checkAbort = (): void => {
    if (signal?.aborted === true) {
      throw new CanceledError();
    }
  };
  const planFor = (ignoreCase: boolean): ReturnType<typeof planExtract> =>
    planExtract({
      ...{ model, entries: archive.entries, paths, base, platform },
      ignoresCase: ignoreCase,
    });
  let plan = planFor(false);
  checkAbort();
  const root = await realpath(request.targetDir);
  const needed = plan.files.reduce((sum, file) => sum + file.size, 0);
  if (request.ignoreSpace !== true && needed > 0 && (await context.freeSpace(root)) < needed) {
    throw new ArchiveError('noSpace');
  }
  const staging = await mkdtemp(path.join(root, '.aitoolbelt-extract-'));
  let kept: readonly KeptFile[] = [];
  try {
    const ignoreCase =
      platform !== 'win32' && platform !== 'darwin' && (await ignoresCase(staging));
    if (ignoreCase) {
      plan = planFor(true);
    }
    const skipped = [...plan.skipped];
    const skip = (entry: PlannedEntry, reason: SkipReason): void => {
      skipped.push({ path: entry.path, reason });
    };
    const contents = await extractToStaging(
      context,
      plan.files,
      staging,
      nameKey(platform, ignoreCase),
      request,
    );
    const ready = await prepareFiles(plan.files, contents, staging, skip, checkAbort);
    const sources = new Map<PlannedEntry, string>(ready.map(({ entry, file }) => [entry, file]));
    const mover = new Mover(new TargetFolders(root), staging, skip);
    kept = mover.kept;
    const accepted = new Set<PlannedEntry>(
      await mover.askForConflicts([...sources.keys(), ...plan.links], request.onConflict),
    );
    checkAbort();
    // From here on there is no cancel.
    let stopped = false;
    try {
      for (const { entry, file } of ready) {
        if (accepted.has(entry)) {
          await mover.moveFile(entry, file);
        }
      }
      for (const folder of plan.emptyFolders) {
        await mover.createFolder(folder);
      }
      for (const link of plan.links) {
        if (accepted.has(link)) {
          await mover.createLink(link);
        }
      }
    } catch (error) {
      if (!isDiskFull(error)) {
        throw error;
      }
      stopped = true;
    }
    await mover.removeBadLinks();
    return {
      ...{ files: mover.moved, skipped },
      ...(stopped ? { stopped: 'noSpace' } : {}),
      ...(mover.kept.length > 0 ? { kept: mover.kept } : {}),
    };
  } finally {
    await removeStaging(staging, kept);
  }
}

function contextOf(
  o: Pick<JobContext, 'engine' | 'archive' | 'password'> & Partial<JobContext>,
): JobContext {
  const { freeSpace = readFreeSpace, platform = process.platform } = o;
  return { engine: o.engine, archive: o.archive, password: o.password, freeSpace, platform };
}

/**
 * Reads one entry into a new file (file system provider, kept content). Rejects with ArchiveError,
 * and then there is no file. rawPath: as in ContentPlace of the model, also ''.
 */
export async function extractContent(o: {
  engine: Engine;
  archive: OpenedArchive;
  rawPath: string;
  outFile: string;
  password: string;
  freeSpace?: (dir: string) => Promise<number>; // default: fs.statfs
  platform?: NodeJS.Platform; // default: of this process
  signal?: AbortSignal;
}): Promise<void> {
  const { archive, rawPath, outFile, password, signal } = o;
  const context = contextOf(o);
  try {
    const parent = path.dirname(outFile);
    const size =
      archive.entries.find(({ rawPaths }) =>
        rawPath === '' ? rawPaths.length === 0 : rawPaths.includes(rawPath),
      )?.size ?? 0;
    if (size > 0 && (await context.freeSpace(parent)) < size) {
      throw new ArchiveError('noSpace');
    }
    const dir = await mkdtemp(path.join(parent, 'entry-'));
    try {
      const file = await extractOne(context, rawPath, dir, signal === undefined ? {} : { signal });
      if (file === undefined) {
        throw new ArchiveError('failed', (l10n) => l10n.t('7-Zip found no file with this name.'));
      }
      await rename(file, outFile);
    } finally {
      await removeFolder(dir);
    }
  } catch (error) {
    throw toArchiveError(error, password);
  }
}

async function hasSize(file: string, size: number | undefined): Promise<boolean> {
  return size === undefined || (await stat(file)).size === size;
}

/**
 * Reads many entries into new files in outDir, with as few 7-Zip jobs as possible. The keys of the
 * result are the raw paths. A name is missing when 7-Zip cannot extract it. Rejects like
 * extractContent, and then outDir can hold some files.
 */
export async function extractContents(o: {
  engine: Engine;
  archive: OpenedArchive;
  rawPaths: readonly string[];
  outDir: string;
  password: string;
  freeSpace?: (dir: string) => Promise<number>; // default: fs.statfs
  platform?: NodeJS.Platform; // default: of this process
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<Map<string, string>> {
  const { archive, outDir, password } = o;
  const context = contextOf(o);
  const contents = new Map<string, string>();
  try {
    const wanted = new Set(o.rawPaths);
    const entries = archive.entries.filter(({ rawPaths }) =>
      rawPaths.some((raw) => wanted.has(raw)),
    );
    const needed = entries.reduce((sum, { size = 0 }) => sum + size, 0);
    if (needed > 0 && (await context.freeSpace(outDir)) < needed) {
      throw new ArchiveError('noSpace');
    }
    const encrypted = new Set(
      entries.filter((entry) => entry.encrypted).flatMap(({ rawPaths }) => rawPaths),
    );
    const files = [...wanted].map((rawPath) => ({
      source: { rawPath },
      encrypted: encrypted.has(rawPath),
    }));
    // The disk may ignore the case, and some names are not safe everywhere.
    const key = (name: string): string => foldName(name, 'darwin');
    const isUnsafe = (rawPath: string): boolean =>
      entryNameProblem(normalizeEntryPath(rawPath), 'win32') !== undefined;
    const sizes = new Map(
      entries.flatMap(({ rawPaths, size }) => rawPaths.map((raw) => [raw, size])),
    );
    const staging = await mkdtemp(path.join(outDir, 'entries-'));
    try {
      const staged = await extractToStaging(context, files, staging, key, o, isUnsafe);
      for (const [rawPath, content] of staged) {
        // When in doubt, the content is not complete.
        if ('file' in content && (await hasSize(content.file, sizes.get(rawPath)))) {
          const file = path.join(outDir, String(contents.size));
          await rename(content.file, file);
          contents.set(rawPath, file);
        }
      }
    } finally {
      await removeFolder(staging);
    }
    return contents;
  } catch (error) {
    throw toArchiveError(error, password);
  }
}
