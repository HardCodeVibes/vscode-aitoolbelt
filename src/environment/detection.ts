// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

/** Context key: true if a workspace folder is a coding environment. */
export const CONTEXT_KEY = 'aitoolbelt.hasCodingEnvironment';

export const COMPOSE_FILE = 'docker-compose.yaml';
export const AITOOLS_FOLDER = 'workspace/.aitools';

/** A folder is a coding environment if it has docker-compose.yaml and workspace/.aitools/. */
export async function isCodingEnvironment(folderUri: vscode.Uri): Promise<boolean> {
  const [compose, aitools] = await Promise.all([
    statType(vscode.Uri.joinPath(folderUri, COMPOSE_FILE)),
    statType(vscode.Uri.joinPath(folderUri, AITOOLS_FOLDER)),
  ]);
  return (
    compose !== undefined &&
    (compose & vscode.FileType.File) !== 0 &&
    aitools !== undefined &&
    (aitools & vscode.FileType.Directory) !== 0
  );
}

/**
 * URI schemes of folders on a real disk. "vscode-remote" is a folder on the remote machine in
 * a remote window, where the extension host (and Docker) runs too. Other schemes (virtual file
 * systems) have no path that Docker can use.
 */
const SUPPORTED_SCHEMES = ['file', 'vscode-remote'];

/** All workspace folders that are coding environments. */
export async function findEnvironmentFolders(): Promise<vscode.WorkspaceFolder[]> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) =>
    SUPPORTED_SCHEMES.includes(f.uri.scheme),
  );
  const checks = await Promise.all(folders.map((f) => isCodingEnvironment(f.uri)));
  return folders.filter((_folder, index) => checks[index]);
}

/**
 * Returns the coding environment of the window. Asks if there is more than one.
 * Shows a message and returns undefined if there is none.
 */
export async function pickEnvironmentFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = await findEnvironmentFolders();
  if (folders.length === 0) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t(
        'No coding environment found. A coding environment has a docker-compose.yaml file and a workspace/.aitools folder.',
      ),
    );
    return undefined;
  }
  if (folders.length === 1) {
    return folders[0];
  }
  const picked = await vscode.window.showQuickPick(
    folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })),
    { placeHolder: vscode.l10n.t('Pick the coding environment') },
  );
  return picked?.folder;
}

/**
 * Keeps the context key up to date: at start, when workspace folders change, and when
 * docker-compose.yaml or workspace/.aitools is created or deleted.
 */
export function registerEnvironmentContext(
  context: vscode.ExtensionContext,
  onChange?: (folders: vscode.WorkspaceFolder[]) => void,
): void {
  let watchers: vscode.Disposable[] = [];
  let timer: NodeJS.Timeout | undefined;
  let run = 0;

  const update = async (): Promise<void> => {
    // Checks can overlap. Only the newest check may set the context key.
    const current = ++run;
    const folders = await findEnvironmentFolders();
    if (current === run) {
      onChange?.(folders);
      await vscode.commands.executeCommand('setContext', CONTEXT_KEY, folders.length > 0);
    }
  };
  const scheduleUpdate = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void update(), 300);
  };
  const watchFolders = (): void => {
    watchers.forEach((w) => {
      w.dispose();
    });
    watchers = (vscode.workspace.workspaceFolders ?? []).map((folder) => {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, `{${COMPOSE_FILE},workspace,${AITOOLS_FOLDER}}`),
      );
      watcher.onDidCreate(scheduleUpdate);
      watcher.onDidDelete(scheduleUpdate);
      return watcher;
    });
  };

  watchFolders();
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      watchFolders();
      scheduleUpdate();
    }),
    {
      dispose: () => {
        clearTimeout(timer);
        watchers.forEach((w) => {
          w.dispose();
        });
      },
    },
  );
  void update();
}

async function statType(uri: vscode.Uri): Promise<vscode.FileType | undefined> {
  try {
    return (await vscode.workspace.fs.stat(uri)).type;
  } catch {
    return undefined;
  }
}
