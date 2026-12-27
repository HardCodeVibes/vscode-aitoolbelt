// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { hasApiExtension } from '../api/openApiContext';
import { API_CLIENT_VIEW_TYPE } from '../api/protocol';
import { activeFileUri } from './promptCommands';

export const OPEN_API_CLIENT_COMMAND_ID = 'aitoolbelt.openApiClient';
export const OPEN_API_FILE_AS_TEXT_COMMAND_ID = 'aitoolbelt.openApiFileAsText';

/** The editor title menu gives the file as argument. Else the active tab is used. */
async function openAs(argument: unknown, viewType: string): Promise<void> {
  const uri = argument instanceof vscode.Uri ? argument : activeFileUri();
  if (!uri || !hasApiExtension(uri)) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Open a JSON or YAML file first, then run the command again.'),
    );
    return;
  }
  await vscode.commands.executeCommand(
    'vscode.openWith',
    uri,
    viewType,
    vscode.window.tabGroups.activeTabGroup.viewColumn,
  );
}

export function openApiClient(argument?: unknown): Promise<void> {
  return openAs(argument, API_CLIENT_VIEW_TYPE);
}

export function openApiFileAsText(argument?: unknown): Promise<void> {
  return openAs(argument, 'default');
}
