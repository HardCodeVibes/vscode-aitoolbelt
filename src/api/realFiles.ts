// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Reads files beside an OpenAPI file. Links are resolved first, so nothing outside of a folder is read.

import { realpath } from 'node:fs/promises';
import path from 'node:path';

import * as vscode from 'vscode';

import { readRealPath, resolveInside } from '../prompts/paths';

export type ReadResult =
  | { status: 'read'; text: string; realUri: vscode.Uri }
  | { status: 'missing' | 'outside' | 'tooBig' };

/** "directly": the real file must be in the folder itself, not in one below. */
export async function readInside(
  folder: vscode.Uri,
  file: vscode.Uri,
  maxBytes: number,
  directly = false,
): Promise<ReadResult> {
  const place = await placeOf(folder, file, directly);
  if (place.status !== 'inside') {
    return { status: place.status };
  }
  return readRealPath(place.realPath, async (realPath): Promise<ReadResult> => {
    const realUri = uriOf(folder, realPath);
    const { size, type } = await vscode.workspace.fs.stat(realUri);
    if ((type & vscode.FileType.File) === 0) {
      return { status: 'missing' };
    }
    if (size > maxBytes) {
      return { status: 'tooBig' };
    }
    const bytes = await vscode.workspace.fs.readFile(realUri);
    return { status: 'read', text: new TextDecoder().decode(bytes), realUri };
  });
}

export async function placeOf(
  folder: vscode.Uri,
  file: vscode.Uri,
  directly = false,
): Promise<{ status: 'inside'; realPath: string } | { status: 'missing' | 'outside' }> {
  const place = await resolveInside(folder.fsPath, file.fsPath);
  return place.status === 'inside' &&
    directly &&
    path.dirname(place.realPath) !== (await realpath(folder.fsPath))
    ? { status: 'outside' }
    : place;
}

function uriOf(base: vscode.Uri, hostPath: string): vscode.Uri {
  const uri = vscode.Uri.file(hostPath);
  return base.scheme === 'file' ? uri : base.with({ path: uri.path });
}
