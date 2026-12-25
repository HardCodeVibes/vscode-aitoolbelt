// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { ChangelogPanel } from '../changelog/changelogPanel';

export const SHOW_CHANGELOG_COMMAND_ID = 'aitoolbelt.showChangelog';

/** Command "AI Tools: Show changelog": shows all versions. Works in every window. */
export function showChangelogCommand(context: vscode.ExtensionContext): Promise<void> {
  ChangelogPanel.show(context);
  return Promise.resolve();
}
