// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Opens an archive: list, type, and the tar in a tar.gz. No vscode import.

import { lstat, mkdtemp, open, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import * as path from 'node:path';

import { MAX_FOLDER_LEVELS, archiveGuestPath, extractJob, listJob } from './commands';
import { CanceledError, type Engine, type EngineOptions } from './engine/client';
import { type SevenZipJob, type SevenZipResult, hidePasswords } from './engine/core';
import { type TarProblem, mayHoldTar } from './formats';
import { LocalError, type LocalText } from './l10n';
import { type ListedEntry, type Listing, parseListing } from './listing';
import { findTarProblem } from './tar';

export type ArchiveErrorCode =
  'passwordNeeded' | 'wrongPassword' | 'notArchive' | 'damaged' | 'noSpace' | 'failed';

export class ArchiveError extends LocalError {
  constructor(
    readonly code: ArchiveErrorCode,
    detail?: string | LocalText,
  ) {
    super(detail === undefined || detail === '' ? code : detail);
    this.name = 'ArchiveError';
  }
}

export interface OpenedArchive {
  file: string; // the archive as it was opened, maybe a link (for names and texts)
  listedFile: string; // for jobs: the real file behind a link, or the unpacked tar in workDir
  type: string;
  packedIn?: string;
  split: boolean;
  entries: ListedEntry[];
  stamp: { size: number; mtimeMs: number };
  /** 7-Zip opened the archive, but something is wrong with it. */
  warning?: string;
  /** A change would damage this tar. */
  readOnly?: TarProblem;
}

/** Longest text of 7-Zip in an error or a warning. */
const MAX_DETAIL = 1000;
/** For an abort without a text. */
export const STOPPED = '7-Zip stopped because of an internal error.';
/** For a warning without a text. */
export const UNKNOWN_WARNING = '7-Zip opened the archive with a warning.';
const DATA_AFTER_END = 'There are some data after the end of the payload data';

const SIGNATURE_7Z = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
const PACKED_HEADER_7Z = 0x17;
const AES_METHOD_7Z = Buffer.from([0x06, 0xf1, 0x07, 0x01]);

/**
 * Does this 7z file hide its names? With a wrong password 7-Zip then either says so or aborts
 * without a text. It depends on the size of the list. So we look into the file.
 */
export async function hidesNames(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const start = Buffer.alloc(32);
    const { bytesRead } = await handle.read(start, 0, start.length, 0);
    if (bytesRead < start.length || !start.subarray(0, 6).equals(SIGNATURE_7Z)) {
      return false;
    }
    const offset = start.length + Number(start.readBigUInt64LE(12));
    if (!Number.isSafeInteger(offset)) {
      return false;
    }
    const header = Buffer.alloc(1024);
    const read = await handle.read(header, 0, header.length, offset);
    const used = header.subarray(0, read.bytesRead);
    return used[0] === PACKED_HEADER_7Z && used.includes(AES_METHOD_7Z);
  } finally {
    await handle.close();
  }
}

/** All messages of 7-Zip without passwords and without the name of the archive. */
function messagesOf(file: string, job: SevenZipJob, result: SevenZipResult): string {
  // The name of the archive could look like one of the messages.
  const text = result.stderr.replaceAll(archiveGuestPath(file), 'archive');
  // The module writes "Aborted(undefined)" when it stops.
  return hidePasswords(text, job.args)
    .replace(/^Aborted\(.*\).*$/gm, '')
    .trim();
}

/**
 * The error for a job on "file" that did not end with exit code 0 or 1. The lines look like
 * "ERROR: message : name of the entry". The name can hold any text, so only the message counts.
 */
export async function jobError(
  file: string,
  password: string,
  job: SevenZipJob,
  result: SevenZipResult,
): Promise<ArchiveError> {
  const text = messagesOf(file, job, result);
  const error = (code: ArchiveErrorCode): ArchiveError =>
    new ArchiveError(code, text.slice(0, MAX_DETAIL));
  if (/^(ERROR: )?(Cannot [^:]* : )?errno=51\b/m.test(text)) {
    return error('noSpace');
  }
  if (
    /^ERROR: (archive : Cannot open encrypted archive\. |[^:]* )?Wrong password\??( : |$)/m.test(
      text,
    ) ||
    (result.code === 'aborted' && (await hidesNames(file).catch(() => false)))
  ) {
    return error(password === '' ? 'passwordNeeded' : 'wrongPassword');
  }
  if (/^(Is not archive|ERROR: archive : Cannot open the file as archive)$/m.test(text)) {
    return error('notArchive');
  }
  // 7-Zip aborts for some damaged files, but only after it has found the file.
  const found = /^(Listing|Testing|Extracting) archive: /m.test(result.stdout);
  const code = result.code === 2 || (result.code === 'aborted' && found) ? 'damaged' : 'failed';
  return result.code === 'aborted' && text === '' ? new ArchiveError(code, STOPPED) : error(code);
}

function checkFolderLevels(entries: readonly ListedEntry[]): void {
  for (const { path: entryPath, folder } of entries) {
    if (entryPath.split('/').length - (folder ? 0 : 1) > MAX_FOLDER_LEVELS) {
      throw new ArchiveError('failed', (l10n) =>
        l10n.t('An entry in the archive has more than {0} folder levels.', MAX_FOLDER_LEVELS),
      );
    }
  }
}

async function list(
  engine: Engine,
  file: string,
  password: string,
  options: EngineOptions,
): Promise<Listing> {
  const job = listJob(file, password);
  const result = await engine(job, options);
  // Code 1 is a warning. Code 2 can come with a part of the list: writing would lose the rest.
  if (result.code !== 0 && result.code !== 1) {
    throw await jobError(file, password, job, result);
  }
  const listing = parseListing(result.stdout);
  checkFolderLevels(listing.entries);
  if (listing.warning !== undefined) {
    return { ...listing, warning: hidePasswords(listing.warning, job.args).slice(0, MAX_DETAIL) };
  }
  if (result.code === 1 || /\nWarnings: \d+\s*$/.test(result.stdout)) {
    const warning = messagesOf(file, job, result).slice(0, MAX_DETAIL);
    return { ...listing, warning: warning || UNKNOWN_WARNING };
  }
  return listing;
}

/** The archive was unpacked without a problem, but there is more data behind it. */
export function isOnlyDataAfterEnd(result: SevenZipResult): boolean {
  const [line, ...others] = result.stderr.split('\n').filter((text) => text.trim() !== '');
  return (
    result.code === 2 &&
    others.length === 0 &&
    (line?.startsWith(`ERROR: ${DATA_AFTER_END} : `) ?? false)
  );
}

function joinWarnings(...warnings: (string | undefined)[]): { warning?: string } {
  const found = new Set(warnings.filter((warning) => warning !== undefined));
  return found.size === 0 ? {} : { warning: [...found].join('\n') };
}

/** Unpacks the only file into dir and lists it. Returns undefined when it is not a tar. */
async function openInnerTar(
  engine: Engine,
  file: string,
  dir: string,
  password: string,
  options: EngineOptions,
): Promise<{ listedFile: string; listing: Listing } | undefined> {
  const job = extractJob(file, 'all', dir, password);
  const result = await engine(job, options);
  const dataAfterEnd = isOnlyDataAfterEnd(result);
  if (result.code !== 0 && result.code !== 1 && !dataAfterEnd) {
    throw await jobError(file, password, job, result);
  }
  // The name comes from the archive. Our own name also tells 7-Zip to try tar first.
  const [name, ...others] = await readdir(dir);
  if (name === undefined || others.length > 0 || !(await lstat(path.join(dir, name))).isFile()) {
    return undefined;
  }
  const listedFile = path.join(dir, 'inner.tar');
  await rename(path.join(dir, name), listedFile);
  try {
    const listing = await list(engine, listedFile, password, options);
    if (listing.type !== 'tar') {
      return undefined;
    }
    const warning = joinWarnings(dataAfterEnd ? DATA_AFTER_END : undefined, listing.warning);
    return { listedFile, listing: { ...listing, ...warning } };
  } catch (error) {
    // The user can still get the packed file itself.
    if (error instanceof ArchiveError && ['notArchive', 'damaged'].includes(error.code)) {
      return undefined;
    }
    throw error;
  }
}

/** bzip2 and xz do not store the name of their file: use the name of the archive. */
function withNames(entries: readonly ListedEntry[], file: string): ListedEntry[] {
  return entries.map((entry) =>
    entry.path === '' ? { ...entry, path: path.parse(file).name } : entry,
  );
}

export function isDiskFull(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT';
}

/** Any thrown value as ArchiveError or CanceledError, without the password. */
export function toArchiveError(error: unknown, password: string): Error {
  if (error instanceof ArchiveError || error instanceof CanceledError) {
    return error;
  }
  // No cause: it could hold the password.
  const text = error instanceof Error ? error.message : String(error);
  return new ArchiveError(
    isDiskFull(error) ? 'noSpace' : 'failed',
    hidePasswords(text, ['-p' + password]),
  );
}

type OpenOptions = { file: string; workDir: string; password: string } & EngineOptions;

/** Rejects with ArchiveError, or with CanceledError. The folder workDir must exist. */
export async function openArchive(engine: Engine, o: OpenOptions): Promise<OpenedArchive> {
  try {
    return await openFile(engine, o);
  } catch (error) {
    throw toArchiveError(error, o.password);
  }
}

async function readOnlyOf(file: string, listing: Listing): Promise<{ readOnly?: TarProblem }> {
  const readOnly = await findTarProblem(file, listing);
  return readOnly === undefined ? {} : { readOnly };
}

async function openFile(engine: Engine, o: OpenOptions): Promise<OpenedArchive> {
  const { file, workDir, password, ...options } = o;
  // 7-Zip sees only the folder of the archive, so it cannot follow a link to another folder.
  const realFile = await realpath(file);
  // Before the list: a change after this point is then noticed.
  const stats = await stat(realFile);
  if (!stats.isFile()) {
    throw new ArchiveError('failed', (l10n) => l10n.t('This is not a file.'));
  }
  const stamp = { size: stats.size, mtimeMs: stats.mtimeMs };
  const outer = await list(engine, realFile, password, options);
  const { type, split } = outer;
  const [first, ...others] = outer.entries;
  if (
    first !== undefined &&
    others.length === 0 &&
    [file, realFile].some((name) => mayHoldTar(type, path.basename(name), first.rawPaths[0]))
  ) {
    const dir = await mkdtemp(path.join(workDir, 'tar-'));
    let inner: Awaited<ReturnType<typeof openInnerTar>>;
    try {
      inner = await openInnerTar(engine, realFile, dir, password, options);
    } finally {
      if (inner === undefined) {
        await rm(dir, { recursive: true, force: true });
      }
    }
    if (inner !== undefined) {
      const { listedFile, listing } = inner;
      return {
        file,
        listedFile,
        type: 'tar',
        packedIn: type,
        split,
        entries: listing.entries,
        stamp,
        ...joinWarnings(outer.warning, listing.warning),
        ...(await readOnlyOf(listedFile, listing)),
      };
    }
  }
  return {
    file,
    listedFile: realFile,
    type,
    split,
    entries: withNames(outer.entries, file),
    stamp,
    ...joinWarnings(outer.warning),
    ...(await readOnlyOf(realFile, outer)),
  };
}
