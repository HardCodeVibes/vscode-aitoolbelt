// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { findAgentByCommand, type AgentId } from '../environment/agents';
import { SERVICE_NAME } from '../environment/compose';
import { unwrapCommand } from '../terminals/record';
import { cleanForPaste } from './cleanText';

export { cleanForPaste };

export const PASTE_START = '\x1b[200~';
export const PASTE_END = '\x1b[201~';
export const SUBMIT_DELAY_MS = 150;

export function toPasteSequence(text: string): string {
  return PASTE_START + cleanForPaste(text) + PASTE_END;
}

export interface TerminalShape {
  shellPath?: string | undefined;
  shellArgs?: readonly string[] | string | undefined;
}

/**
 * The arguments after the service name, when AI ToolBelt opened this terminal in the container
 * (`docker compose exec [--env <value>] [--workdir <dir>] dev <command> ...`). They can be wrapped
 * for the recording, see `unwrapCommand`.
 */
export function containerCommand({
  shellPath,
  shellArgs: args,
}: TerminalShape): readonly string[] | undefined {
  if (shellPath !== 'docker' || args === undefined || typeof args === 'string') {
    return undefined;
  }
  if (args[0] !== 'compose' || args[1] !== 'exec') {
    return undefined;
  }
  let index = 2;
  while (args[index] === '--env' || args[index] === '--workdir') {
    index += 2;
  }
  return args[index] === SERVICE_NAME && args.length > index + 1
    ? args.slice(index + 1)
    : undefined;
}

/**
 * Returns the agent that runs in a terminal created by the open flow, or undefined.
 * The command can be wrapped for the recording, or not (terminals of older versions).
 */
export function agentOfTerminal(shape: TerminalShape): AgentId | undefined {
  const command = unwrapCommand(containerCommand(shape) ?? []).command[0];
  return command === undefined ? undefined : findAgentByCommand(command)?.id;
}

export type TargetChoice<T> =
  { kind: 'none' } | { kind: 'one'; item: T } | { kind: 'ask'; items: T[] };

/** One target is used directly. One visible target wins. Otherwise the user must choose. */
export function chooseTarget<T>(
  candidates: readonly { item: T; visible: boolean }[],
): TargetChoice<T> {
  const first = candidates[0];
  if (first === undefined) {
    return { kind: 'none' };
  }
  if (candidates.length === 1) {
    return { kind: 'one', item: first.item };
  }
  const visible = candidates.filter((candidate) => candidate.visible);
  const onlyVisible = visible[0];
  if (visible.length === 1 && onlyVisible !== undefined) {
    return { kind: 'one', item: onlyVisible.item };
  }
  const hidden = candidates.filter((candidate) => !candidate.visible);
  return { kind: 'ask', items: [...visible, ...hidden].map((candidate) => candidate.item) };
}

export interface TabShape {
  label: string;
  isTerminal: boolean;
  /** The active tab of its tab group. */
  isActive: boolean;
}

/**
 * Is the terminal visible? The Tabs API has no link to a terminal, only the tab label.
 * A terminal in an editor tab is visible only when its tab is the active tab of a group.
 * `activeTerminal` counts only for terminals that are in no editor tab (the panel): it is also
 * set for an editor terminal that had the focus last but is now behind another tab.
 */
export function isTerminalVisible(
  terminalName: string,
  isActiveTerminal: boolean,
  tabs: readonly TabShape[],
): boolean {
  const ownTabs = tabs.filter((tab) => tab.isTerminal && tab.label === terminalName);
  if (ownTabs.length > 0) {
    return ownTabs.some((tab) => tab.isActive);
  }
  return isActiveTerminal;
}

export interface SendBlockInput {
  templateErrors: number;
  fieldErrors: number;
  missingChoices: number;
  running: number;
  needsApproval: number;
  hasEnvironment: boolean;
  /** The folder is not trusted and the template has a script field. */
  untrusted: boolean;
  targetCount: number;
}

/** English texts. The caller translates them with `vscode.l10n.t`. */
export const SEND_BLOCK_REASONS = {
  noEnvironment: 'Save this file in a coding environment to use it.',
  untrusted: 'Trust this folder to run the scripts of this file.',
  templateErrors: 'Fix the errors in the template first.',
  fieldErrors: 'Fix the errors in the fields first.',
  needsApproval: 'Allow or run the scripts of this file first.',
  running: 'Wait until the scripts are done.',
  missingChoices: 'Choose a file for every field first.',
  noTarget: 'Open an AI agent of this coding environment first.',
} as const;

/** Returns why sending is not possible, or undefined when it is possible. */
export function sendBlockReason(input: SendBlockInput): string | undefined {
  if (!input.hasEnvironment) {
    return SEND_BLOCK_REASONS.noEnvironment;
  }
  if (input.untrusted) {
    return SEND_BLOCK_REASONS.untrusted;
  }
  if (input.templateErrors > 0) {
    return SEND_BLOCK_REASONS.templateErrors;
  }
  if (input.fieldErrors > 0) {
    return SEND_BLOCK_REASONS.fieldErrors;
  }
  if (input.needsApproval > 0) {
    return SEND_BLOCK_REASONS.needsApproval;
  }
  if (input.running > 0) {
    return SEND_BLOCK_REASONS.running;
  }
  if (input.missingChoices > 0) {
    return SEND_BLOCK_REASONS.missingChoices;
  }
  if (input.targetCount === 0) {
    return SEND_BLOCK_REASONS.noTarget;
  }
  return undefined;
}
