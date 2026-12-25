// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pure logic of "AI Tools: Update coding environment". No `vscode` import. */

export type UpdateOutcome = 'updated' | 'current' | 'failed' | 'skipped';

export interface AgentUpdateResult {
  label: string;
  outcome: UpdateOutcome;
  /** Version before the update, if known. */
  before?: string | undefined;
  /** Version after the update, if known. */
  after?: string | undefined;
}

/** Translates a text with `{0}` placeholders (`vscode.l10n.t` in the extension). */
export type Translate = (message: string, ...args: string[]) => string;

const english: Translate = (message, ...args) =>
  message.replace(/\{(\d+)\}/g, (match, index: string) => args[Number(index)] ?? match);

/** Reads the first version number, for example "2.1.353" from "2.1.353 (Claude Code)". */
export function parseVersion(output: string): string | undefined {
  return /\d+\.\d+\.\d+[0-9A-Za-z.+-]*/.exec(output)?.[0];
}

export function decideOutcome(ok: boolean, before?: string, after?: string): UpdateOutcome {
  if (!ok) {
    return 'failed';
  }
  return before !== undefined && before === after ? 'current' : 'updated';
}

export function formatUpdateResult(result: AgentUpdateResult, t: Translate = english): string {
  const { label, before, after } = result;
  switch (result.outcome) {
    case 'updated':
      if (before !== undefined && after !== undefined) {
        return t('{0}: {1} → {2}', label, before, after);
      }
      return after !== undefined
        ? t('{0}: updated to {1}', label, after)
        : t('{0}: updated', label);
    case 'current':
      return t('{0}: up to date ({1})', label, after ?? before ?? '?');
    case 'failed':
      return t('{0}: failed', label);
    case 'skipped':
      return t('{0}: skipped', label);
  }
}
