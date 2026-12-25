// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';

export interface AppFile {
  /** Posix path, relative to the app folder. */
  path: string;
  bytes: Uint8Array;
}

// Paths are posix. A backslash is a normal name character, as in readAppFiles.
const hasModulesSegment = (filePath: string): boolean =>
  filePath.split('/').includes('node_modules');

/** SHA-256 over the sorted files. Expects posix paths. Ignores order and node_modules. */
export function contentHash(files: readonly AppFile[]): string {
  const sorted = files
    .filter((file) => !hasModulesSegment(file.path))
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  const hash = createHash('sha256');
  for (const file of sorted) {
    // The byte length of the path comes first, so a path can never run into the next field.
    const name = Buffer.from(file.path, 'utf8');
    hash.update(`${String(name.length)}\0`);
    hash.update(name);
    hash.update(`\0${String(file.bytes.length)}\0`);
    hash.update(file.bytes);
  }
  return hash.digest('hex');
}
