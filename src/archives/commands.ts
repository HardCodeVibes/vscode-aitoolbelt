// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Builds the 7-Zip job of each operation. No vscode import and no file access.
// Names go to 7-Zip in list files, so names like "@x", "-y" or "a*b" have no second meaning.

import * as path from 'node:path';

import type { SevenZipJob } from './engine/core';
import type { PackType, WriteType } from './formats';
import type { ListedEntry } from './listing';
import { entryNameProblem, normalizeEntryPath } from './safePaths';
import type { AddItem } from './types';

export type { AddItem } from './types';

/** More makes the model slow, and no real archive has it. */
export const MAX_FOLDER_LEVELS = 256;

const NAMES_FILE = '/names.txt';
const ADD_FOLDER = '/add';
/** No wildcards in names. */
const EXACT = '-spd';
/** Creates no symbolic links: a link could lead 7-Zip out of the output folder. */
const NO_LINKS = '-snl-';
/** Full names, also with "./" at the start. Never for extract: it would allow "../x". */
const FULL_NAMES = '-spf';
const PROGRESS = '-bsp1';

/** The path of the archive for 7-Zip. It is also in the error texts. */
export function archiveGuestPath(file: string): string {
  return '/archive/' + path.basename(file);
}

function archiveMount(file: string): SevenZipJob['mounts'][number] {
  return { host: path.dirname(file), guest: '/archive' };
}

/**
 * Can 7-Zip add this name, and is it a normal path inside the archive? A list file has one name
 * per line. The file system in the memory of 7-Zip loses "__proto__" without an error.
 */
export function canAddName(name: string): boolean {
  return (
    normalizeEntryPath(name) === name &&
    entryNameProblem(name, 'linux') === undefined &&
    !/[\r\n]/.test(name) &&
    !name.split('/').includes('__proto__') &&
    // Else the archive could not be opened again.
    name.split('/').length <= MAX_FOLDER_LEVELS
  );
}

function namesFile(names: readonly string[]): { guest: string; text: string } {
  if (names.some((name) => /[\r\n]/.test(name))) {
    throw new Error('A name with a line break cannot be used.');
  }
  // 7-Zip removes these quotes. Without them it would remove spaces at the start and end.
  return { guest: NAMES_FILE, text: names.map((name) => '"' + name + '"\n').join('') };
}

/** For reading, also without a password: then 7-Zip does not ask for one. */
function readPassword(password: string): string {
  return '-p' + password;
}

function writePassword(type: WriteType, password: string): string[] {
  return password !== '' && (type === '7z' || type === 'zip') ? ['-p' + password] : [];
}

export function listJob(file: string, password: string): SevenZipJob {
  return {
    // -slmu: times in UTC. For local times, 7-Zip uses the offset of today also in the other season.
    args: ['l', '-slt', '-slmu', EXACT, readPassword(password), archiveGuestPath(file)],
    mounts: [archiveMount(file)],
  };
}

export function testJob(file: string, password: string): SevenZipJob {
  return {
    args: ['t', EXACT, PROGRESS, readPassword(password), archiveGuestPath(file)],
    mounts: [archiveMount(file)],
  };
}

/**
 * Use 'all' for an archive whose entry has no raw path (bzip2, xz). Symbolic links are left out.
 */
export function extractJob(
  file: string,
  rawPaths: readonly string[] | 'all',
  outDir: string,
  password: string,
): SevenZipJob {
  const args = ['x', '-y', EXACT, NO_LINKS, PROGRESS, readPassword(password), '-o/out'];
  const mounts = [archiveMount(file), { host: outDir, guest: '/out' }];
  if (rawPaths === 'all') {
    return { args: [...args, archiveGuestPath(file)], mounts };
  }
  return {
    args: [...args, archiveGuestPath(file), '@' + NAMES_FILE],
    mounts,
    files: [namesFile(rawPaths)],
  };
}

/** Like extractJob, for names that the disk does not allow. The new files in outDir have numbers. */
export function extractInMemoryJob(
  file: string,
  rawPath: string,
  outDir: string,
  password: string,
): SevenZipJob {
  const job = extractJob(file, [rawPath], outDir, password);
  return {
    ...job,
    mounts: [archiveMount(file), { host: outDir, guest: '/disk' }],
    folders: ['/out'],
    copyOut: { from: '/out', to: '/disk' },
  };
}

/**
 * The names for each delete job. 7-Zip aborts when one job must pack the rest of two encrypted
 * blocks of a 7z again. A block that is deleted as a whole needs no packing.
 */
export function deleteBatches(
  type: WriteType,
  entries: readonly ListedEntry[],
  rawPaths: readonly string[],
): string[][] {
  if (type !== '7z' || !entries.some(({ encrypted }) => encrypted)) {
    return rawPaths.length === 0 ? [] : [[...rawPaths]];
  }
  const deleted = new Set(rawPaths);
  const stays = (entry: ListedEntry): boolean => entry.rawPaths.some((raw) => !deleted.has(raw));
  const packedAgain = new Set(entries.filter(stays).flatMap(({ blocks = [] }) => blocks));
  const byBlock = new Map<number | string, string[]>();
  const simple: string[] = [];
  const folders: string[] = [];
  for (const entry of entries) {
    const names = entry.rawPaths.filter((raw) => deleted.has(raw));
    if (entry.folder) {
      folders.push(...names);
      continue;
    }
    const isUnknown = entry.blocks === undefined && entry.size !== 0;
    // A name as key: an own job.
    const key = isUnknown ? entry.path : entry.blocks?.find((block) => packedAgain.has(block));
    if (key === undefined) {
      simple.push(...names);
    } else {
      const batch = byBlock.get(key) ?? [];
      batch.push(...names);
      byBlock.set(key, batch);
    }
  }
  const [first = [], ...others] = byBlock.values();
  // The name of a folder deletes everything in it, in all blocks. So folders come last.
  return [[...simple, ...first], ...others, folders].filter((names) => names.length > 0);
}

/**
 * The name of a folder also deletes everything in it. Only a 7z needs the password: 7-Zip aborts
 * when a zip gets one with other characters than ASCII, and it can delete in a zip without it.
 */
export function deleteJob(
  file: string,
  type: WriteType,
  rawPaths: readonly string[],
  password: string,
): SevenZipJob {
  return {
    args: [
      ...['d', '-t' + type, EXACT, FULL_NAMES, PROGRESS],
      ...(type === '7z' ? writePassword(type, password) : []),
      ...[archiveGuestPath(file), '@' + NAMES_FILE],
    ],
    mounts: [archiveMount(file)],
    files: [namesFile(rawPaths)],
  };
}

/**
 * Both options need a password. aes: encrypt new files of a zip with AES-256 (else ZipCrypto).
 * hideNames: a 7z hides its names on its own, but not when it was empty before.
 */
export function addJob(
  file: string,
  type: WriteType,
  items: readonly AddItem[],
  password: string,
  aes: boolean,
  hideNames = false,
): SevenZipJob {
  // The names come from a folder in memory. Its files are links to the copies.
  const copyGuests = new Map<string, string>();
  const folders = new Set([ADD_FOLDER]);
  const links: { guest: string; target: string }[] = [];
  for (const item of items) {
    if (!canAddName(item.path)) {
      throw new Error(`7-Zip cannot add this name: ${JSON.stringify(item.path)}`);
    }
    const guest = path.posix.join(ADD_FOLDER, item.path);
    if (item.copy === undefined) {
      folders.add(guest);
      continue;
    }
    folders.add(path.posix.dirname(guest));
    const host = path.dirname(item.copy);
    const copyGuest = copyGuests.get(host) ?? '/copies/' + String(copyGuests.size);
    copyGuests.set(host, copyGuest);
    links.push({ guest, target: copyGuest + '/' + path.basename(item.copy) });
  }
  const encryption = writePassword(type, password);
  return {
    args: [
      ...['a', '-t' + type, EXACT, PROGRESS],
      ...encryption,
      ...(aes && type === 'zip' && encryption.length > 0 ? ['-mem=AES256'] : []),
      ...(hideNames && type === '7z' && encryption.length > 0 ? ['-mhe=on'] : []),
      ...[archiveGuestPath(file), '@' + NAMES_FILE],
    ],
    cwd: ADD_FOLDER,
    mounts: [archiveMount(file), ...[...copyGuests].map(([host, guest]) => ({ host, guest }))],
    folders: [...folders],
    files: [namesFile(items.map((item) => item.path))],
    links,
  };
}

/** Packs one file, for example the tar of a tar.gz. */
export function packJob(type: PackType, innerFile: string, outFile: string): SevenZipJob {
  return {
    args: [
      ...['a', '-t' + type, EXACT, PROGRESS, archiveGuestPath(outFile)],
      '/inner/' + path.basename(innerFile),
    ],
    mounts: [archiveMount(outFile), { host: path.dirname(innerFile), guest: '/inner' }],
  };
}
