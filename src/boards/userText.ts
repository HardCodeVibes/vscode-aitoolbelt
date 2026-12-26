// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { problemText } from './problemTexts';
import type { Problem, ProblemCode } from './types';

/** Only about these a technical detail helps: it says what to repair. */
const WITH_DETAIL: readonly ProblemCode[] = ['broken', 'newer', 'rules'];

/** The finished text for the user. A technical detail can follow in a second line, in English. */
export function userText(problem: Problem & { detail?: string }): string {
  const { key, values } = problemText(problem);
  const text = vscode.l10n.t(key, ...values);
  return problem.detail === undefined || !WITH_DETAIL.includes(problem.code)
    ? text
    : `${text}\n${problem.detail}`;
}
