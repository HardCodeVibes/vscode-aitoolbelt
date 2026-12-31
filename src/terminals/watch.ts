// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * What runs in the shells of this window. It is watched all the time, also while the remote
 * control is off: VS Code does not tell later which command runs, and an agent that nobody knows
 * about would look like an idle shell. Only in memory, and never any output.
 *
 * Known limits:
 * - For a program from before the reload, VS Code sends no end event. So such a shell gets no input
 *   until its next command starts.
 * - After a reload, nobody knows which terminal is a task. A task that tells about the start of a
 *   command counts as a shell from then on.
 */

import * as vscode from 'vscode';

import { RECONNECT_MS } from './remember';

interface ShellState {
  /** `false`: the shell was there before, so a program can run that VS Code did not tell about. */
  isKnown: boolean;
  running?: vscode.TerminalShellExecution | undefined;
  /** Without it, the terminal could be a task. */
  processId?: number;
  isTask?: boolean;
}

/** For the whole window: the registry comes and goes with the remote control. */
const states = new WeakMap<vscode.Terminal, ShellState>();
const listeners = new Set<(terminal: vscode.Terminal) => void>();

/** The command that runs now, also when it started before the remote control. */
export const runningCommand = (
  terminal: vscode.Terminal,
): vscode.TerminalShellExecution | undefined => states.get(terminal)?.running;

/** Also after the end of the task: then a key closes the terminal. */
export const isTask = (terminal: vscode.Terminal): boolean => states.get(terminal)?.isTask === true;

/** It is sure that this is no task, and what runs in it. Without `watchShells`, nothing is sure. */
export function isKnownShell(terminal: vscode.Terminal): boolean {
  const state = states.get(terminal);
  return state?.isKnown === true && state.processId !== undefined && state.isTask !== true;
}

/** Not for commands: VS Code has events for them. */
export function onShellFound(listener: (terminal: vscode.Terminal) => void): {
  dispose(): void;
} {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

/** MUST start before the remote control, so its listeners are called first. */
export function watchShells(): vscode.Disposable {
  const startedAt = Date.now();
  const taskIds = new Set<number>();
  /** The terminals that were there at the start. */
  const old = new WeakSet(vscode.window.terminals);

  const stateOf = (terminal: vscode.Terminal): ShellState => {
    const state = states.get(terminal) ?? { isKnown: false };
    states.set(terminal, state);
    return state;
  };
  const compare = async (terminal: vscode.Terminal): Promise<void> => {
    // It changes when VS Code uses the terminal of a task again.
    const processId = await terminal.processId;
    if (processId === undefined) {
      return;
    }
    const state = stateOf(terminal);
    const isNew = state.processId === undefined;
    const isNewTask = state.isTask !== true && taskIds.has(processId);
    state.processId = processId;
    if (isNewTask) {
      state.isTask = true;
    }
    if (isNew || isNewTask) {
      listeners.forEach((listener) => {
        listener(terminal);
      });
    }
  };
  const tryCompare = (terminal: vscode.Terminal): void => {
    // Without a process, the terminal gets no input.
    compare(terminal).catch(() => undefined);
  };

  vscode.window.terminals.forEach((terminal) => {
    // What was known before can be wrong now.
    states.set(terminal, { isKnown: false });
    tryCompare(terminal);
  });
  const disposables = [
    vscode.window.onDidOpenTerminal((terminal) => {
      // After a reload, VS Code connects to the old terminals with this event too. They have no
      // path of a shell at this moment, but a new terminal has one.
      const options = terminal.creationOptions;
      const shellPath = 'pty' in options ? undefined : options.shellPath;
      const isNew = shellPath !== undefined || Date.now() - startedAt >= RECONNECT_MS;
      stateOf(terminal).isKnown ||= isNew && !old.has(terminal);
      tryCompare(terminal);
    }),
    vscode.window.onDidCloseTerminal((terminal) => {
      const processId = states.get(terminal)?.processId;
      if (processId !== undefined) {
        // Another program can get it now.
        taskIds.delete(processId);
      }
    }),
    vscode.window.onDidStartTerminalShellExecution(({ terminal, execution }) => {
      Object.assign(stateOf(terminal), { isKnown: true, running: execution });
    }),
    vscode.window.onDidEndTerminalShellExecution(({ terminal, execution }) => {
      // An unknown terminal stays unknown: this can be a task, and then the next key closes it.
      const state = stateOf(terminal);
      // The event can come after the start of the next command.
      if (state.running === execution) {
        state.running = undefined;
      }
    }),
    vscode.tasks.onDidStartTaskProcess(({ processId }) => {
      taskIds.add(processId);
      vscode.window.terminals.forEach(tryCompare);
    }),
  ];
  return new vscode.Disposable(() => {
    disposables.forEach((item) => {
      item.dispose();
    });
  });
}
