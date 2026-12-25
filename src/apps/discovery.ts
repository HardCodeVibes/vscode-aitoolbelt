// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: where AI apps live. No vscode, so it is easy to test (also with Windows paths).
import * as nodePath from 'node:path';

import { AI_APP_EXT, APP_ENTRY, parseManifest, pickIcon } from './manifest';
import type { AppManifest } from './manifest';

export type AppSource = 'user' | 'team' | 'local' | 'other';

export interface BaseFolder {
  source: AppSource;
  /** Absolute path of the folder that holds the apps. */
  path: string;
}

/** The Explorer context key holds at most this many app folders. */
export const APP_FOLDERS_LIMIT = 1000;

/** The bit flags of `vscode.FileType` (same values), so this module needs no vscode. */
export const FILE_TYPE = { file: 1, directory: 2, symbolicLink: 64 } as const;

const AITOOLS = '.aitools';
const MY = '.my';
const APPS = 'apps';
const WORKSPACE = 'workspace';

/**
 * All base folders, the user folder first. An environment folder keeps its apps below
 * `workspace/`, because only that folder is shared with the container.
 */
export function baseFolders(
  home: string,
  folders: readonly { path: string; isEnvironment: boolean }[],
  pathApi: typeof nodePath = nodePath,
): BaseFolder[] {
  const result: BaseFolder[] = [{ source: 'user', path: pathApi.join(home, AITOOLS, APPS) }];
  for (const folder of folders) {
    const root = folder.isEnvironment ? pathApi.join(folder.path, WORKSPACE) : folder.path;
    result.push(
      { source: 'team', path: pathApi.join(root, AITOOLS, APPS) },
      { source: 'local', path: pathApi.join(root, AITOOLS, MY, APPS) },
    );
  }
  // Two workspace folders can be the same folder: list each base folder once.
  // Windows ignores the letter case in paths.
  const key = (value: string): string => (pathApi.sep === '\\' ? value.toLowerCase() : value);
  const seen = new Set<string>();
  return result.filter((base) => {
    const id = key(base.path);
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
    return true;
  });
}

/** The file that marks a coding environment folder. It is outside of `workspace/`. */
export const ENVIRONMENT_COMPOSE_FILE = 'docker-compose.yaml';

/**
 * True if an agent in a container can write the path: it is strictly below `<P>/workspace` of
 * a folder P whose `docker-compose.yaml` is a file. Only this file counts: an agent can change
 * everything below `workspace/` (for example replace `workspace/.aitools` with a file), but not
 * the environment folder itself. Pass the real path (`fs.realpath`), because a symbolic link
 * can point into or out of `workspace`. `isFile` checks one path on the disk.
 */
export async function isBelowEnvironmentWorkspace(
  realPath: string,
  isFile: (file: string) => Promise<boolean>,
  pathApi: typeof nodePath = nodePath,
): Promise<boolean> {
  for (const candidate of environmentRootCandidates(realPath, pathApi)) {
    if (await isFile(pathApi.join(candidate, ENVIRONMENT_COMPOSE_FILE))) {
      return true;
    }
  }
  return false;
}

/**
 * The folders that could be a coding environment holding the app: each parent whose
 * `workspace` folder holds `appRoot` (strictly below it). isBelowEnvironmentWorkspace checks
 * each one for docker-compose.yaml. Pass the real path of the app.
 * This finds environments that are not open as a workspace folder.
 */
export function environmentRootCandidates(
  appRoot: string,
  pathApi: typeof nodePath = nodePath,
): string[] {
  const result: string[] = [];
  const same = (a: string, b: string): boolean =>
    pathApi.sep === '\\' ? a.toLowerCase() === b.toLowerCase() : a === b;
  let current = pathApi.resolve(appRoot);
  for (;;) {
    const parent = pathApi.dirname(current);
    if (parent === current) {
      return result;
    }
    if (same(pathApi.basename(parent), WORKSPACE)) {
      const environment = pathApi.dirname(parent);
      if (environment !== parent) {
        result.push(environment);
      }
    }
    current = parent;
  }
}

/**
 * Splits a local base folder (`.../.aitools/.my/apps`) into the folder that must exist
 * (`root`) and the names below it. `workspace` is part of `parts` for an environment, so the
 * caller checks it for symbolic links too. Returns undefined for any other folder.
 */
export function localFolderParts(
  basePath: string,
  pathApi: typeof nodePath = nodePath,
): { root: string; parts: string[] } | undefined {
  const my = pathApi.dirname(basePath);
  const aitools = pathApi.dirname(my);
  if (
    pathApi.basename(basePath) !== APPS ||
    pathApi.basename(my) !== MY ||
    pathApi.basename(aitools) !== AITOOLS
  ) {
    return undefined;
  }
  const parent = pathApi.dirname(aitools);
  if (pathApi.basename(parent) === WORKSPACE) {
    return { root: pathApi.dirname(parent), parts: [WORKSPACE, AITOOLS, MY, APPS] };
  }
  return { root: parent, parts: [AITOOLS, MY, APPS] };
}

/**
 * Splits a user or team base folder (`.../.aitools/apps`) like localFolderParts: `root` must
 * exist, every name in `parts` is checked for symbolic links. Returns undefined for any other
 * folder.
 */
export function sharedFolderParts(
  basePath: string,
  pathApi: typeof nodePath = nodePath,
): { root: string; parts: string[] } | undefined {
  const aitools = pathApi.dirname(basePath);
  if (pathApi.basename(basePath) !== APPS || pathApi.basename(aitools) !== AITOOLS) {
    return undefined;
  }
  const parent = pathApi.dirname(aitools);
  if (pathApi.basename(parent) === WORKSPACE) {
    return { root: pathApi.dirname(parent), parts: [WORKSPACE, AITOOLS, APPS] };
  }
  return { root: parent, parts: [AITOOLS, APPS] };
}

/**
 * The folder chain of a base folder that must be checked before the extension writes into it:
 * from the environment folder (or home, or the workspace folder) down to the base folder.
 * Undefined for "other" folders and for paths that do not have the form of their source.
 */
export function safeFolderParts(
  base: BaseFolder,
  pathApi: typeof nodePath = nodePath,
): { root: string; parts: string[] } | undefined {
  switch (base.source) {
    case 'local':
      return localFolderParts(base.path, pathApi);
    case 'user':
    case 'team':
      return sharedFolderParts(base.path, pathApi);
    case 'other':
      return undefined;
  }
}

/** The folders of the found `view.tsx` files: unique, sorted, at most APP_FOLDERS_LIMIT. */
export function appFolderPaths(
  viewFiles: readonly string[],
  pathApi: typeof nodePath = nodePath,
): string[] {
  const folders = new Set(viewFiles.map((file) => pathApi.dirname(file)));
  return [...folders].sort().slice(0, APP_FOLDERS_LIMIT);
}

export type AppEntryClass = 'folderApp' | 'aiApp' | 'skip';

/**
 * What a directory entry is. `type` holds the `vscode.FileType` bits. A folder is an app only
 * if it has the entry file (`childNames` are the names inside it).
 */
export function classifyAppEntry(
  name: string,
  type: number,
  childNames: readonly string[] = [],
): AppEntryClass {
  if ((type & FILE_TYPE.directory) !== 0) {
    return childNames.includes(APP_ENTRY) ? 'folderApp' : 'skip';
  }
  if ((type & FILE_TYPE.file) !== 0 && name.toLowerCase().endsWith(AI_APP_EXT)) {
    return 'aiApp';
  }
  return 'skip';
}

/**
 * Plans the creation of a folder chain. `parts` are the names from the top, each with the type
 * from `stat` (undefined: it does not exist). Nothing may be a symbolic link or a file: the
 * extension must never write outside the folder. Nothing is created before the whole chain is ok.
 */
export function planLocalFolder(
  parts: readonly { name: string; type: number | undefined }[],
): { create: string[] } | { error: string; reason: 'link' | 'notFolder'; name: string } {
  const create: string[] = [];
  for (const { name, type } of parts) {
    if (type === undefined) {
      create.push(name);
    } else if ((type & FILE_TYPE.symbolicLink) !== 0) {
      return { error: `${name} is a symbolic link. AI apps do not use it.`, reason: 'link', name };
    } else if ((type & FILE_TYPE.directory) === 0) {
      return { error: `${name} is not a folder.`, reason: 'notFolder', name };
    }
  }
  return { create };
}

/** Manifest, problem and icon of an app. A bad manifest is a problem, not a reason to hide it. */
export function toAppEntryParts(
  manifestText: string | undefined,
  iconNames: readonly string[],
): { manifest: AppManifest; problem?: string; icon?: string } {
  const icon = pickIcon(iconNames);
  const result: { manifest: AppManifest; problem?: string; icon?: string } = { manifest: {} };
  if (manifestText !== undefined) {
    const parsed = parseManifest(manifestText);
    if (parsed.ok) {
      result.manifest = parsed.value;
    } else {
      result.problem = parsed.error;
    }
  }
  if (icon !== undefined) {
    result.icon = icon;
  }
  return result;
}
