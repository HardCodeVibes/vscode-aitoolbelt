// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Ids in the addresses of open tabs. A "stem" is the text of a URI without the ending of the file.
 * Pure: no vscode import.
 */

import { randomBytes } from 'node:crypto';

export const TAB_IDS_KEY = 'aitoolbelt.openTabs.ids';
export const MAX_TAB_IDS = 200;
/** A younger "at" is not written again. */
export const TAB_ID_WRITE_MS = 60_000;

export type TabIds = Readonly<Record<string, { stem: string; at: number }>>;

/** The stored ids. Wrong entries are left out. */
export function readTabIds(value: unknown): TabIds {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const ids: Record<string, { stem: string; at: number }> = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    const { stem, at } = (entry ?? {}) as Record<string, unknown>;
    if (/^[0-9a-f]{8}$/.test(id) && typeof stem === 'string' && typeof at === 'number') {
      ids[id] = { stem, at };
    }
  }
  return ids;
}

/** The known id of the stem with a new "at", or a new id. Over the limit the oldest goes, never one in "used". */
export function giveTabId(
  ids: TabIds,
  stem: string,
  used: ReadonlySet<string>,
  now: number,
  newId: () => string = () => randomBytes(4).toString('hex'),
): { ids: TabIds; id: string } {
  const id = Object.keys(ids).find((key) => ids[key]?.stem === stem) ?? newId();
  const all = { ...ids, [id]: { stem, at: now } };

  const tooMany = Math.max(0, Object.keys(all).length - MAX_TAB_IDS);
  const dropped = new Set(
    Object.entries(all)
      .filter(([key]) => key !== id && !used.has(key))
      .sort(([, a], [, b]) => a.at - b.at)
      .slice(0, tooMany)
      .map(([key]) => key),
  );

  return { ids: Object.fromEntries(Object.entries(all).filter(([key]) => !dropped.has(key))), id };
}

/**
 * For a renamed file, "from" and "to" are its stems. For a folder they are its whole URIs, and all files
 * below it move, but not a file beside it with the same name.
 */
export function renameStems(ids: TabIds, from: string, to: string, isFolder: boolean): TabIds {
  return Object.fromEntries(
    Object.entries(ids).map(([id, { stem, at }]) => {
      const moved = isFolder ? stem.startsWith(`${from}/`) : stem === from;
      return [id, { stem: moved ? to + stem.slice(from.length) : stem, at }];
    }),
  );
}
