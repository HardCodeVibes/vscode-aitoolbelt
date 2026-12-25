// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { removeBridge, setUpBridge } from '../bridge/agentSetup';
import type { BridgeManager } from '../bridge/bridgeManager';
import { pickEnvironmentFolder } from '../environment/detection';

export const SET_UP_BRIDGE_COMMAND_ID = 'aitoolbelt.setUpBridge';
export const REMOVE_BRIDGE_COMMAND_ID = 'aitoolbelt.removeBridge';

/** Command "AI Tools: Set up VS Code bridge": adds the MCP server "vscode-aitools" to the agents. */
export async function setUpBridgeCommand(
  context: vscode.ExtensionContext,
  manager: BridgeManager,
): Promise<void> {
  const folder = await pickEnvironmentFolder();
  if (folder) {
    await setUpBridge(context, manager, folder);
  }
}

/** Command "AI Tools: Remove VS Code bridge": removes the MCP server "vscode-aitools" from the agents. */
export async function removeBridgeCommand(
  context: vscode.ExtensionContext,
  manager: BridgeManager,
): Promise<void> {
  const folder = await pickEnvironmentFolder();
  if (folder) {
    await removeBridge(context, manager, folder);
  }
}
