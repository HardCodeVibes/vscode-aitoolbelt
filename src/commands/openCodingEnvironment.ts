// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { pickEnvironmentFolder } from '../environment/detection';
import { openCodingEnvironment } from '../environment/openFlow';

export const OPEN_COMMAND_ID = 'aitoolbelt.openCodingEnvironment';

/**
 * Command "AI Tools: Open coding environment".
 * Only visible when a workspace folder has docker-compose.yaml and workspace/.aitools/.
 */
export async function openCodingEnvironmentCommand(
  context: vscode.ExtensionContext,
): Promise<void> {
  const folder = await pickEnvironmentFolder();
  if (folder) {
    await openCodingEnvironment(context, folder);
  }
}
