// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Reads the output of "7z l -slt -slmu". No vscode import and no file access.

import { normalizeEntryPath } from './safePaths';

export interface ListedEntry {
  path: string; // normalized
  rawPaths: string[]; // as 7-Zip knows it; more than one when the name is there twice
  folder: boolean;
  size?: number;
  modified?: number; // ms since 1970
  encrypted: boolean;
  method: string;
  /** The rights of the file, for example 0o755. Archives from Windows often have none. */
  mode?: number;
  /** 7z: the solid blocks with the content, one per raw path. Empty files have none. */
  blocks?: number[];
  /** The target is '' when 7-Zip does not list it (zip, 7z, wim). */
  link?: { kind: 'symbolic' | 'hard'; target: string };
}

export interface Listing {
  type: string;
  split: boolean;
  entries: ListedEntry[];
  /** For example "There are data after the end of archive". */
  warning?: string;
  /** The global PAX headers of a tar. 7-Zip drops them when it changes the tar. */
  globalHeader?: 'one' | 'several';
}

type Properties = ReadonlyMap<string, string>;

const SEPARATOR = '\n----------\n';
// Attributes of Unix in "Attributes" or "Mode", for example "A lrwxrwxrwx".
const UNIX_LINK = /(^| )l[r-][w-]/;
const UNIX_FOLDER = /(^| )d[r-][w-]/;
const WINDOWS_FOLDER = /^[A-Z]*D[A-Z]*( |$)/;
/** These store the time of the clock without a zone. */
const LOCAL_TIME_TYPES = new Set(['Rar', 'Cab', 'Arj']);
// Fields of a zip entry with a time in UTC. Without them it has only the time of the clock.
const ZIP_UTC_TIME = /\bNTFS\b|\bUT:[A-Z]*M/;

function readProperties(block: string): Properties {
  const properties = new Map<string, string>();
  for (const line of block.split('\n')) {
    const end = line.indexOf(' = ');
    if (end > 0 && !properties.has(line.slice(0, end))) {
      properties.set(line.slice(0, end), line.slice(end + 3));
    }
  }
  return properties;
}

function readTime(text: string, isLocal: boolean): number | undefined {
  const match = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,3})\d*)?Z$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0] = match
    .slice(1, 7)
    .map(Number);
  const ms = Number((match[7] ?? '').padEnd(3, '0'));
  const time = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (!isLocal) {
    return time;
  }
  // 7-Zip made UTC of it with the offset of today. This gives the time of the clock again.
  const clock = new Date(time - new Date().getTimezoneOffset() * 60_000);
  return new Date(
    clock.getUTCFullYear(),
    clock.getUTCMonth(),
    clock.getUTCDate(),
    clock.getUTCHours(),
    clock.getUTCMinutes(),
    clock.getUTCSeconds(),
    ms,
  ).getTime();
}

function readLink(properties: Properties, attributes: string): ListedEntry['link'] {
  const hard = properties.get('Hard Link') ?? '';
  if (hard !== '') {
    return { kind: 'hard', target: hard };
  }
  const symbolic = properties.get('Symbolic Link') ?? '';
  if (symbolic !== '' || UNIX_LINK.test(attributes)) {
    return { kind: 'symbolic', target: symbolic };
  }
  return undefined;
}

/** Reads "-rwxr-xr-x". The special bits are left out: a changed file must not keep setuid. */
function readMode(attributes: string): number | undefined {
  const text = /(?:^| )[a-z-]((?:[r-][w-][xsStT-]){3})$/.exec(attributes)?.[1];
  if (text === undefined) {
    return undefined;
  }
  // "S" and "T" are special bits without x.
  return Array.from(text).reduce((mode, char) => mode * 2 + (/[rwxst]/.test(char) ? 1 : 0), 0);
}

function hasLocalTime(type: string, properties: Properties): boolean {
  return type === 'zip'
    ? !ZIP_UTC_TIME.test(properties.get('Characteristics') ?? '')
    : LOCAL_TIME_TYPES.has(type);
}

function readEntry(type: string, properties: Properties): ListedEntry {
  const raw = properties.get('Path');
  const attributes = properties.get('Attributes') ?? properties.get('Mode') ?? '';
  const folder = properties.get('Folder');
  const size = properties.get('Size') ?? '';
  const modified = readTime(properties.get('Modified') ?? '', hasLocalTime(type, properties));
  const link = readLink(properties, attributes);
  const mode = readMode(attributes);
  const block = properties.get('Block') ?? '';
  return {
    path: normalizeEntryPath(raw ?? ''),
    rawPaths: raw === undefined ? [] : [raw],
    folder:
      folder === undefined
        ? WINDOWS_FOLDER.test(attributes) || UNIX_FOLDER.test(attributes)
        : folder === '+',
    ...(/^\d+$/.test(size) ? { size: Number(size) } : {}),
    ...(modified === undefined ? {} : { modified }),
    encrypted: properties.get('Encrypted') === '+',
    method: properties.get('Method') ?? '',
    ...(mode === undefined ? {} : { mode }),
    ...(/^\d+$/.test(block) ? { blocks: [Number(block)] } : {}),
    ...(link === undefined ? {} : { link }),
  };
}

function readEntries(type: string, text: string): ListedEntry[] {
  const files = new Map<string, ListedEntry>();
  const folders = new Map<string, ListedEntry>();
  const order: { entries: Map<string, ListedEntry>; path: string }[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const properties = readProperties(block);
    if (properties.size === 0) {
      continue; // for example "Warnings: 1" at the end
    }
    const entry = readEntry(type, properties);
    if (entry.path === '' && entry.rawPaths.length > 0) {
      continue; // the entry "." of a tar file
    }
    if (entry.link?.kind === 'hard') {
      // The list shows 0. The target comes before its hard links.
      const size = files.get(normalizeEntryPath(entry.link.target))?.size;
      if (size !== undefined) {
        entry.size = size;
      }
    }
    const entries = entry.folder ? folders : files;
    const before = entries.get(entry.path);
    if (before === undefined) {
      order.push({ entries, path: entry.path });
    } else {
      // When 7-Zip extracts both, the last one wins. Limit: 7-Zip prints a line break as "_" and
      // bytes that are no UTF-8 as U+FFFD, so two different names can also become one entry.
      entry.rawPaths = [...before.rawPaths, ...entry.rawPaths];
      const blocks = [...(before.blocks ?? []), ...(entry.blocks ?? [])];
      if (blocks.length > 0) {
        entry.blocks = blocks;
      }
    }
    entries.set(entry.path, entry);
  }
  return order.flatMap(({ entries, path }) => entries.get(path) ?? []);
}

/**
 * A package can hold another one, then the header has several "Type" lines. The first one counts,
 * except for split files.
 */
function readType(header: string): string {
  const types = [...header.matchAll(/^Type = (.*)$/gm)].map((match) => match[1] ?? '');
  return (types[0] === 'Split' ? (types[1] ?? 'Split') : types[0]) ?? '';
}

function readWarning(header: string): string {
  const found: string[] = [];
  let inWarnings = false;
  for (const line of header.split('\n')) {
    const open = /^Open WARNING: (.*)$/.exec(line)?.[1];
    if (open !== undefined) {
      found.push(open);
    } else if (line === 'WARNINGS:') {
      inWarnings = true;
    } else if (line === '' || line === 'ERRORS:' || line.includes(' = ')) {
      inWarnings = false;
    } else if (inWarnings) {
      found.push(line);
    }
  }
  return found.join('\n');
}

/** Only a global header gives a tar a comment. 7-Zip marks a second one as an error. */
function readGlobalHeader(header: string, all: string): Listing['globalHeader'] {
  if (!/^Comment = /m.test(all)) {
    return undefined;
  }
  return /^Characteristics = .*\bPAX_GLOBAL_ERROR\b/m.test(header) ? 'several' : 'one';
}

/** An entry without a name (bzip2, xz) has the path '' and no raw path. */
export function parseListing(stdout: string): Listing {
  // The comment of an archive can hold this line too, but 7-Zip prints no line breaks in the
  // entries. So the last one is the real one.
  const end = stdout.lastIndexOf(SEPARATOR);
  // A comment with several lines is in braces. It can hold any text.
  const start = end < 0 ? stdout : stdout.slice(0, end);
  const [header = ''] = start.split(/^Comment = ?\n\{$/m, 1);
  const warning = readWarning(header);
  const volumes = /^Volumes = (\d+)$/m.exec(header)?.[1] ?? '1';
  const type = readType(header);
  const globalHeader = type === 'tar' ? readGlobalHeader(header, start) : undefined;
  return {
    type,
    split: /^Type = Split$/m.test(header) || Number(volumes) > 1,
    entries: end < 0 ? [] : readEntries(type, stdout.slice(end + SEPARATOR.length)),
    ...(warning === '' ? {} : { warning }),
    ...(globalHeader === undefined ? {} : { globalHeader }),
  };
}
