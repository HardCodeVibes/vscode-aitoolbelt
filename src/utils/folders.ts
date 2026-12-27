// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

/** Real files, here or on the remote machine where the extension runs. Only they have a real path. */
export function isOnDisk(uri: vscode.Uri): boolean {
  return ['file', 'vscode-remote'].includes(uri.scheme);
}

export async function statType(uri: vscode.Uri): Promise<vscode.FileType | undefined> {
  try {
    return (await vscode.workspace.fs.stat(uri)).type;
  } catch {
    return undefined;
  }
}

/** Also true for a link without a target. */
export async function exists(uri: vscode.Uri): Promise<boolean> {
  return (await statType(uri)) !== undefined;
}

/** The same text for the same file, no matter how its path is written. */
export async function fileKey(uri: vscode.Uri): Promise<string> {
  if (!isOnDisk(uri)) {
    return uri.toString();
  }
  try {
    return await realpath(uri.fsPath);
  } catch {
    const folder = path.dirname(uri.fsPath);
    const real = await realpath(folder).catch(() => folder);
    return path.join(real, path.basename(uri.fsPath));
  }
}

/**
 * Writes a new file. False: a file with this name is there, and it stays as it is. First the
 * content gets another name, so nobody sees half a file. VS Code looks for the target first and
 * renames then, so the caller must not run two of these for one target at the same time.
 */
export async function writeNewFile(
  folder: vscode.Uri,
  name: string,
  content: Uint8Array,
): Promise<boolean> {
  const target = vscode.Uri.joinPath(folder, name);
  if (await exists(target)) {
    return false;
  }
  const temporary = vscode.Uri.joinPath(folder, `.${randomUUID()}.tmp`);
  try {
    await vscode.workspace.fs.writeFile(temporary, content);
    await vscode.workspace.fs.rename(temporary, target, { overwrite: false });
    return true;
  } catch (error) {
    await vscode.workspace.fs.delete(temporary).then(undefined, () => undefined);
    if (await exists(target)) {
      return false;
    }
    throw error;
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
