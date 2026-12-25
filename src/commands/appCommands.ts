// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as os from 'node:os';

import * as vscode from 'vscode';

import { ensureSafeFolder, sourceLabel } from '../apps/appRegistry';
import { baseFolders, type AppSource, type BaseFolder } from '../apps/discovery';
import { APP_ENTRY, appNameOf } from '../apps/manifest';
import { showAppReviews } from '../apps/reviewPanel';
import { runApp } from '../apps/runFlow';
import { scaffoldFiles, validateAppName, type AppNameProblem } from '../apps/scaffold';
import { findEnvironmentFolders } from '../environment/detection';

export const RUN_APP_COMMAND_ID = 'aitoolbelt.runApp';
export const CREATE_APP_COMMAND_ID = 'aitoolbelt.createApp';
/** The same as Run app, with the title "Run AI app" for the Explorer menu (hidden in the palette). */
export const RUN_AI_APP_COMMAND_ID = 'aitoolbelt.runAiApp';
export const SHOW_APP_REVIEWS_COMMAND_ID = 'aitoolbelt.showAppReviews';

/** AI Tools: Show app reviews. The command checks for a coding environment itself. */
export async function showAppReviewsCommand(context: vscode.ExtensionContext): Promise<void> {
  await showAppReviews(context);
}

/**
 * AI Tools: Run app. The Explorer menu gives the selected item as argument; the Command Palette
 * gives nothing, then the user picks an app.
 */
export async function runAppCommand(
  context: vscode.ExtensionContext,
  argument?: unknown,
): Promise<void> {
  await runApp(context, argument instanceof vscode.Uri ? argument : undefined);
}

function sourceHint(source: AppSource): string {
  switch (source) {
    case 'user':
      return vscode.l10n.t('For you, in every window');
    case 'team':
      return vscode.l10n.t('In this project, shared with git');
    default:
      return vscode.l10n.t('In this project, not shared with git');
  }
}

function nameProblemText(problem: AppNameProblem): string {
  switch (problem) {
    case 'empty':
      return vscode.l10n.t('Enter a name.');
    case 'badCharacter':
      return vscode.l10n.t('The name must not contain / \\ : * ? " < > | or control characters.');
    case 'leadingDot':
      return vscode.l10n.t('The name must not start with a dot.');
    case 'trailingDotOrSpace':
      return vscode.l10n.t('The name must not end with a dot or a space.');
    case 'aiAppExtension':
      return vscode.l10n.t('The name must not end with .ai-app.');
    case 'reserved':
      return vscode.l10n.t('This name is reserved by Windows. Choose another name.');
    case 'exists':
      return vscode.l10n.t('An app with this name already exists in this folder.');
  }
}

/** The names in a base folder. A file "x.ai-app" counts as the name "x". */
async function existingNames(base: vscode.Uri): Promise<string[]> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(base);
    return entries.map(([name]) => appNameOf(name));
  } catch {
    // A missing folder has no apps.
    return [];
  }
}

/**
 * AI Tools: Create app. Pick a folder -> enter a name -> write an example app -> open view.tsx.
 */
export async function createAppCommand(): Promise<void> {
  const environments = await findEnvironmentFolders();
  const environmentPaths = new Set(environments.map((folder) => folder.uri.fsPath));
  const folders = (vscode.workspace.workspaceFolders ?? [])
    .filter((folder) => ['file', 'vscode-remote'].includes(folder.uri.scheme))
    .map((folder) => ({
      path: folder.uri.fsPath,
      isEnvironment: environmentPaths.has(folder.uri.fsPath),
    }));
  const items = baseFolders(os.homedir(), folders).map((base) => ({
    label: sourceLabel(base.source),
    description: sourceHint(base.source),
    detail: base.path,
    base,
  }));
  const picked = await vscode.window.showQuickPick<{ base: BaseFolder } & vscode.QuickPickItem>(
    items,
    {
      title: vscode.l10n.t('Create App'),
      placeHolder: vscode.l10n.t('Where should the app be saved?'),
    },
  );
  if (!picked) {
    return;
  }

  const baseUri = vscode.Uri.file(picked.base.path);
  const existing = await existingNames(baseUri);
  const name = await vscode.window.showInputBox({
    title: vscode.l10n.t('Create App'),
    prompt: vscode.l10n.t('Name of the new app'),
    placeHolder: vscode.l10n.t('my-app'),
    validateInput: (value) => {
      const problem = validateAppName(value, existing);
      return problem === undefined ? undefined : nameProblemText(problem);
    },
  });
  if (name === undefined) {
    return;
  }

  // The folder may have changed while the Input Box was open. Never merge or overwrite.
  const namesNow = await existingNames(baseUri);
  if (validateAppName(name, namesNow) !== undefined) {
    throw new Error(
      vscode.l10n.t('An app with the name "{0}" already exists. Nothing was written.', name),
    );
  }
  // No symbolic links from the environment (or home) down to the base folder.
  await ensureSafeFolder(picked.base);
  const appUri = vscode.Uri.joinPath(baseUri, name);
  // createDirectory also creates the parents. The name was checked above, so no part can escape.
  await vscode.workspace.fs.createDirectory(appUri);
  for (const file of scaffoldFiles(name)) {
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(appUri, file.path), file.bytes);
  }
  const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(appUri, APP_ENTRY));
  await vscode.window.showTextDocument(document);
  void vscode.window.showInformationMessage(
    vscode.l10n.t('The app "{0}" was created. Run it with "AI Tools: Run app".', name),
  );
}
