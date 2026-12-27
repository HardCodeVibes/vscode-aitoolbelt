// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The markers that ctx.secret() gives to a script instead of a value. A server cannot guess one, so
 * its text never becomes a secret. Pure: no vscode import.
 */

import { randomBytes } from 'node:crypto';

import type { WorkflowField } from './types';

/** 128 bits. */
const MARKER_BYTES = 16;

/** Name of each "secret" and "env" field -> its marker. Make new ones for each run of a step. */
export function secretMarkers(fields: readonly WorkflowField[]): Record<string, string> {
  // Without a prototype, "__proto__" is a normal name.
  const markers = Object.create(null) as Record<string, string>;
  for (const { name, type } of fields) {
    if (type === 'secret' || type === 'env') {
      markers[name] = randomBytes(MARKER_BYTES).toString('hex');
    }
  }
  return markers;
}
