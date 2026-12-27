// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Saves a stored response to a file, or opens it in an editor.

import * as vscode from 'vscode';

import { isOnDisk } from '../utils/folders';
import { warn } from './dialogs';
import { isBodyReplaced } from './entryView';
import {
  kindOf,
  responseText,
  type SaveChoice,
  saveBytes,
  saveName,
  wholeText,
} from './responseView';
import type { ApiResponse } from './types';

const typeOf = ({ headers }: ApiResponse): string | undefined =>
  headers.find(([name]) => /^content-type$/i.test(name))?.[1];

/** Asks for a new file with this name, beside a file of the user if that is on a disk. */
export async function pickSaveTarget(
  title: string,
  folder: vscode.Uri,
  name: string,
): Promise<vscode.Uri | undefined> {
  const start = isOnDisk(folder) ? folder : vscode.workspace.workspaceFolders?.[0]?.uri;
  return vscode.window.showSaveDialog({
    title,
    ...(start ? { defaultUri: vscode.Uri.joinPath(start, name) } : {}),
  });
}

/** "refusal" gives the reason why a file must not be replaced. */
export async function saveResponse(
  response: ApiResponse,
  choice: SaveChoice,
  folder: vscode.Uri,
  refusal: (target: vscode.Uri) => string | undefined,
): Promise<void> {
  if (choice !== 'headers' && isBodyMissing(response)) {
    return;
  }
  const name = saveName(response.url, choice, typeOf(response));
  const target = await pickSaveTarget(vscode.l10n.t('Save Response'), folder, name);
  if (!target) {
    return;
  }
  const reason = refusal(target);
  if (reason !== undefined) {
    warn(reason);
    return;
  }
  await vscode.workspace.fs.writeFile(target, saveBytes(response, choice));
}

export async function openResponse(response: ApiResponse): Promise<void> {
  if (isBodyMissing(response)) {
    return;
  }
  const { headers, body } = response;
  const { kind, pretty, cut } = responseText(headers, body);
  const content = cut ? wholeText(headers, body) : pretty;
  if (kind === 'binary' || content === undefined) {
    warn(vscode.l10n.t('The response is no text. Save it to a file.'));
    return;
  }
  const language = kindOf(typeOf(response) ?? '');
  const document = await vscode.workspace.openTextDocument({
    content,
    language: language === 'text' || language === 'binary' ? 'plaintext' : language,
  });
  await vscode.window.showTextDocument(document, { preview: false });
}

function isBodyMissing(response: ApiResponse): boolean {
  if (!isBodyReplaced(response)) {
    return false;
  }
  warn(
    vscode.l10n.t(
      'The body could not be stored: hiding the secret values in it takes too long. You can still save the headers.',
    ),
  );
  return true;
}
