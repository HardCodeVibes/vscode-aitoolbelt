// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Clears the Node.js require cache of the packages of an app, so a reload of editor.ts uses
// changed packages. Only entries below the given node_modules folders are removed.
import { createRequire } from 'node:module';
import * as path from 'node:path';

function isBelow(root: string, file: string, pathApi: typeof path): boolean {
  // path.win32.relative compares without case, like the Windows file system.
  const relative = pathApi.relative(root, file);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${pathApi.sep}`) &&
    !pathApi.isAbsolute(relative)
  );
}

/** Removes the entries below one of the roots. Returns the number of removed entries. */
export function purgeRequireCache(
  cache: Record<string, unknown>,
  roots: readonly string[],
  pathApi: typeof path = path,
): number {
  let removed = 0;
  for (const key of Object.keys(cache)) {
    if (roots.some((root) => isBelow(root, key, pathApi))) {
      // The cache of Node.js is a plain object: delete is the documented way.
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- see the comment above
      delete cache[key];
      removed++;
    }
  }
  return removed;
}

/** Clears the entries of the real require cache below the node_modules folders. */
export function purgeAppModules(nodeModulesFolders: readonly string[]): number {
  return purgeRequireCache(createRequire(__filename).cache, nodeModulesFolders);
}
