// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { runProcessTask } from '../utils/tasks';
import { ensureTrusted } from '../utils/trust';
import { openCodingEnvironment } from './openFlow';
import { takePendingSetup } from './state';

/**
 * Runs in the new window of a just created coding environment:
 * build -> ask to start -> start -> ask to open -> `openCodingEnvironment`.
 */
export async function resumePendingSetup(context: vscode.ExtensionContext): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    return;
  }

  const setup = await takePendingSetup(
    context.globalState,
    folders.map((f) => f.uri.toString()),
  );
  if (!setup) {
    return;
  }
  const folder = folders.find((f) => f.uri.toString() === setup.folderUri);
  if (!folder) {
    return;
  }

  const trusted = await ensureTrusted(
    vscode.l10n.t('AI ToolBelt: Trust this folder to build the coding environment.'),
    true,
  );
  if (!trusted) {
    return;
  }
  await runSetup(context, folder);
}

async function runSetup(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  // 1. Build
  if (!(await runDockerCompose(folder, ['build', '--no-cache'], vscode.l10n.t('Build')))) {
    return;
  }

  // 2. Start? (default: yes)
  const yes = vscode.l10n.t('Yes');
  const start = await vscode.window.showInformationMessage(
    vscode.l10n.t('The coding environment is built. Start it now with "docker compose up -d"?'),
    { modal: true },
    yes,
    vscode.l10n.t('No'),
  );
  if (start !== yes) {
    return;
  }
  if (!(await runDockerCompose(folder, ['up', '-d'], vscode.l10n.t('Start')))) {
    return;
  }

  // 3. Open?
  const open = await vscode.window.showInformationMessage(
    vscode.l10n.t('The coding environment is running. Open it now?'),
    { modal: true },
    yes,
    vscode.l10n.t('No'),
  );
  if (open !== yes) {
    return;
  }
  await openCodingEnvironment(context, folder);
}

/** Runs `docker compose <args>` as a task. Returns true on success. */
async function runDockerCompose(
  folder: vscode.WorkspaceFolder,
  args: string[],
  title: string,
): Promise<boolean> {
  const commandLine = `docker compose ${args.join(' ')}`;
  for (;;) {
    let exitCode: number | undefined;
    try {
      exitCode = await runProcessTask({
        name: `${title}: ${commandLine}`,
        folder,
        command: 'docker',
        args: ['compose', ...args],
      });
    } catch (error) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t(
          'Could not run "{0}": {1}',
          commandLine,
          error instanceof Error ? error.message : String(error),
        ),
      );
      return false;
    }
    if (exitCode === 0) {
      return true;
    }

    const retry = vscode.l10n.t('Try Again');
    const answer = await vscode.window.showErrorMessage(
      exitCode === undefined
        ? vscode.l10n.t('"{0}" did not finish. See the terminal for details.', commandLine)
        : vscode.l10n.t(
            '"{0}" failed with exit code {1}. See the terminal for details.',
            commandLine,
            exitCode,
          ),
      retry,
    );
    if (answer !== retry) {
      return false;
    }
  }
}
