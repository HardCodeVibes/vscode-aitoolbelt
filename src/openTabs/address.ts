// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Addresses of files that are shared because they are open as a tab. Pure: no vscode import. */

import { hasHiddenCharacters } from '../bridge/checks';

export type SharedKind = 'board' | 'api' | 'workflows';

export const TAB_ROOT = '/vscode-tabs';

const KINDS: readonly (readonly [string, SharedKind])[] = [
  ['.ai-board', 'board'],
  ['.http-workflows', 'workflows'],
  ['.yaml', 'api'],
  ['.yml', 'api'],
  ['.json', 'api'],
];

const ADDRESS = new RegExp(`^${TAB_ROOT}/([0-9a-f]{8})/([^/]+)$`);

/** By the ending, any letter case. */
export function kindOfName(name: string): SharedKind | undefined {
  const lower = name.toLowerCase();
  return KINDS.find(([ending]) => lower.endsWith(ending))?.[1];
}

/** The path without its ending: shop.yaml and shop.http-workflows have the same stem. */
export function stemOf(path: string): string {
  return path.replace(/\.[^./]*$/, '');
}

/** The name is written in NFC: macOS stores names in NFD, but agents send NFC. */
export function toTabAddress(id: string, name: string): string {
  return `${TAB_ROOT}/${id}/${name.normalize('NFC')}`;
}

export function parseTabAddress(path: string): { id: string; name: string } | undefined {
  const [, id, name] = ADDRESS.exec(path) ?? [];
  if (id === undefined || name === undefined || name === '.' || name === '..') {
    return undefined;
  }
  return { id, name };
}

/**
 * false: a name with a backslash, a colon or an invisible character, or only an ending like ".ai-board",
 * which has no stem. Such a file is not shared.
 */
export function canShareName(name: string): boolean {
  return !/[\\:]/.test(name) && !/^\.[^.]*$/.test(name) && !hasHiddenCharacters(name);
}
