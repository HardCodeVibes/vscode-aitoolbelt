// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import path from 'node:path';

import * as vscode from 'vscode';

import { PROMPT_FORM_VIEW_TYPE } from '../prompts/promptEditor';

export const OPEN_PROMPT_FORM_COMMAND_ID = 'aitoolbelt.openPromptForm';
export const OPEN_PROMPT_TEXT_COMMAND_ID = 'aitoolbelt.openPromptText';

const PROMPT_EXTENSION = '.ai-prompt';

function isPromptUri(uri: vscode.Uri): boolean {
  return path.posix.extname(uri.path).toLowerCase() === PROMPT_EXTENSION;
}

/** The file of the active tab: a text editor or a custom editor (the form). */
export function activeFileUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) {
    return input.uri;
  }
  return vscode.window.activeTextEditor?.document.uri;
}

/**
 * The menu in the editor title gives the file as argument. Other ways to run the command
 * (palette, key binding) use the active tab. The command checks the file type itself.
 */
function promptUriOf(argument: unknown): vscode.Uri | undefined {
  const uri = argument instanceof vscode.Uri ? argument : activeFileUri();
  if (uri && isPromptUri(uri)) {
    return uri;
  }
  void vscode.window.showWarningMessage(
    vscode.l10n.t('Open an .ai-prompt file first, then run the command again.'),
  );
  return undefined;
}

/** Opens the form view of the file in the same tab group. */
export async function openPromptForm(argument?: unknown): Promise<void> {
  const uri = promptUriOf(argument);
  if (uri) {
    await vscode.commands.executeCommand(
      'vscode.openWith',
      uri,
      PROMPT_FORM_VIEW_TYPE,
      vscode.window.tabGroups.activeTabGroup.viewColumn,
    );
  }
}

/** Opens the text editor of the file in the same tab group. */
export async function openPromptText(argument?: unknown): Promise<void> {
  const uri = promptUriOf(argument);
  if (uri) {
    await vscode.commands.executeCommand(
      'vscode.openWith',
      uri,
      'default',
      vscode.window.tabGroups.activeTabGroup.viewColumn,
    );
  }
}
