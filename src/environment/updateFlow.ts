// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { runCommand } from '../utils/exec';
import { runProcessTask } from '../utils/tasks';
import type { AgentDefinition } from './agents';
import { SERVICE_NAME } from './compose';
import { findInstalledAgents, prepareEnvironment } from './openFlow';
import { decideOutcome, formatUpdateResult, parseVersion, type AgentUpdateResult } from './update';

/**
 * Updates the installed AI agents in the container with their own update commands.
 * The agents live in the home volume, so the updates stay. The container is never recreated.
 */
export async function updateCodingEnvironment(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  if (!(await prepareEnvironment(context, folder))) {
    return;
  }
  const agents = await findInstalledAgents(folder);
  if (agents.length === 0) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t('No AI agent is installed in this coding environment.'),
    );
    return;
  }

  const results = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: vscode.l10n.t('Updating the AI agents'),
      cancellable: true,
    },
    async (progress, token) => {
      const done: AgentUpdateResult[] = [];
      for (const agent of agents) {
        if (token.isCancellationRequested) {
          done.push({ label: agent.label, outcome: 'skipped' });
          continue;
        }
        progress.report({
          message: agent.label,
          increment: 100 / agents.length,
        });
        done.push(await updateAgent(folder, agent, token));
      }
      return done;
    },
  );

  const t = (message: string, ...args: string[]): string => vscode.l10n.t(message, ...args);
  const summary = results.map((result) => formatUpdateResult(result, t)).join(' · ');
  const hasProblem = results.some((r) => r.outcome === 'failed' || r.outcome === 'skipped');
  const changed = results.some((r) => r.outcome === 'updated');
  const text = changed
    ? vscode.l10n.t('{0}. Restart running agents to use the new versions.', summary)
    : summary;
  if (hasProblem) {
    void vscode.window.showWarningMessage(text);
  } else {
    void vscode.window.showInformationMessage(text);
  }
}

async function updateAgent(
  folder: vscode.WorkspaceFolder,
  agent: AgentDefinition,
  token: vscode.CancellationToken,
): Promise<AgentUpdateResult> {
  const before = await readVersion(folder, agent);
  let ok = await runInContainer(folder, agent, agent.updateArgs, token);
  if (!ok && agent.updateFallbackArgs && !token.isCancellationRequested) {
    ok = await runInContainer(folder, agent, agent.updateFallbackArgs, token);
  }
  if (token.isCancellationRequested && !ok) {
    return { label: agent.label, outcome: 'skipped', before };
  }
  const after = await readVersion(folder, agent);
  return { label: agent.label, outcome: decideOutcome(ok, before, after), before, after };
}

async function readVersion(
  folder: vscode.WorkspaceFolder,
  agent: AgentDefinition,
): Promise<string | undefined> {
  const result = await runCommand(
    'docker',
    ['compose', 'exec', '-T', SERVICE_NAME, agent.command, '--version'],
    { cwd: folder.uri.fsPath, timeoutMs: 30_000 },
  );
  return parseVersion(`${result.stdout}\n${result.stderr}`);
}

/** Runs a command in the container as a visible task. Returns true on exit code 0. */
async function runInContainer(
  folder: vscode.WorkspaceFolder,
  agent: AgentDefinition,
  args: readonly string[],
  token: vscode.CancellationToken,
): Promise<boolean> {
  try {
    const exitCode = await runProcessTask({
      name: vscode.l10n.t('Update {0}: {1}', agent.label, args.join(' ')),
      folder,
      command: 'docker',
      args: ['compose', 'exec', '-T', SERVICE_NAME, ...args],
      token,
    });
    return exitCode === 0;
  } catch (error) {
    void vscode.window.showErrorMessage(
      vscode.l10n.t(
        'Could not update {0}: {1}',
        agent.label,
        error instanceof Error ? error.message : String(error),
      ),
    );
    return false;
  }
}
