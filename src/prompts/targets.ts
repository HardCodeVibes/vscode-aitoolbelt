// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The agent terminals of a coding environment that a prompt can be sent to (this window only).

import path from 'node:path';

import * as vscode from 'vscode';

import { AGENTS, type AgentDefinition } from '../environment/agents';
import {
  SUBMIT_DELAY_MS,
  agentOfTerminal,
  chooseTarget,
  isTerminalVisible,
  toPasteSequence,
} from './send';

export interface AgentTarget {
  terminal: vscode.Terminal;
  agent: AgentDefinition;
  folder: vscode.WorkspaceFolder;
  visible: boolean;
}

/** For example "Claude Code (my-env)". */
export function targetLabel(target: AgentTarget): string {
  return `${target.agent.label} (${target.folder.name})`;
}

function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  // Windows and macOS file systems ignore case by default.
  return process.platform === 'win32' || process.platform === 'darwin'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function isFolderOf(cwd: string | vscode.Uri | undefined, folder: vscode.WorkspaceFolder): boolean {
  if (cwd === undefined) {
    return false;
  }
  if (typeof cwd === 'string') {
    return samePath(cwd, folder.uri.fsPath);
  }
  if (cwd.toString() === folder.uri.toString()) {
    return true;
  }
  return (
    cwd.scheme === folder.uri.scheme &&
    cwd.authority === folder.uri.authority &&
    samePath(cwd.fsPath, folder.uri.fsPath)
  );
}

/** See `isTerminalVisible` (send.ts). */
function isVisible(terminal: vscode.Terminal): boolean {
  const tabs = vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.map((tab) => ({
      label: tab.label,
      isTerminal: tab.input instanceof vscode.TabInputTerminal,
      isActive: tab === group.activeTab,
    })),
  );
  return isTerminalVisible(terminal.name, vscode.window.activeTerminal === terminal, tabs);
}

/** The agent of a terminal of the open flow (or "Resume") in this folder, else undefined. */
function agentOf(
  terminal: vscode.Terminal,
  folder: vscode.WorkspaceFolder,
): AgentDefinition | undefined {
  if (terminal.exitStatus !== undefined) {
    return undefined;
  }
  const options = terminal.creationOptions;
  // Terminals with their own pty (other extensions) are never a target.
  if ('pty' in options) {
    return undefined;
  }
  // A terminal that VS Code restored after a reload may have lost these options: no target.
  const id = agentOfTerminal({
    ...(options.shellPath === undefined ? {} : { shellPath: options.shellPath }),
    ...(options.shellArgs === undefined ? {} : { shellArgs: options.shellArgs }),
  });
  if (id === undefined || !isFolderOf(options.cwd, folder)) {
    return undefined;
  }
  return AGENTS.find((agent) => agent.id === id);
}

/** All agent terminals (never a shell) of the coding environment in this window. */
export function findAgentTargets(folder: vscode.WorkspaceFolder): AgentTarget[] {
  const targets: AgentTarget[] = [];
  for (const terminal of vscode.window.terminals) {
    const agent = agentOf(terminal, folder);
    if (agent) {
      targets.push({ terminal, agent, folder, visible: isVisible(terminal) });
    }
  }
  return targets;
}

/** The target to use: the only one, the only visible one, or the one that the user picks. */
export async function pickAgentTarget(
  folders: readonly vscode.WorkspaceFolder[],
  texts?: { title: string; placeHolder: string },
): Promise<AgentTarget | undefined> {
  const targets = folders.flatMap((folder) => findAgentTargets(folder));
  const choice = chooseTarget(targets.map((target) => ({ item: target, visible: target.visible })));
  switch (choice.kind) {
    case 'none':
      return undefined;
    case 'one':
      return choice.item;
    case 'ask': {
      const picked = await vscode.window.showQuickPick(
        choice.items.map((target) => ({
          label: targetLabel(target),
          description: target.terminal.name,
          ...(target.visible ? { detail: vscode.l10n.t('Visible') } : {}),
          target,
        })),
        texts ?? {
          title: vscode.l10n.t('Send Prompt'),
          placeHolder: vscode.l10n.t('Pick the AI agent that gets the prompt'),
        },
      );
      return picked?.target;
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Pastes the text as one bracketed paste (control characters removed), presses Enter for
 * "Submit", and brings the terminal to the front.
 */
export async function sendToTarget(
  target: AgentTarget,
  text: string,
  submit: boolean,
): Promise<void> {
  target.terminal.sendText(toPasteSequence(text), false);
  if (submit) {
    // The agent needs a moment to finish the paste before Enter.
    await delay(SUBMIT_DELAY_MS);
    target.terminal.sendText('\r', false);
  }
  target.terminal.show(false);
}

/** Calls the listener when the list or the visibility of terminals can have changed. */
export function onDidChangeTargets(listener: () => void): vscode.Disposable {
  const call = (): void => {
    listener();
  };
  return vscode.Disposable.from(
    vscode.window.onDidOpenTerminal(call),
    vscode.window.onDidCloseTerminal(call),
    vscode.window.onDidChangeTerminalState(call),
    vscode.window.onDidChangeActiveTerminal(call),
    vscode.window.tabGroups.onDidChangeTabs(call),
    vscode.window.tabGroups.onDidChangeTabGroups(call),
  );
}
