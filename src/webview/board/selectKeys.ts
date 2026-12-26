// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { KeyboardEvent } from 'react';

/** On a closed select they change the value at once, and each step would be saved. */
const STEP_KEYS: readonly string[] = [
  ...['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'],
  ...['Home', 'End', 'PageUp', 'PageDown'],
];

/**
 * For a select whose value is saved at once. The user opens the list first: with Space, Enter, F4
 * or Alt and an arrow key.
 */
export function stopStepKeys(event: KeyboardEvent): void {
  if (!event.altKey && STEP_KEYS.includes(event.key)) {
    event.preventDefault();
  }
}
