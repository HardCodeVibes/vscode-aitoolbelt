// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { pickEnvironmentFolder } from '../environment/detection';
import { SessionsPanel } from '../sessions/sessionsPanel';

export const SESSIONS_COMMAND_ID = 'aitoolbelt.openCodingSessions';

/**
 * Command "AI Tools: Open coding sessions": a tab that lists the sessions of all agents in
 * the container. Only visible when a workspace folder is a coding environment.
 */
export async function openCodingSessionsCommand(context: vscode.ExtensionContext): Promise<void> {
  const folder = await pickEnvironmentFolder();
  if (folder) {
    SessionsPanel.show(context, folder);
  }
}
