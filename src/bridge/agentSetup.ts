// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import type { AgentDefinition } from '../environment/agents';
import { SERVICE_NAME } from '../environment/compose';
import { findInstalledAgents, prepareEnvironment } from '../environment/openFlow';
import {
  getBridgeConsent,
  getBridgeSetupDone,
  setBridgeConsent,
  setBridgeSetupDone,
} from '../environment/state';
import { parseVersion } from '../environment/update';
import { runCommand } from '../utils/exec';
import {
  bridgeAddArgs,
  bridgeRemoveArgs,
  bridgeShowArgs,
  isAddOk,
  isOurServer,
  isRemoveOk,
  supportsMcp,
  type BridgeAgentId,
} from './agentConfig';
import { LEGACY_MCP_SERVER_NAMES } from './protocol';
import { BRIDGE_SETTING, isBridgeEnabled, type BridgeManager } from './bridgeManager';

const WIKI_URL = 'https://github.com/HardCodeVibes/vscode-aitoolbelt/wiki/VS-Code-Bridge';

type AgentResult = { agent: AgentDefinition; status: 'ok' | 'failed' | 'skipped'; note?: string };

async function inContainer(folder: vscode.WorkspaceFolder, args: readonly string[]) {
  return runCommand('docker', ['compose', 'exec', '-T', SERVICE_NAME, ...args], {
    cwd: folder.uri.fsPath,
    timeoutMs: 60_000,
  });
}

async function addTo(folder: vscode.WorkspaceFolder, agent: AgentDefinition): Promise<AgentResult> {
  if (agent.id === 'pi') {
    const version = await inContainer(folder, ['pi', '--version']);
    if (!supportsMcp('pi', parseVersion(`${version.stdout}\n${version.stderr}`))) {
      return {
        agent,
        status: 'skipped',
        note: vscode.l10n.t('pi is too old. Run "AI Tools: Update coding environment" first.'),
      };
    }
  }
  const result = await inContainer(folder, bridgeAddArgs(agent.id));
  const output = `${result.stdout}\n${result.stderr}`.trim();
  if (!isAddOk(agent.id, result.exitCode, output)) {
    return { agent, status: 'failed', note: output.split('\n').pop() ?? '' };
  }
  // Without this, agents with an entry "vscode" of our server would see the tools twice.
  const legacy = await removeLegacy(folder, agent.id);
  return legacy === undefined ? { agent, status: 'ok' } : { agent, status: 'failed', note: legacy };
}

/** Removes the entries with old names, but only ours. Returns an error text, if any. */
async function removeLegacy(
  folder: vscode.WorkspaceFolder,
  agent: BridgeAgentId,
): Promise<string | undefined> {
  for (const name of LEGACY_MCP_SERVER_NAMES) {
    const showArgs = bridgeShowArgs(agent, name);
    if (showArgs !== undefined) {
      const shown = await inContainer(folder, showArgs);
      if (!isOurServer(agent, name, `${shown.stdout}\n${shown.stderr}`)) {
        continue;
      }
    }
    const result = await inContainer(folder, bridgeRemoveArgs(agent, name));
    const output = `${result.stdout}\n${result.stderr}`.trim();
    if (!isRemoveOk(agent, result.exitCode, output)) {
      return output.split('\n').pop() ?? '';
    }
  }
  return undefined;
}

async function removeFrom(
  folder: vscode.WorkspaceFolder,
  agent: AgentDefinition,
): Promise<AgentResult> {
  // For opencode, "mcp.js" removes the current and the old names in one step.
  const result = await inContainer(folder, bridgeRemoveArgs(agent.id));
  const output = `${result.stdout}\n${result.stderr}`.trim();
  // An old pi without "pi mcp" never had the bridge.
  if (agent.id === 'pi' && /unknown|not a command|usage/i.test(output)) {
    return { agent, status: 'ok' };
  }
  if (!isRemoveOk(agent.id, result.exitCode, output)) {
    return { agent, status: 'failed', note: output.split('\n').pop() ?? '' };
  }
  const legacy = agent.id === 'opencode' ? undefined : await removeLegacy(folder, agent.id);
  return legacy === undefined ? { agent, status: 'ok' } : { agent, status: 'failed', note: legacy };
}

function summary(results: readonly AgentResult[], done: string): string {
  const lines = results.map((r) => {
    switch (r.status) {
      case 'ok':
        return `${r.agent.label}: ${done}`;
      case 'skipped':
        return `${r.agent.label}: ${vscode.l10n.t('skipped')}${r.note ? ` (${r.note})` : ''}`;
      case 'failed':
        return `${r.agent.label}: ${vscode.l10n.t('failed')}${r.note ? ` (${r.note})` : ''}`;
    }
  });
  return lines.join('\n');
}

/** Adds the MCP server "vscode-aitools" to all installed agents. Expects a running container. */
async function configureAgents(
  context: vscode.ExtensionContext,
  manager: BridgeManager,
  folder: vscode.WorkspaceFolder,
): Promise<AgentResult[]> {
  await manager.writeScript(folder.uri);
  await manager.ensureStarted();
  const agents = await findInstalledAgents(folder);
  const results = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: vscode.l10n.t('Setting up the VS Code bridge'),
    },
    // Each agent writes its own config file, so they can run at the same time.
    () => Promise.all(agents.map((agent) => addTo(folder, agent))),
  );
  const done = results.every((r) => r.status !== 'failed');
  await setBridgeSetupDone(
    context.workspaceState,
    folder.uri.toString(),
    done ? setupKey(context, agents) : undefined,
  );
  return results;
}

function setupKey(context: vscode.ExtensionContext, agents: readonly AgentDefinition[]): string {
  const version = (context.extension.packageJSON as { version?: string }).version ?? '';
  return `${version}:${agents.map((a) => a.id).join(',')}`;
}

/**
 * Called by "Open coding environment" when the container runs, before the agent starts.
 * Asks once per environment. After "Set Up", keeps the agent entries up to date.
 */
export async function bridgeOnOpen(
  context: vscode.ExtensionContext,
  manager: BridgeManager,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  if (!isBridgeEnabled()) {
    return;
  }
  const key = folder.uri.toString();
  let consent = getBridgeConsent(context.workspaceState, key);
  if (consent === 'no') {
    return;
  }
  if (consent === undefined) {
    const setUp = vscode.l10n.t('Set Up');
    const no = vscode.l10n.t("Don't Set Up");
    const answer = await vscode.window.showInformationMessage(
      vscode.l10n.t('Set up the VS Code bridge for the AI agents?'),
      {
        modal: true,
        detail: vscode.l10n.t(
          'Claude Code, opencode and pi can then open files in this VS Code window. AI ToolBelt adds the MCP server "vscode-aitools" to their settings in the container. You can remove it later with "AI Tools: Remove VS Code bridge".',
        ),
      },
      setUp,
      no,
    );
    if (answer === undefined) {
      return; // Closed: ask again next time.
    }
    consent = answer === setUp ? 'yes' : 'no';
    await setBridgeConsent(context.workspaceState, key, consent);
    if (consent === 'no') {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('You can set up the bridge later with "AI Tools: Set up VS Code bridge".'),
      );
      return;
    }
  }
  const agents = await findInstalledAgents(folder);
  if (getBridgeSetupDone(context.workspaceState, key) === setupKey(context, agents)) {
    await manager.writeScript(folder.uri);
    await manager.ensureStarted();
    return;
  }
  const results = await configureAgents(context, manager, folder);
  const problems = results.filter((r) => r.status !== 'ok');
  if (problems.length > 0) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('VS Code bridge: {0}', summary(problems, vscode.l10n.t('ready'))),
    );
  }
}

/** Command "AI Tools: Set up VS Code bridge". */
export async function setUpBridge(
  context: vscode.ExtensionContext,
  manager: BridgeManager,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  if (!(await prepareEnvironment(context, folder))) {
    return;
  }
  await setBridgeConsent(context.workspaceState, folder.uri.toString(), 'yes');
  const results = await configureAgents(context, manager, folder);
  if (results.length === 0) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('No AI agent is installed in the container.'),
    );
    return;
  }
  const text = summary(results, vscode.l10n.t('ready'));
  const learnMore = vscode.l10n.t('Learn More');
  const openSettings = vscode.l10n.t('Open Settings');
  const failed = results.some((r) => r.status === 'failed');
  if (!isBridgeEnabled()) {
    const answer = await vscode.window.showWarningMessage(
      vscode.l10n.t(
        'The agents are set up, but the bridge is turned off in the settings ("aitoolbelt.bridge.enabled").\n{0}',
        text,
      ),
      openSettings,
    );
    if (answer === openSettings) {
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        `aitoolbelt.${BRIDGE_SETTING}`,
      );
    }
    return;
  }
  const show = failed ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  const answer = await show(
    vscode.l10n.t('VS Code bridge: {0}\nRestart running agents to use it.', text),
    learnMore,
  );
  if (answer === learnMore) {
    await vscode.env.openExternal(vscode.Uri.parse(WIKI_URL));
  }
}

/** Command "AI Tools: Remove VS Code bridge". */
export async function removeBridge(
  context: vscode.ExtensionContext,
  manager: BridgeManager,
  folder: vscode.WorkspaceFolder,
): Promise<void> {
  if (!(await prepareEnvironment(context, folder))) {
    return;
  }
  const key = folder.uri.toString();
  // opencode is cleaned up by the bridge script, so it must be there.
  await manager.writeScript(folder.uri);
  const agents = await findInstalledAgents(folder);
  const results = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: vscode.l10n.t('Removing the VS Code bridge'),
    },
    () => Promise.all(agents.map((agent) => removeFrom(folder, agent))),
  );
  await setBridgeConsent(context.workspaceState, key, 'no');
  await setBridgeSetupDone(context.workspaceState, key, undefined);
  const text = summary(results, vscode.l10n.t('removed'));
  const failed = results.some((r) => r.status === 'failed');
  const show = failed ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  void show(
    results.length === 0
      ? vscode.l10n.t('No AI agent is installed in the container.')
      : vscode.l10n.t('VS Code bridge: {0}\nRestart running agents.', text),
  );
}
