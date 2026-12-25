// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { crc32 } from 'node:zlib';

import { unzipSync, zipSync } from 'fflate';
import type { Zippable } from 'fflate';

import { APP_LIMITS } from './appFiles';
import type { AppFile } from './appFiles';
import { APP_ENTRY } from './manifest';

export type ReadAiAppResult = { ok: true; files: AppFile[] } | { ok: false; error: string };

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  compressedSize: number;
  size: number;
  crc: number;
  isLink: boolean;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const ZIP64_MARK = 0xffffffff;
const UNIX_HOST = 3;
const MODE_TYPE_MASK = 0o170000;
const MODE_LINK = 0o120000;
const PACKAGE_FILE = 'package.json';

/** Error text for a path that must not be in an app. Returns undefined for a safe path. */
function pathProblem(name: string): string | undefined {
  const shown = JSON.stringify(name);
  if (name.includes('\0') || name.includes('\\')) {
    return `The zip has a bad path (NUL or backslash): ${shown}`;
  }
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    return `The zip has an absolute path: ${shown}`;
  }
  const parts = name.split('/');
  if (parts.includes('..')) {
    return `The zip has a path with "..": ${shown}`;
  }
  // Windows and macOS file systems ignore the letter case.
  if (parts.some((part) => part.toLowerCase() === 'node_modules')) {
    return `The zip has a node_modules entry: ${shown}. Do not put node_modules into an app.`;
  }
  if (name.includes(':')) {
    return `The zip has a bad path (colon): ${shown}`;
  }
  // Windows removes a dot or a space at the end of a name, so "view.tsx." would be "view.tsx".
  if (
    parts.some((part) => part === '' || part === '.' || part.endsWith('.') || part.endsWith(' '))
  ) {
    return `The zip has a bad path: ${shown}`;
  }
  return undefined;
}

/** Reads the central directory by hand: fflate does not show the file mode (symbolic links). */
function readCentralDirectory(zip: Uint8Array): ZipEntry[] | string {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== EOCD_SIGNATURE) {
    end--;
  }
  if (end < 0) {
    return 'This is not a valid zip file.';
  }
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  if (count === 0xffff || offset === ZIP64_MARK) {
    return 'Zip64 files are not supported.';
  }
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > zip.length || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      return 'This is not a valid zip file.';
    }
    const madeByHost = view.getUint8(offset + 5);
    const flags = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const external = view.getUint32(offset + 38, true);
    if (compressedSize === ZIP64_MARK || size === ZIP64_MARK) {
      return 'Zip64 files are not supported.';
    }
    const nameStart = offset + 46;
    if (nameStart + nameLength > zip.length) {
      return 'This is not a valid zip file.';
    }
    // Without the UTF-8 flag every byte is one character, like in fflate (not windows-1252).
    const nameBytes = zip.subarray(nameStart, nameStart + nameLength);
    const name =
      flags & 0x800
        ? new TextDecoder('utf-8').decode(nameBytes)
        : Array.from(nameBytes, (byte) => String.fromCharCode(byte)).join('');
    const mode = external >>> 16;
    entries.push({
      name,
      flags,
      method: view.getUint16(offset + 10, true),
      compressedSize,
      size,
      crc: view.getUint32(offset + 16, true),
      isLink: madeByHost === UNIX_HOST && (mode & MODE_TYPE_MASK) === MODE_LINK,
    });
    offset = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Removes one common top folder, but only when every file is inside it. */
function stripTopFolder(names: readonly string[]): number {
  const first = names[0]?.split('/')[0];
  if (first === undefined) {
    return 0;
  }
  const same = names.every((name) => name.includes('/') && name.split('/')[0] === first);
  return same ? first.length + 1 : 0;
}

/**
 * Reads an .ai-app file (a zip). Every check is done on the headers, before any data is inflated.
 * `limits` is for tests; production code uses APP_LIMITS.
 */
export function readAiApp(
  zip: Uint8Array,
  limits: { maxFiles?: number; maxBytes?: number } = {},
): ReadAiAppResult {
  const maxFiles = limits.maxFiles ?? APP_LIMITS.maxFiles;
  const maxBytes = limits.maxBytes ?? APP_LIMITS.maxBytes;
  const entries = readCentralDirectory(zip);
  if (typeof entries === 'string') {
    return { ok: false, error: entries };
  }

  const wanted: ZipEntry[] = [];
  let total = 0;
  for (const entry of entries) {
    if (entry.isLink) {
      return { ok: false, error: `The zip has a symbolic link: ${JSON.stringify(entry.name)}` };
    }
    if (entry.name.endsWith('/')) {
      continue;
    }
    const problem = pathProblem(entry.name);
    if (problem !== undefined) {
      return { ok: false, error: problem };
    }
    if (entry.flags & 1) {
      return { ok: false, error: `The zip is encrypted: ${JSON.stringify(entry.name)}` };
    }
    wanted.push(entry);
    total += entry.size;
    if (wanted.length > maxFiles) {
      return { ok: false, error: `The app has more than ${String(maxFiles)} files.` };
    }
    if (total > maxBytes) {
      return { ok: false, error: `The app is bigger than ${String(maxBytes)} bytes.` };
    }
  }

  const cut = stripTopFolder(wanted.map((entry) => entry.name));
  const seen = new Set<string>();
  const folders = new Set<string>();
  for (const entry of wanted) {
    const relative = entry.name.slice(cut);
    const key = relative.toLowerCase();
    if (seen.has(key)) {
      return { ok: false, error: `The zip has the path twice: ${JSON.stringify(relative)}` };
    }
    seen.add(key);
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) {
      folders.add(parts.slice(0, i).join('/'));
    }
  }
  for (const key of seen) {
    if (folders.has(key)) {
      return {
        ok: false,
        error: `The zip has a file that is also a folder: ${JSON.stringify(key)}`,
      };
    }
  }

  // The filter sees the entries in the order of the central directory, same as `entries`.
  const allowed = new Map(wanted.map((entry) => [entry, true]));
  let index = 0;
  const files: AppFile[] = [];
  try {
    const result = unzipSync(zip, {
      filter: (info) => {
        const entry = entries[index++];
        const take = entry !== undefined && allowed.has(entry);
        // The headers and fflate must agree on the size, or the zip is not honest.
        return take && entry.size === info.originalSize && entry.name === info.name;
      },
    });
    for (const entry of wanted) {
      const data = result[entry.name];
      // fflate does not check the CRC-32 and cuts data at the header size, so we do both.
      if (data?.length !== entry.size || crc32(data) !== entry.crc) {
        return { ok: false, error: `The zip entry is damaged: ${JSON.stringify(entry.name)}` };
      }
      files.push({ path: entry.name.slice(cut), bytes: data });
    }
  } catch {
    return { ok: false, error: 'This is not a valid zip file.' };
  }

  if (!files.some((file) => file.path === APP_ENTRY)) {
    return { ok: false, error: `The app has no ${APP_ENTRY} file.` };
  }
  if (!files.some((file) => file.path === PACKAGE_FILE)) {
    return { ok: false, error: `The app has no ${PACKAGE_FILE} file.` };
  }
  return { ok: true, files };
}

/** Writes an .ai-app file. Same files give the same bytes. node_modules is left out. */
export function writeAiApp(files: readonly AppFile[]): Uint8Array {
  const entries: Zippable = {};
  const sorted = files
    .filter((file) => !file.path.split('/').some((part) => part.toLowerCase() === 'node_modules'))
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  for (const file of sorted) {
    entries[file.path] = [
      file.bytes,
      { mtime: Date.UTC(2000, 0, 1), os: UNIX_HOST, attrs: (0o100644 << 16) >>> 0 },
    ];
  }
  return zipSync(entries);
}
