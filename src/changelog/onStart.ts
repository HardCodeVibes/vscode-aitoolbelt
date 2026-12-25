// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { decideChangelogOnStart } from './changelog';
import { ChangelogPanel, isShowOnUpdateEnabled } from './changelogPanel';

/** Version of the extension that ran the last time (on this machine). */
export const KEY_INSTALLED_VERSION = 'aitoolbelt.installedVersion';

/**
 * Opens the changelog once after an update. Saves the current version first, so other windows
 * that start later see no update and do not open the tab again.
 */
export async function showChangelogAfterUpdate(context: vscode.ExtensionContext): Promise<void> {
  const current = String((context.extension.packageJSON as { version?: unknown }).version);
  const stored = context.globalState.get<unknown>(KEY_INSTALLED_VERSION);
  const last = typeof stored === 'string' ? stored : undefined;
  if (last !== current) {
    await context.globalState.update(KEY_INSTALLED_VERSION, current);
  }
  const decision = decideChangelogOnStart(last, current, isShowOnUpdateEnabled());
  if (decision.show) {
    ChangelogPanel.show(context, decision.since);
  }
}
