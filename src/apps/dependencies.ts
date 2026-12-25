// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: where the npm packages of an app come from. No vscode import.
import * as nodePath from 'node:path';

import { contentHash, type AppFile } from './contentHash';
import { LOCK_FILES } from './packageManager';

export const PACKAGE_JSON = 'package.json';

const LOCK_NAMES: readonly string[] = Object.values(LOCK_FILES);

/**
 * The app root and every parent folder up to the root of the file system. Each one can hold a
 * node_modules folder, like Node.js looks for packages.
 */
export function ancestorFolders(appRoot: string, pathApi: typeof nodePath = nodePath): string[] {
  const result: string[] = [];
  let current = pathApi.resolve(appRoot);
  for (;;) {
    result.push(current);
    const parent = pathApi.dirname(current);
    if (parent === current) {
      return result;
    }
    current = parent;
  }
}

/** package.json and the lock files, only at the root of the app. */
export function dependencyFiles(files: readonly AppFile[]): AppFile[] {
  return files.filter((file) => file.path === PACKAGE_JSON || LOCK_NAMES.includes(file.path));
}

/** The names of the lock files at the root of the app. */
export function lockFileNames(files: readonly AppFile[]): string[] {
  return files.filter((file) => LOCK_NAMES.includes(file.path)).map((file) => file.path);
}

/**
 * The name of the shared dependency folder (`deps/<key>`): a hash of package.json and the lock
 * files. Apps with the same packages share one install.
 */
export function depsKey(files: readonly AppFile[]): string {
  return contentHash(dependencyFiles(files));
}
