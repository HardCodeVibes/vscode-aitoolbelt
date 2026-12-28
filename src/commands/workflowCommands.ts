// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { entryNameProblem } from '../archives/safePaths';
import { hasHiddenCharacters } from '../bridge/checks';
import { writeNewFile } from '../utils/folders';
import { ensureTrusted } from '../utils/trust';
import { newFileText } from '../workflows/operations';
import { WORKFLOWS_VIEW_TYPE } from '../workflows/protocol';
import { isWorkflowsFile, WORKFLOWS_EXTENSION } from '../workflows/workflowService';
import { activeFileUri } from './promptCommands';

export const OPEN_WORKFLOWS_AS_JSON_COMMAND_ID = 'aitoolbelt.openWorkflowsAsJson';
export const CREATE_WORKFLOWS_FILE_COMMAND_ID = 'aitoolbelt.createWorkflowsFile';
/** It runs "showAgentReviews". */
export const SHOW_WORKFLOW_REVIEWS_COMMAND_ID = 'aitoolbelt.showWorkflowReviews';

const MAX_NAME_LENGTH = 100;

/** The editor title menu gives the file as argument. Else the active tab is used. */
export async function openWorkflowsAsJson(argument?: unknown): Promise<void> {
  const uri = argument instanceof vscode.Uri ? argument : activeFileUri();
  if (!uri || !isWorkflowsFile(uri.path)) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Open an .http-workflows file first, then run the command again.'),
    );
    return;
  }
  await vscode.commands.executeCommand(
    'vscode.openWith',
    uri,
    'default',
    vscode.window.tabGroups.activeTabGroup.viewColumn,
  );
}

/** The name of the file from what the user typed, also with the ending. */
function fileName(typed: string): string {
  const name = typed.trim();
  return isWorkflowsFile(name) ? name : name + WORKFLOWS_EXTENSION;
}

function nameProblem(typed: string): string | undefined {
  const name = fileName(typed);
  const isValid =
    name.length > WORKFLOWS_EXTENSION.length &&
    name.length <= MAX_NAME_LENGTH &&
    !/[\\/]/.test(name) &&
    !hasHiddenCharacters(name) &&
    // Windows reserves names like "con", and the file can go there later.
    entryNameProblem(name, 'win32') === undefined;
  return isValid ? undefined : vscode.l10n.t('Enter a file name without a folder.');
}

/** For workflows without an OpenAPI file. The client makes the file of an OpenAPI file itself. */
export async function createWorkflowsFile(): Promise<void> {
  if (!(await ensureTrusted(vscode.l10n.t('Trust this folder to create workflows.'), false))) {
    return;
  }
  const defaultUri = vscode.workspace.workspaceFolders?.[0]?.uri;
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    title: vscode.l10n.t('Create Workflows File'),
    openLabel: vscode.l10n.t('Create File Here'),
    ...(defaultUri ? { defaultUri } : {}),
  });
  const folder = picked?.[0];
  if (!folder) {
    return;
  }
  const typed = await vscode.window.showInputBox({
    title: vscode.l10n.t('Create Workflows File'),
    prompt: vscode.l10n.t('Name of the new file, for example smoke-test'),
    validateInput: nameProblem,
  });
  if (typed === undefined || nameProblem(typed) !== undefined) {
    return;
  }
  const name = fileName(typed);
  if (!(await writeNewFile(folder, name, new TextEncoder().encode(newFileText())))) {
    throw new Error(vscode.l10n.t('{0} is already there. Use another name.', name));
  }
  await vscode.commands.executeCommand(
    'vscode.openWith',
    vscode.Uri.joinPath(folder, name),
    WORKFLOWS_VIEW_TYPE,
  );
}
