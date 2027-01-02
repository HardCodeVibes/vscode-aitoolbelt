// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What the remote control types into terminals. Pure functions only. */

import { type AgentDefinition, findAgentByCommand } from '../environment/agents';
import { cleanForPaste, toPasteSequence } from '../prompts/send';
import type { TerminalKey } from '../remote/types';

/**
 * The agent that a command of a shell starts. Known limit: only when it is the first word. So not for
 * `npx claude`, `FOO=1 claude`, `& "C:\...\claude.cmd"` of PowerShell, an alias, or an agent that a
 * script starts.
 */
export function agentOfLine(line: string): AgentDefinition | undefined {
  const [, double, single, plain] = /^\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(line) ?? [];
  const program = (double ?? single ?? plain ?? '').split(/[\\/]/).at(-1) ?? '';
  return findAgentByCommand(program.replace(/\.(?:exe|cmd)$/i, ''));
}

/** `usesCursorKeys`: the program asked for the other codes of the arrow keys. */
export function keyCode(key: TerminalKey, usesCursorKeys: boolean): string {
  const arrow = usesCursorKeys ? '\x1bO' : '\x1b[';
  switch (key) {
    case 'escape':
      return '\x1b';
    case 'tab':
      return '\t';
    case 'up':
      return `${arrow}A`;
    case 'down':
      return `${arrow}B`;
    case 'enter':
      return '\r';
    case 'interrupt':
      return '\x03';
  }
}

/**
 * The text without the Enter at its end. As a paste, a program takes all lines as one message.
 * Without it, each line is typed: a tab would complete a word, and one more Enter at the end
 * could answer the next question of a program.
 */
export function textCodes(text: string, isPaste: boolean): string {
  return isPaste
    ? toPasteSequence(text)
    : cleanForPaste(text).replace(/\n+$/, '').replaceAll('\t', ' ').replaceAll('\n', '\r');
}
