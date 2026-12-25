// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomBytes } from 'node:crypto';

import * as vscode from 'vscode';

import { AGENTS, type AgentId } from '../environment/agents';
import { computeResources, formatGiB, type SystemInfo } from '../environment/resources';
import { addPendingSetup, getLastAgents, setLastAgents } from '../environment/state';
import {
  LAYOUT_VERSION,
  readLayoutVersion,
  readProjectName,
  renderEnvironmentFiles,
  toProjectName,
  type EnvironmentFile,
} from '../environment/templates';
import { readDockerSystemInfo, readHostSystemInfo } from '../utils/docker';

export const COMMAND_ID = 'aitoolbelt.createCodingEnvironment';

/**
 * Command "AI Tools: Create coding environment".
 *
 * 1. Pick a folder.
 * 2. Pick the AI agents (the last choice is pre-selected).
 * 3. Read CPU and memory from Docker and write all files.
 * 4. Open the folder in a new window. That window builds and starts the environment
 *    (see `resumePendingSetup`).
 */
export async function createCodingEnvironment(context: vscode.ExtensionContext): Promise<void> {
  const folderUri = await pickFolder();
  if (!folderUri) {
    return;
  }

  const agentIds = await pickAgents(context);
  if (!agentIds) {
    return;
  }

  const system = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: vscode.l10n.t('AI ToolBelt: Reading system information from Docker...'),
    },
    () => readDockerSystemInfo(),
  );
  if (!system && !(await confirmWithoutDocker())) {
    return;
  }
  const systemInfo: SystemInfo = system ?? readHostSystemInfo();

  // Keep the project name of an existing environment: it decides the name of the home volume.
  const existingCompose = await readText(vscode.Uri.joinPath(folderUri, 'docker-compose.yaml'));
  const projectName =
    (existingCompose !== undefined ? readProjectName(existingCompose) : undefined) ??
    toProjectName(baseName(folderUri), randomBytes(3).toString('hex'));

  const files = renderEnvironmentFiles({
    projectName,
    agents: AGENTS.filter((a) => agentIds.includes(a.id)),
    resources: computeResources(systemInfo),
    system: systemInfo,
  });

  const mode = await askForExistingFiles(folderUri, files, existingCompose);
  if (!mode) {
    return;
  }
  await writeFiles(folderUri, files, mode);

  await addPendingSetup(context.globalState, {
    folderUri: folderUri.toString(),
    createdAt: Date.now(),
  });
  await vscode.commands.executeCommand('vscode.openFolder', folderUri, { forceNewWindow: true });
}

async function pickFolder(): Promise<vscode.Uri | undefined> {
  const result = await vscode.window.showOpenDialog({
    title: vscode.l10n.t('Select a Folder for the Coding Environment'),
    openLabel: vscode.l10n.t('Select Folder'),
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    ...(vscode.workspace.workspaceFolders?.[0]
      ? { defaultUri: vscode.workspace.workspaceFolders[0].uri }
      : {}),
  });
  return result?.[0];
}

async function pickAgents(context: vscode.ExtensionContext): Promise<AgentId[] | undefined> {
  const last = getLastAgents(context.globalState);
  const items = AGENTS.map((agent) => ({
    label: agent.label,
    description: agent.description,
    detail: agent.url,
    picked: last.includes(agent.id),
    id: agent.id,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('AI Agents for the Coding Environment'),
    placeHolder: vscode.l10n.t('Select the AI agents to install'),
    canPickMany: true,
    ignoreFocusOut: true,
  });
  if (!picked) {
    return undefined;
  }
  if (picked.length === 0) {
    void vscode.window.showWarningMessage(vscode.l10n.t('Select at least one AI agent.'));
    return undefined;
  }

  const ids = picked.map((item) => item.id);
  await setLastAgents(context.globalState, ids);
  return ids;
}

async function confirmWithoutDocker(): Promise<boolean> {
  const host = readHostSystemInfo();
  const goOn = vscode.l10n.t('Continue');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t('Docker is not installed or not running.'),
    {
      modal: true,
      detail: vscode.l10n.t(
        'The resource limits will use the values of this computer ({0} CPUs, {1} GiB memory). You need Docker to build and start the environment.',
        host.cpus,
        formatGiB(host.memoryBytes),
      ),
    },
    goOn,
  );
  return answer === goOn;
}

type WriteMode = 'overwrite' | 'keep';

async function askForExistingFiles(
  folderUri: vscode.Uri,
  files: EnvironmentFile[],
  existingCompose: string | undefined,
): Promise<WriteMode | undefined> {
  const existing: string[] = [];
  for (const file of files) {
    if (await exists(vscode.Uri.joinPath(folderUri, file.path))) {
      existing.push(file.path);
    }
  }
  if (existing.length === 0) {
    return 'overwrite';
  }

  const overwrite = vscode.l10n.t('Overwrite');
  const keep = vscode.l10n.t('Keep Existing Files');
  let detail = existing.join('\n');
  if (existingCompose !== undefined && readLayoutVersion(existingCompose) < LAYOUT_VERSION) {
    detail +=
      '\n\n' +
      vscode.l10n.t(
        'This folder has an environment from an older AI ToolBelt version. "Overwrite" gives it a new home volume: the agent logins and settings in the old volumes are not used anymore. Docker keeps the old volumes ("docker volume ls").',
      );
  }
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t('Some files already exist in this folder.'),
    { modal: true, detail },
    keep,
    overwrite,
  );
  if (answer === overwrite) {
    return 'overwrite';
  }
  return answer === keep ? 'keep' : undefined;
}

async function writeFiles(
  folderUri: vscode.Uri,
  files: EnvironmentFile[],
  mode: WriteMode,
): Promise<void> {
  const encoder = new TextEncoder();
  for (const file of files) {
    const uri = vscode.Uri.joinPath(folderUri, file.path);
    if (mode === 'keep' && (await exists(uri))) {
      continue;
    }
    // writeFile creates missing parent folders.
    await vscode.workspace.fs.writeFile(uri, encoder.encode(file.content));
  }
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** Last part of the path of a folder URI, for example "my-env". */
function baseName(uri: vscode.Uri): string {
  const parts = uri.path.split('/').filter((part) => part !== '');
  return parts.at(-1) ?? '';
}

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}
