// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds AI apps in the base folders and keeps the Explorer context key up to date.
import * as os from 'node:os';

import * as vscode from 'vscode';

import { findEnvironmentFolders } from '../environment/detection';
import { readAiApp } from './aiAppZip';
import {
  APP_FOLDERS_LIMIT,
  appFolderPaths,
  baseFolders,
  classifyAppEntry,
  planLocalFolder,
  safeFolderParts,
  toAppEntryParts,
} from './discovery';
import type { AppSource, BaseFolder } from './discovery';
import { APP_ENTRY, APP_MANIFEST, appNameOf } from './manifest';
import type { AppManifest } from './manifest';

/** Context key: the folders that contain a view.tsx (see registerAppFoldersContext). */
export const APP_FOLDERS_KEY = 'aitoolbelt.appFolders';

export interface AppEntry {
  name: string;
  uri: vscode.Uri;
  kind: 'folder' | 'aiApp';
  source: AppSource;
  manifest: AppManifest;
  /** Only for folders. An icon inside an .ai-app file has no URI. */
  iconUri?: vscode.Uri;
  /** Set when the app is listed but cannot run as it is, for example a bad .manifest. */
  problem?: string;
}

export interface AppProblem {
  uri: vscode.Uri;
  message: string;
}

export interface FoundApps {
  apps: AppEntry[];
  /** Entries that were skipped: they are not apps or cannot be read. */
  problems: AppProblem[];
}

/** Finds all apps. One broken app never fails the search: it is skipped or marked. */
export async function findApps(): Promise<AppEntry[]> {
  return (await findAppsWithProblems()).apps;
}

export async function findAppsWithProblems(): Promise<FoundApps> {
  const environments = await findEnvironmentFolders();
  const environmentPaths = new Set(environments.map((folder) => folder.uri.fsPath));
  const folders = (vscode.workspace.workspaceFolders ?? [])
    .filter((folder) => ['file', 'vscode-remote'].includes(folder.uri.scheme))
    .map((folder) => ({
      path: folder.uri.fsPath,
      isEnvironment: environmentPaths.has(folder.uri.fsPath),
    }));
  const result: FoundApps = { apps: [], problems: [] };
  for (const base of baseFolders(os.homedir(), folders)) {
    const found = await readBase(base);
    result.apps.push(...found.apps);
    result.problems.push(...found.problems);
  }
  return result;
}

async function readBase(base: BaseFolder): Promise<FoundApps> {
  const result: FoundApps = { apps: [], problems: [] };
  const baseUri = vscode.Uri.file(base.path);
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(baseUri);
  } catch (error) {
    // A missing folder means no apps. Any other error is shown as a problem.
    if ((await statType(baseUri)) !== undefined) {
      result.problems.push({ uri: baseUri, message: errorText(error) });
    }
    return result;
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [fileName, type] of entries) {
    const uri = vscode.Uri.joinPath(baseUri, fileName);
    try {
      const app = await readEntry(fileName, type, uri, base.source);
      if (app) {
        result.apps.push(app);
      }
    } catch (error) {
      result.problems.push({ uri, message: errorText(error) });
    }
  }
  return result;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readEntry(
  fileName: string,
  type: vscode.FileType,
  uri: vscode.Uri,
  source: AppSource,
): Promise<AppEntry | undefined> {
  const names =
    (type & vscode.FileType.Directory) !== 0
      ? (await vscode.workspace.fs.readDirectory(uri)).map(([name]) => name)
      : [];
  const kind = classifyAppEntry(fileName, type, names);
  if (kind === 'folderApp') {
    return readFolderApp(fileName, uri, source, names);
  }
  return kind === 'aiApp' ? readZipApp(fileName, uri, source) : undefined;
}

async function readFolderApp(
  fileName: string,
  uri: vscode.Uri,
  source: AppSource,
  names: readonly string[],
): Promise<AppEntry> {
  const text = names.includes(APP_MANIFEST)
    ? new TextDecoder().decode(
        await vscode.workspace.fs.readFile(vscode.Uri.joinPath(uri, APP_MANIFEST)),
      )
    : undefined;
  const parts = toAppEntryParts(text, names);
  return {
    name: appNameOf(fileName),
    uri,
    kind: 'folder',
    source,
    manifest: parts.manifest,
    ...(parts.problem === undefined ? {} : { problem: parts.problem }),
    ...(parts.icon === undefined ? {} : { iconUri: vscode.Uri.joinPath(uri, parts.icon) }),
  };
}

/** An .ai-app file that cannot be read is listed with a problem, so the user sees it. */
async function readZipApp(fileName: string, uri: vscode.Uri, source: AppSource): Promise<AppEntry> {
  const entry: AppEntry = {
    name: appNameOf(fileName),
    uri,
    kind: 'aiApp',
    source,
    manifest: {},
  };
  try {
    const zip = readAiApp(await vscode.workspace.fs.readFile(uri));
    if (!zip.ok) {
      entry.problem = zip.error;
      return entry;
    }
    const manifest = zip.files.find((file) => file.path === APP_MANIFEST);
    const parts = toAppEntryParts(
      manifest ? new TextDecoder().decode(manifest.bytes) : undefined,
      [],
    );
    entry.manifest = parts.manifest;
    if (parts.problem !== undefined) {
      entry.problem = parts.problem;
    }
  } catch (error) {
    entry.problem = errorText(error);
  }
  return entry;
}

async function statType(uri: vscode.Uri): Promise<vscode.FileType | undefined> {
  try {
    return (await vscode.workspace.fs.stat(uri)).type;
  } catch {
    return undefined;
  }
}

/**
 * Creates a base folder (User, Team or Local) before the extension writes an app into it. The
 * container can write into `workspace`, so no part of the chain from the environment folder (or
 * home, or the workspace folder) down to the base folder may be a symbolic link: the extension
 * must never write outside the folder (like `bridgeDir`). Local also gets `.aitools/.my/.gitignore`,
 * so local apps are never committed.
 */
export async function ensureSafeFolder(base: BaseFolder): Promise<void> {
  const split = safeFolderParts(base);
  if (!split) {
    throw new Error(vscode.l10n.t('{0} is not a folder for AI apps.', base.path));
  }
  const uris: vscode.Uri[] = [];
  let current = vscode.Uri.file(split.root);
  for (const part of split.parts) {
    current = vscode.Uri.joinPath(current, part);
    uris.push(current);
  }
  const types = await Promise.all(uris.map((uri) => statType(uri)));
  const plan = planLocalFolder(split.parts.map((name, index) => ({ name, type: types[index] })));
  if ('error' in plan) {
    throw new Error(
      plan.reason === 'link'
        ? vscode.l10n.t('{0} is a symbolic link. AI apps are not saved there.', plan.name)
        : vscode.l10n.t('{0} is not a folder.', plan.name),
    );
  }
  for (const [index, uri] of uris.entries()) {
    if (types[index] === undefined) {
      await vscode.workspace.fs.createDirectory(uri);
    }
  }
  if (base.source !== 'local') {
    return;
  }
  const myFolder = uris[split.parts.indexOf('.my')] ?? current;
  const gitignore = vscode.Uri.joinPath(myFolder, '.gitignore');
  const type = await statType(gitignore);
  if (type === undefined) {
    await vscode.workspace.fs.writeFile(
      gitignore,
      new TextEncoder().encode('# Created by AI ToolBelt\n*\n'),
    );
  } else if ((type & vscode.FileType.SymbolicLink) !== 0) {
    throw new Error(
      vscode.l10n.t('{0} is a symbolic link. AI apps are not saved there.', gitignore.fsPath),
    );
  }
}

/**
 * Keeps the context key `aitoolbelt.appFolders` up to date: the folders with a view.tsx
 * (at most APP_FOLDERS_LIMIT). The Explorer menu uses `resourcePath in aitoolbelt.appFolders`.
 * VS Code sets `resourcePath` to `uri.fsPath` of the selected item, so the entries here use
 * `fsPath` too (on Windows: backslashes and the drive letter as VS Code writes it). The
 * comparison is a plain string match, so the form must be the same.
 */
export function registerAppFoldersContext(context: vscode.ExtensionContext): void {
  let timer: NodeJS.Timeout | undefined;
  let run = 0;

  const update = async (): Promise<void> => {
    // Searches can overlap. Only the newest one may set the context key.
    const current = ++run;
    let paths: string[] = [];
    try {
      const files = await vscode.workspace.findFiles(
        `**/${APP_ENTRY}`,
        '**/node_modules/**',
        APP_FOLDERS_LIMIT,
      );
      paths = appFolderPaths(files.map((uri) => uri.fsPath));
    } catch {
      // No search possible (for example a virtual file system): no folders.
    }
    if (current === run) {
      await vscode.commands.executeCommand('setContext', APP_FOLDERS_KEY, paths);
    }
  };
  const scheduleUpdate = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void update(), 500);
  };

  const watcher = vscode.workspace.createFileSystemWatcher(`**/${APP_ENTRY}`);
  watcher.onDidCreate(scheduleUpdate);
  watcher.onDidDelete(scheduleUpdate);
  context.subscriptions.push(
    watcher,
    vscode.workspace.onDidChangeWorkspaceFolders(scheduleUpdate),
    {
      dispose: () => {
        clearTimeout(timer);
      },
    },
  );
  void update();
}

/** The title of a base folder or app source in Quick Picks. */
export function sourceLabel(source: AppSource): string {
  switch (source) {
    case 'user':
      return vscode.l10n.t('User');
    case 'team':
      return vscode.l10n.t('Team');
    case 'local':
      return vscode.l10n.t('Local');
    case 'other':
      return vscode.l10n.t('Other');
  }
}
