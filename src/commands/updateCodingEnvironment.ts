// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { pickEnvironmentFolder } from '../environment/detection';
import { updateCodingEnvironment } from '../environment/updateFlow';

export const UPDATE_COMMAND_ID = 'aitoolbelt.updateCodingEnvironment';

/**
 * Command "AI Tools: Update coding environment": updates Claude Code, opencode and pi in the
 * container. Only visible when a workspace folder is a coding environment.
 */
export async function updateCodingEnvironmentCommand(
  context: vscode.ExtensionContext,
): Promise<void> {
  const folder = await pickEnvironmentFolder();
  if (folder) {
    await updateCodingEnvironment(context, folder);
  }
}
