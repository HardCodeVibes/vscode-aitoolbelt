// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Which workflow files agents can use, and where they are.

import * as vscode from 'vscode';

import { environmentOfFile } from '../../api/places';
import type { Parsed } from '../../bridge/checks';
import { type AgentFileKind, findAgentFiles, resolveAgentFile } from '../../environment/agentFiles';
import { AITOOLS_CONTAINER_FOLDER } from '../../environment/agentPaths';
import { parseTabAddress } from '../../openTabs/address';
import { possibleEnvironments, sharedFiles } from '../../openTabs/sharedFiles';
import { toContainerPath } from '../../prompts/paths';
import { ensureEnvironmentFolder, exists, fileKey } from '../../utils/folders';

/** The workflow files below .aitools. */
export const WORKFLOW_FILES: AgentFileKind = {
  extension: '.http-workflows',
  firstFolder: 'api',
  maxFiles: 200,
  noun: 'Workflows',
};

const WORKSPACE = '/workspace/';
/**
 * Only for the user, never for an agent: the path below the workspace folder of the environment. A tab
 * address gives the real path on the host.
 */
export const shownPath = ({ path }: { path: string }): string => {
  if (parseTabAddress(path)) {
    return sharedFiles()?.uriOf(path)?.fsPath ?? path;
  }
  return path.startsWith(WORKSPACE) ? path.slice(WORKSPACE.length) : path;
};

/** The files of .aitools, then the shared ones, each once. "isTab": only there because of a tab. */
export async function findWorkflowFiles(
  environment: vscode.Uri,
): Promise<{ containerPath: string; isTab: boolean }[]> {
  const own = await findAgentFiles(environment, WORKFLOW_FILES);
  const files = own.map(({ containerPath }) => ({ containerPath, isTab: false }));
  const shared = sharedFiles();
  // Not the text of the URI: one file can have more than one.
  const known = new Set(await Promise.all(own.map(({ uri }) => fileKey(uri))));
  for (const { uri } of (await shared?.files('workflows')) ?? []) {
    const key = await fileKey(uri);
    const containerPath = known.has(key) ? undefined : await shared?.addressOf(environment, uri);
    if (containerPath !== undefined) {
      known.add(key);
      files.push({ containerPath, isTab: true });
    }
  }
  return files;
}

/**
 * The file that an agent names: below .aitools (see resolveAgentFile), else a shared one. "mayBeNew" also
 * allows a missing file beside a shared OpenAPI file. Without "mustBeOpen" the tab can be closed: only for
 * clicks of the user, on a path that a tool accepted before.
 */
export async function resolveWorkflowFile(
  environment: vscode.Uri,
  path: string,
  { mayBeNew, mustBeOpen }: { mayBeNew: boolean; mustBeOpen: boolean },
): Promise<Parsed<vscode.Uri>> {
  const own = await resolveAgentFile(environment, path, WORKFLOW_FILES, mayBeNew);
  if (own.ok) {
    return own;
  }
  const shared = await sharedFiles()?.resolve(environment, path, 'workflows', mustBeOpen);
  if (shared?.ok && !mayBeNew && !(await exists(shared.value))) {
    return { ok: false, error: `${path} does not exist.` };
  }
  return shared ?? own;
}

/**
 * undefined: agents cannot use a file at this place, for example because of a link. "createFolder" makes
 * the folder of a new file in .aitools. Agents can write there, so it looks at each part of the path again.
 * Any other folder is there already, because the OpenAPI file is in it: there it only checks again if the
 * place is right, and throws if not. "mustBeOpen": see resolveWorkflowFile.
 */
export async function agentPlaceOf(
  uri: vscode.Uri,
  mustBeOpen = true,
): Promise<{ createFolder: () => Promise<unknown> } | undefined> {
  const environment = environmentOfFile(await possibleEnvironments(), uri)?.uri;
  const workspace = environment && vscode.Uri.joinPath(environment, 'workspace');
  const containerPath = workspace && toContainerPath(uri.fsPath, workspace.fsPath);
  if (workspace && containerPath?.startsWith(AITOOLS_CONTAINER_FOLDER + '/')) {
    const file = await resolveAgentFile(environment, containerPath, WORKFLOW_FILES, true);
    const folders = containerPath.split('/').slice(2, -1);
    return file.ok
      ? { createFolder: () => ensureEnvironmentFolder(workspace, folders) }
      : undefined;
  }
  const shared = sharedFiles();
  const isUsable = mustBeOpen ? await shared?.isShared(uri) : await shared?.isKnown(uri);
  return isUsable
    ? {
        createFolder: async () => {
          if (!(await shared?.isKnown(uri))) {
            throw new Error('This place cannot be used any more, for example because of a link.');
          }
        },
      }
    : undefined;
}
