// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

/**
 * Tasks and Docker Compose commands must not run in an untrusted folder:
 * docker-compose.yaml could come from someone else.
 *
 * Shows a message with a button that opens the trust settings.
 * - `wait: false` returns false at once if the folder is not trusted.
 * - `wait: true` waits until the user trusts the folder.
 */
export async function ensureTrusted(message: string, wait: boolean): Promise<boolean> {
  if (vscode.workspace.isTrusted) {
    return true;
  }

  const manage = vscode.l10n.t('Manage Workspace Trust');
  void vscode.window.showWarningMessage(message, manage).then((answer) => {
    if (answer === manage) {
      void vscode.commands.executeCommand('workbench.trust.manage');
    }
  });
  if (!wait) {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    const listener = vscode.workspace.onDidGrantWorkspaceTrust(() => {
      listener.dispose();
      resolve(true);
    });
  });
}
