// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Checks for the messages of the API client and of its workflows. Pure module. */

import type { SaveChoice } from './responseView';
import { ENTRY_ID } from './types';

/** A longer request text is ignored, so the view must not send one. */
export const MAX_TEXT_LENGTH = 1_000_000;
/** Names, addresses and ids of endpoints. */
export const MAX_NAME_LENGTH = 10_000;
const SAVE_CHOICES: readonly unknown[] = ['all', 'headers', 'body'] satisfies SaveChoice[];

export function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

export function isName(value: unknown): value is string {
  return isText(value, MAX_NAME_LENGTH) && value !== '';
}

export function isEntryId(value: unknown): value is string {
  return typeof value === 'string' && ENTRY_ID.test(value);
}

export function isSaveChoice(value: unknown): value is SaveChoice {
  return SAVE_CHOICES.includes(value);
}
