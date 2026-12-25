// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: addresses of files in archives.
//
//   aitoolbelt-archive://<archive ID>/src/main.ts
//
// The archive ID is the address of the archive as hex, so it survives a restart. VS Code cleans the
// path of each editor ("//a" becomes "/a", ".." goes), and writes a drive letter in lower case. So a
// name with "/" at the start has a mark in the query, and names with ".." or "C:" have no address.

import { posix } from 'node:path';

export const ARCHIVE_SCHEME = 'aitoolbelt-archive';

/** The query of an entry with "/" at the start. Relative links between files keep it. */
const ROOT_QUERY = 'absolute';

export interface EntryAddress {
  path: string;
  query: string;
}

export function archiveId(archiveUri: string): string {
  return Buffer.from(archiveUri, 'utf8').toString('hex');
}

/** Undefined when the ID is not one of ours. Any extension can make up an ID. */
export function archiveUriOf(id: string): string | undefined {
  const text = Buffer.from(id, 'hex').toString('utf8');
  // Buffer skips wrong characters, so compare. VS Code sees no difference in upper and lower case.
  return text !== '' && archiveId(text) === id.toLowerCase() ? text : undefined;
}

/** "C:/a" becomes "c:/a" in the text of an address. */
const UPPER_DRIVE = /^\/[A-Z]:/;

/** Undefined when VS Code would change the name, for example "../a". */
export function entryAddress(entry: string): EntryAddress | undefined {
  const isAbsolute = entry.startsWith('/');
  const path = isAbsolute ? entry : '/' + entry;
  return posix.normalize(path) === path && !UPPER_DRIVE.test(path)
    ? { path, query: isAbsolute ? ROOT_QUERY : '' }
    : undefined;
}

/** The entry of an address, '' for the top folder. Undefined when the address is not ours. */
export function entryOf({ path, query }: EntryAddress): string | undefined {
  const clean = path.replace(/\/$/, '');
  if (clean === '') {
    return query === '' || query === ROOT_QUERY ? '' : undefined;
  }
  const entry = query === ROOT_QUERY ? clean : clean.slice(1);
  const address = entryAddress(entry);
  return address?.path === clean && address.query === query ? entry : undefined;
}
