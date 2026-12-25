// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';

import * as vscode from 'vscode';

import { ensureEnvironmentFolder } from '../utils/folders';
import { HANDOVERS_CONTAINER_FOLDER, HANDOVERS_FOLDER, handoverFileName } from './format';
import type { HandoverFile } from './types';

const MAX_ATTEMPTS = 100;

/** Creates the folder if it is missing. No .gitignore: the user decides about Git. */
export function ensureHandoversFolder(environment: vscode.Uri): Promise<vscode.Uri> {
  return ensureEnvironmentFolder(environment, HANDOVERS_FOLDER);
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** Writes a new file. It never overwrites one. */
export async function writeHandover(
  environment: vscode.Uri,
  file: HandoverFile,
): Promise<{ uri: vscode.Uri; containerPath: string }> {
  const folder = await ensureHandoversFolder(environment);
  // First a complete file under another name, so nobody reads a half written handover.
  const temporary = vscode.Uri.joinPath(folder, `.${randomUUID()}.tmp`);
  await vscode.workspace.fs.writeFile(
    temporary,
    new TextEncoder().encode(JSON.stringify(file, null, 2) + '\n'),
  );
  const date = new Date(file.closedAt);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const name = handoverFileName(file.title, date, attempt);
    const uri = vscode.Uri.joinPath(folder, name);
    if (await exists(uri)) {
      continue;
    }
    try {
      await vscode.workspace.fs.rename(temporary, uri, { overwrite: false });
      return { uri, containerPath: `${HANDOVERS_CONTAINER_FOLDER}/${name}` };
    } catch (error) {
      if (!(await exists(uri))) {
        await vscode.workspace.fs.delete(temporary);
        throw error;
      }
    }
  }
  await vscode.workspace.fs.delete(temporary);
  throw new Error(vscode.l10n.t('The handover file could not be written.'));
}
