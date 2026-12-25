// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { TABLE_TEXT_VIEW_TYPE } from '../tables/csvEditor';
import { formatOf, TEXT_ENDINGS } from '../tables/formats';
import { MAX_TEXT_BYTES } from '../tables/limits';
import { activeFileUri } from './promptCommands';

export const OPEN_AS_TABLE_COMMAND_ID = 'aitoolbelt.openAsTable';
export const OPEN_TABLE_AS_TEXT_COMMAND_ID = 'aitoolbelt.openTableAsText';

/**
 * The menu in the editor title gives the file as argument. Other ways to run the command
 * (palette, key binding) use the active tab. The command checks the file type itself.
 */
function tableUriOf(argument: unknown): vscode.Uri | undefined {
  const uri = argument instanceof vscode.Uri ? argument : activeFileUri();
  if (uri && TEXT_ENDINGS.includes(formatOf(uri.path) ?? '')) {
    return uri;
  }
  void vscode.window.showWarningMessage(
    vscode.l10n.t('Open a CSV or TSV file first, then run the command again.'),
  );
  return undefined;
}

/** VS Code does not give such a file to extensions, so the editor could not say why. */
async function isTooLarge(uri: vscode.Uri): Promise<boolean> {
  try {
    return (await vscode.workspace.fs.stat(uri)).size > MAX_TEXT_BYTES;
  } catch {
    // For example an untitled document. VS Code shows the error when it cannot open the file.
    return false;
  }
}

async function openWith(uri: vscode.Uri, viewType: string): Promise<void> {
  await vscode.commands.executeCommand(
    'vscode.openWith',
    uri,
    viewType,
    vscode.window.tabGroups.activeTabGroup.viewColumn,
  );
}

/** Opens the table of a CSV or TSV file in the same tab group. */
export async function openAsTable(argument?: unknown): Promise<void> {
  const uri = tableUriOf(argument);
  if (uri === undefined) {
    return;
  }
  if (await isTooLarge(uri)) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('This file is too large to show as a table. The limit is 50 MB.'),
    );
    return;
  }
  await openWith(uri, TABLE_TEXT_VIEW_TYPE);
}

/** Opens the text editor of the file in the same tab group. */
export async function openTableAsText(argument?: unknown): Promise<void> {
  const uri = tableUriOf(argument);
  if (uri) {
    await openWith(uri, 'default');
  }
}
