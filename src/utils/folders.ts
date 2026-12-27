// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

/** Real files, here or on the remote machine where the extension runs. Only they have a real path. */
export function isOnDisk(uri: vscode.Uri): boolean {
  return ['file', 'vscode-remote'].includes(uri.scheme);
}

async function statType(uri: vscode.Uri): Promise<vscode.FileType | undefined> {
  try {
    return (await vscode.workspace.fs.stat(uri)).type;
  } catch {
    return undefined;
  }
}

/**
 * Creates a folder below an environment if it is missing, and returns it. The container can write
 * there, so no part of the path may be a symbolic link: it could lead out of the environment.
 */
export async function ensureEnvironmentFolder(
  environment: vscode.Uri,
  parts: readonly string[],
): Promise<vscode.Uri> {
  let current = environment;
  for (const part of parts) {
    current = vscode.Uri.joinPath(current, part);
    const type = await statType(current);
    if (type === undefined) {
      await vscode.workspace.fs.createDirectory(current);
    } else if ((type & vscode.FileType.SymbolicLink) !== 0) {
      throw new Error(`${current.fsPath} is a symbolic link. AI ToolBelt does not use it.`);
    }
  }
  return current;
}
