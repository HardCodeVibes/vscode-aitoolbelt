// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Which recording belongs to which terminal. After a reload of the window, VS Code connects to
 * the terminals again, but their options can be missing. Only the process ID stays the same.
 */

import * as vscode from 'vscode';

import { type AgentDefinition, AGENTS, findAgentByCommand } from '../environment/agents';
import { containerCommand } from '../prompts/send';
import { endRecording } from './endRecording';
import { isRecordingId, unwrapCommand } from './record';

/** In `workspaceState`: process ID to id, folder and agent. Never any output. */
export const RECORDINGS_KEY = 'aitoolbelt.recordings';
/** After this time, VS Code has connected to all terminals of the time before the reload. */
export const RECONNECT_MS = 60_000;

export interface SavedRecording {
  /** Id of the recording. */
  id: string;
  /** Folder of the coding environment. */
  folder: string;
  /** Id of the agent. Not there for a shell, and in entries of older versions. */
  agent?: string;
}

type Saved = Record<string, SavedRecording>;

const readSaved = (context: vscode.ExtensionContext): Saved =>
  context.workspaceState.get<Saved>(RECORDINGS_KEY) ?? {};

/** Another program can have the process ID now, so the recording MUST be checked before its use. */
export function savedRecording(
  context: vscode.ExtensionContext,
  processId: number | undefined,
): SavedRecording | undefined {
  const saved = processId === undefined ? undefined : readSaved(context)[String(processId)];
  return saved && isRecordingId(saved.id) ? saved : undefined;
}

/** `undefined` also for an id that this version does not know. */
export const savedAgent = ({ agent }: SavedRecording): AgentDefinition | undefined =>
  AGENTS.find(({ id }) => id === agent);

/** What the options of a terminal say, when AI ToolBelt opened it in the container. */
export function containerTerminal(
  terminal: vscode.Terminal,
): { command: readonly string[]; recording?: SavedRecording } | undefined {
  const options = terminal.creationOptions;
  const args = 'pty' in options ? undefined : containerCommand(options);
  if (args === undefined || 'pty' in options) {
    return undefined;
  }
  const { id, command } = unwrapCommand(args);
  const agent = findAgentByCommand(command[0] ?? '');
  const { cwd } = options;
  const folder = typeof cwd === 'string' ? cwd : cwd?.fsPath;
  return id !== undefined && isRecordingId(id) && folder !== undefined
    ? { command, recording: { id, folder, ...(agent && { agent: agent.id }) } }
    : { command };
}

/**
 * `Shutdown` is a reload or the end of the window. Nobody can tell which, and after a reload the
 * terminal comes back. `Extension` is also "Stop and Close" on the phone.
 */
function isClosedForEver({ exitStatus }: vscode.Terminal): boolean {
  const { User, Extension } = vscode.TerminalExitReason;
  return exitStatus?.reason === User || exitStatus?.reason === Extension;
}

/**
 * Remembers the recordings, and ends the program in the container when its terminal closes:
 * `docker compose exec` does not do that.
 *
 * Runs always, also without the remote control: it can start after a reload.
 */
export function rememberRecordings(context: vscode.ExtensionContext): vscode.Disposable {
  const processIds = new Map<vscode.Terminal, number>();

  const change = (edit: (saved: Saved) => Saved): void => {
    context.workspaceState
      .update(RECORDINGS_KEY, edit(readSaved(context)))
      // Without the entry, the terminal cannot be shown after a reload. Nothing else is lost.
      .then(undefined, () => undefined);
  };
  const add = async (terminal: vscode.Terminal): Promise<void> => {
    const processId = await terminal.processId;
    if (processId === undefined || !vscode.window.terminals.includes(terminal)) {
      return;
    }
    processIds.set(terminal, processId);
    const recording = containerTerminal(terminal)?.recording;
    if (recording) {
      change((saved) => ({ ...saved, [processId]: recording }));
    }
  };
  const tryAdd = (terminal: vscode.Terminal): void => {
    // VS Code could not start the process.
    add(terminal).catch(() => undefined);
  };
  const keep = (isKept: (processId: string) => boolean): void => {
    const all = Object.entries(readSaved(context));
    const kept = all.filter(([processId]) => isKept(processId));
    if (kept.length < all.length) {
      change(() => Object.fromEntries(kept));
    }
  };

  vscode.window.terminals.forEach(tryAdd);
  const listeners = [
    vscode.window.onDidOpenTerminal(tryAdd),
    vscode.window.onDidCloseTerminal((terminal) => {
      const closed = processIds.get(terminal);
      processIds.delete(terminal);
      const recording =
        containerTerminal(terminal)?.recording ??
        // A shell with integration runs on this computer, so an old process ID cannot be right.
        (terminal.shellIntegration ? undefined : savedRecording(context, closed));
      // This runs Docker in the folder.
      if (recording && isClosedForEver(terminal) && vscode.workspace.isTrusted) {
        endRecording(recording);
      }
      keep((processId) => processId !== String(closed));
    }),
  ];
  const timer = setTimeout(() => {
    const open = new Set([...processIds.values()].map(String));
    keep((processId) => open.has(processId));
  }, RECONNECT_MS);
  return new vscode.Disposable(() => {
    clearTimeout(timer);
    listeners.forEach((listener) => {
      listener.dispose();
    });
  });
}
