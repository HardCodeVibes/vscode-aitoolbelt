// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// What 7-Zip loses or breaks when it changes a tar. No vscode import.

import { createReadStream, createWriteStream } from 'node:fs';
import { open, rename, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

import type { TarProblem } from './formats';
import type { ListedEntry, Listing } from './listing';
import { normalizeEntryPath } from './safePaths';

const BLOCK = 512;
/** A real comment is short. "git archive" writes a commit ID. */
const MAX_GLOBAL_HEADER = 1024 * 1024;

/** The global PAX header at the start of a tar with its content, or undefined. */
export async function readGlobalHeader(file: string): Promise<Buffer | undefined> {
  const handle = await open(file, 'r');
  try {
    const start = Buffer.alloc(BLOCK);
    const { bytesRead } = await handle.read(start, 0, BLOCK, 0);
    const size = contentSize(start);
    if (bytesRead < BLOCK || start.toString('latin1', 156, 157) !== 'g' || size === undefined) {
      return undefined;
    }
    const header = Buffer.alloc(BLOCK + Math.ceil(size / BLOCK) * BLOCK);
    const read = await handle.read(header, 0, header.length, 0);
    return read.bytesRead === header.length ? header : undefined;
  } finally {
    await handle.close();
  }
}

function contentSize(header: Buffer): number | undefined {
  const text = /^ *([0-7]+)[ \0]*$/.exec(header.toString('latin1', 124, 136))?.[1];
  const size = text === undefined ? NaN : parseInt(text, 8);
  return size <= MAX_GLOBAL_HEADER ? size : undefined;
}

/** The content is one record: "<length> comment=<text>" and a line end. */
function hasOnlyComment(header: Buffer): boolean {
  const size = contentSize(header) ?? 0;
  const content = header.toString('latin1', BLOCK, BLOCK + size);
  const length = /^(\d+) comment=/.exec(content)?.[1];
  return Number(length) === size && content.endsWith('\n');
}

/** Puts the global header back at the start. The signal stops it with an AbortError. */
export async function addGlobalHeader(
  file: string,
  header: Buffer,
  signal: AbortSignal | undefined,
): Promise<void> {
  const next = file + '.new';
  await writeFile(next, header, { flag: 'wx', mode: 0o600 });
  await pipeline(
    createReadStream(file),
    createWriteStream(next, { flags: 'a' }),
    signal === undefined ? {} : { signal },
  );
  await rename(next, file);
}

/** 7-Zip sorts by name, and "/" comes before all other characters. */
function sortKey(rawPath: string): string {
  return rawPath.replaceAll('/', '\0');
}

function firstKey({ rawPaths }: ListedEntry): string {
  return rawPaths.map(sortKey).reduce((first, key) => (key < first ? key : first));
}

/** Would a hard link come before its target? Then other programs could not unpack it. */
function breaksHardLinks(entries: readonly ListedEntry[]): boolean {
  const files = new Map(
    entries.filter(({ folder }) => !folder).map((entry) => [entry.path, entry]),
  );
  return entries.some((entry) => {
    const target =
      entry.link?.kind === 'hard' ? files.get(normalizeEntryPath(entry.link.target)) : undefined;
    return target !== undefined && firstKey(entry) <= firstKey(target);
  });
}

/** Why a change would damage this tar. */
export async function findTarProblem(
  file: string,
  { type, entries, globalHeader }: Listing,
): Promise<TarProblem | undefined> {
  if (type !== 'tar') {
    return undefined;
  }
  if (breaksHardLinks(entries)) {
    return 'hardLinks';
  }
  if (globalHeader === undefined) {
    return undefined;
  }
  // The only header must be the one at the start.
  const header = globalHeader === 'one' ? await readGlobalHeader(file) : undefined;
  return header !== undefined && hasOnlyComment(header) ? undefined : 'globalHeader';
}
