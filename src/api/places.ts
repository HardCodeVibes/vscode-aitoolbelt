// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Where an API file is: its coding environment, and the folder that it can read.

import * as vscode from 'vscode';

import { isInsideFolder } from '../bridge/tools';
import { isOnDisk } from '../utils/folders';

/** The coding environment that has the file (the innermost one). */
export function environmentOfFile(
  environments: readonly vscode.WorkspaceFolder[],
  uri: vscode.Uri,
): vscode.WorkspaceFolder | undefined {
  return environments
    .filter(
      (folder) =>
        folder.uri.scheme === uri.scheme &&
        folder.uri.authority === uri.authority &&
        isInsideFolder(folder.uri.fsPath, uri.fsPath),
    )
    .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0];
}

/**
 * "workspace" of the coding environment, or the workspace folder. Without both, the own folder of a file on
 * the disk. Links to other files stay in it.
 */
export function readableRoot(
  environment: vscode.WorkspaceFolder | undefined,
  uri: vscode.Uri,
): vscode.Uri | undefined {
  if (environment) {
    const workspace = vscode.Uri.joinPath(environment.uri, 'workspace');
    if (isInsideFolder(workspace.fsPath, uri.fsPath)) {
      return workspace;
    }
  }
  const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri;
  return folder ?? (isOnDisk(uri) ? vscode.Uri.joinPath(uri, '..') : undefined);
}
