// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import path from 'node:path';

import * as vscode from 'vscode';

import { HANDOVER_EXTENSION, HANDOVER_VIEW_TYPE } from '../handovers/format';
import { activeFileUri } from './promptCommands';

export const OPEN_HANDOVER_COMMAND_ID = 'aitoolbelt.openHandover';
export const OPEN_HANDOVER_AS_JSON_COMMAND_ID = 'aitoolbelt.openHandoverAsJson';

/** The editor title menu gives the file as argument. Else the active tab is used. */
async function openAs(argument: unknown, viewType: string): Promise<void> {
  const uri = argument instanceof vscode.Uri ? argument : activeFileUri();
  if (!uri || path.posix.extname(uri.path).toLowerCase() !== HANDOVER_EXTENSION) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Open an .ai-handover file first, then run the command again.'),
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

export function openHandover(argument?: unknown): Promise<void> {
  return openAs(argument, HANDOVER_VIEW_TYPE);
}

export function openHandoverAsJson(argument?: unknown): Promise<void> {
  return openAs(argument, 'default');
}
