// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { findAgentTargets } from '../prompts/targets';
import type { ProgressRecord } from './types';

/** Platforms where `vscode.openFolder` opens a second window. */
export const FOCUS_UNSUPPORTED: readonly NodeJS.Platform[] = [];

/** Shows the agent of a progress: its terminal in this window, or the other window. */
export async function focusEnvironment(record: ProgressRecord): Promise<void> {
  const { uri, name, workspaceFile } = record.environment;
  const folder = vscode.workspace.workspaceFolders?.find((f) => f.uri.toString() === uri);
  if (folder) {
    const targets = findAgentTargets(folder).filter(
      ({ agent }) => record.agent === undefined || agent.id === record.agent,
    );
    if (targets.length === 1) {
      targets[0]?.terminal.show();
    }
    return;
  }
  const target = vscode.Uri.parse(workspaceFile ?? uri);
  // A workspace that was never saved cannot be opened again by its address.
  if (target.scheme === 'untitled' || FOCUS_UNSUPPORTED.includes(process.platform)) {
    void vscode.window.showInformationMessage(vscode.l10n.t('Switch to the window {0}.', name));
    return;
  }
  // VS Code looks for a window with this folder first and gives it the focus. This is not in the
  // API docs (see windowsMainService.ts of VS Code). A window that was closed opens again.
  await vscode.commands.executeCommand('vscode.openFolder', target, { forceNewWindow: true });
}
