// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';

import * as vscode from 'vscode';

/**
 * Runs a program as a VS Code task (visible in the terminal panel) and waits until it ends.
 * A task works the same on Windows, macOS, Linux, WSL and remote hosts, because it runs
 * the program directly (no shell) on the machine of the workspace.
 *
 * Returns the exit code, or undefined if VS Code does not report one.
 */
export async function runProcessTask(options: {
  name: string;
  folder: vscode.WorkspaceFolder;
  command: string;
  args: string[];
  /** Stops the task when cancellation is requested. */
  token?: vscode.CancellationToken;
}): Promise<number | undefined> {
  const runId = randomUUID();
  const task = new vscode.Task(
    { type: 'aitoolbelt', runId },
    options.folder,
    options.name,
    'AI ToolBelt',
    new vscode.ProcessExecution(options.command, options.args, {
      cwd: options.folder.uri.fsPath,
    }),
    [],
  );
  task.presentationOptions = {
    reveal: vscode.TaskRevealKind.Always,
    panel: vscode.TaskPanelKind.Dedicated,
    clear: true,
    focus: false,
    showReuseMessage: false,
  };

  return new Promise<number | undefined>((resolve, reject) => {
    let done = false;
    const disposables: vscode.Disposable[] = [];
    const isOurs = (execution: vscode.TaskExecution): boolean =>
      execution.task.definition['runId'] === runId;
    const finish = (exitCode: number | undefined): void => {
      if (done) {
        return;
      }
      done = true;
      disposables.forEach((d) => {
        d.dispose();
      });
      resolve(exitCode);
    };

    disposables.push(
      vscode.tasks.onDidEndTaskProcess((event) => {
        if (isOurs(event.execution)) {
          finish(event.exitCode);
        }
      }),
      // Fallback: the task ended without a process end event (for example, it was terminated).
      vscode.tasks.onDidEndTask((event) => {
        if (isOurs(event.execution)) {
          setTimeout(() => {
            finish(undefined);
          }, 500);
        }
      }),
    );

    vscode.tasks.executeTask(task).then(
      (execution) => {
        if (options.token) {
          if (options.token.isCancellationRequested) {
            execution.terminate();
          }
          disposables.push(
            options.token.onCancellationRequested(() => {
              execution.terminate();
            }),
          );
        }
      },
      (error: unknown) => {
        done = true;
        disposables.forEach((d) => {
          d.dispose();
        });
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
