// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Prepares the copies of new files, because 7-Zip stores their mode and time. No vscode import.

import { chmod, copyFile, stat, utimes } from 'node:fs/promises';
import * as path from 'node:path';

import type { AddItem, ArchiveModel } from './model';

/**
 * Gives each copy the mode and the time of the model while "work" runs. The owner in a tar becomes
 * the owner of the copy, so it is the user who saves: 7-Zip cannot store another one. On Windows a
 * file has no mode, so there the mode is lost. dir: an empty folder for more copies.
 */
export async function withCopies(
  adds: readonly AddItem[],
  model: ArchiveModel,
  dir: string,
  work: (adds: AddItem[]) => Promise<void>,
): Promise<void> {
  /** The own mode of each copy, and what it got here. */
  const used = new Map<string, { mode: number; wanted: string }>();
  const items: AddItem[] = [];
  try {
    for (const item of adds) {
      const node = model.node(item.path);
      if (item.copy === undefined || node?.kind !== 'file') {
        items.push(item);
        continue;
      }
      let { copy } = item;
      const wanted = JSON.stringify([node.mode, node.modified]);
      const before = used.get(copy);
      const own = before?.mode ?? (await stat(copy)).mode & 0o777;
      if (before === undefined) {
        used.set(copy, { mode: own, wanted });
      } else if (before.wanted !== wanted) {
        // A hard link and its target can have one copy.
        copy = path.join(dir, String(items.length));
        await copyFile(item.copy, copy);
      }
      // 0 is an unknown time.
      if (node.modified !== undefined && node.modified > 0) {
        await utimes(copy, node.modified / 1000, node.modified / 1000);
      }
      // 7-Zip must be able to read it.
      await chmod(copy, (node.mode ?? own) | 0o400);
      items.push({ path: item.path, copy });
    }
    await work(items);
  } finally {
    for (const [copy, { mode }] of used) {
      await chmod(copy, mode).catch(() => undefined);
    }
  }
}
