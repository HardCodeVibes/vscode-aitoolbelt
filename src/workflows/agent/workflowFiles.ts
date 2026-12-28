// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Which workflow files agents can use, and where they are.

import * as vscode from 'vscode';

import { environmentOfFile } from '../../api/places';
import { type AgentFileKind, resolveAgentFile } from '../../environment/agentFiles';
import { findEnvironmentFolders } from '../../environment/detection';
import { toContainerPath } from '../../prompts/paths';
import { ensureEnvironmentFolder } from '../../utils/folders';

/** The workflow files that agents can use. */
export const WORKFLOW_FILES: AgentFileKind = {
  extension: '.http-workflows',
  firstFolder: 'api',
  maxFiles: 200,
  noun: 'Workflows',
};

const WORKSPACE = '/workspace/';
/** For the user: the container path below the workspace folder of the environment. */
export const shownPath = ({ path }: { path: string }): string =>
  path.startsWith(WORKSPACE) ? path.slice(WORKSPACE.length) : path;

/**
 * undefined: agents cannot use a file at this place, for example because of a link. "createFolder" makes
 * the folder of a new file. Agents can write there, so it looks at each part of the path again.
 */
export async function agentPlaceOf(
  uri: vscode.Uri,
): Promise<{ createFolder: () => Promise<unknown> } | undefined> {
  const environment = environmentOfFile(await findEnvironmentFolders(), uri)?.uri;
  if (!environment) {
    return undefined;
  }
  const workspace = vscode.Uri.joinPath(environment, 'workspace');
  const containerPath = toContainerPath(uri.fsPath, workspace.fsPath);
  if (
    containerPath === undefined ||
    !(await resolveAgentFile(environment, containerPath, WORKFLOW_FILES, true)).ok
  ) {
    return undefined;
  }
  const folders = containerPath.split('/').slice(2, -1);
  return { createFolder: () => ensureEnvironmentFolder(workspace, folders) };
}
