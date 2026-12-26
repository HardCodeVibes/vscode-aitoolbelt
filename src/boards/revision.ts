// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Short hashes that show if a card or the head of a board has changed. They are not in the file.
 * Uses node:crypto: the WebView gets the revisions from the extension.
 */

import { createHash } from 'node:crypto';
import type { Board, Card } from './types';

function sortKeys(_key: string, value: unknown): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;
}

/**
 * The content of a card without its comments and the stamps of the last change. The order of the
 * fields does not count: the file can have another order than the card in memory.
 */
export function cardContent(card: Card): string {
  const content = { ...card };
  delete content.comments;
  delete content.updatedAt;
  delete content.updatedBy;
  return JSON.stringify(content, sortKeys);
}

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 6);
}

export function cardRevision(card: Card): string {
  return hash(cardContent(card));
}

export function boardRevision({ title, description }: Board): string {
  return hash(JSON.stringify([title ?? '', description ?? '']));
}
