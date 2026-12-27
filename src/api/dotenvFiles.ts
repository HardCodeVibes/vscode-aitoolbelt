// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The .env files beside an OpenAPI file. The values are secrets: they are only given to the send.

import * as vscode from 'vscode';

import type { DotenvInput } from '../prompts/resolver';
import { isOnDisk } from '../utils/folders';
import { environmentOf, parseDotenv } from './dotenv';
import { placeOf, readInside } from './realFiles';

const MAX_BYTES = 1024 * 1024;

/** The names of the environments, '' (Default) first. */
export async function listEnvironments(folder: vscode.Uri): Promise<string[]> {
  if (!vscode.workspace.isTrusted || !isOnDisk(folder)) {
    return [];
  }
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(folder);
  } catch {
    // For example without the right to list the folder. The client works without these files.
    return [];
  }
  const names = await Promise.all(
    entries.map(async ([fileName, type]) => {
      const name = environmentOf(fileName);
      if (name === undefined || (type & vscode.FileType.Directory) !== 0) {
        return [];
      }
      const place = await placeOf(folder, vscode.Uri.joinPath(folder, fileName), true);
      return place.status === 'inside' ? [name] : [];
    }),
  );
  return names.flat().sort((a, b) => (a < b ? -1 : 1));
}

/** The values of the chosen file, and never of another one. The problem is a translated text. */
export async function readEnvironment(
  folder: vscode.Uri,
  name: string | undefined,
  hasFiles: boolean,
): Promise<DotenvInput> {
  if (!vscode.workspace.isTrusted) {
    return { problem: vscode.l10n.t('Trust this folder to read .env files.') };
  }
  if (name === undefined) {
    return {
      problem: hasFiles
        ? vscode.l10n.t('Choose an environment first.')
        : vscode.l10n.t('There is no .env file beside the OpenAPI file.'),
    };
  }
  const fileName = name === '' ? '.env' : '.env.' + name;
  const file = vscode.Uri.joinPath(folder, fileName);
  let result: Awaited<ReturnType<typeof readInside>>;
  try {
    result = await readInside(folder, file, MAX_BYTES, true);
  } catch {
    return { problem: vscode.l10n.t('The file {0} cannot be read. Try again.', fileName) };
  }
  switch (result.status) {
    case 'read':
      return { fileName, values: parseDotenv(result.text) };
    case 'missing':
      return {
        problem: vscode.l10n.t('The file {0} is not there. Choose another environment.', fileName),
      };
    case 'outside':
      return {
        problem: vscode.l10n.t(
          'The file {0} is a link to another folder. It is not read.',
          fileName,
        ),
      };
    case 'tooBig':
      return { problem: vscode.l10n.t('The file {0} is larger than 1 MB.', fileName) };
  }
}
