// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The text of a form in a run, for the user and for agents. Pure: no vscode import. */

import { MAX_SHOWN_BYTES } from '../api/types';
import type { StepRun } from './runData';
import { cutText } from './scriptCalls';

export type ShownForm = NonNullable<StepRun['form']>;

/** For "request" of a step. The parts must be masked. */
export function formRequest({ head, parts }: ShownForm): string {
  const lines = parts.map(
    ({ name, type, value }) => `${name}=${value}${type === undefined ? '' : `;type=${type}`}`,
  );
  return cutText(head + (lines.length === 0 ? '' : '\n\n' + lines.join('\n')), MAX_SHOWN_BYTES);
}
