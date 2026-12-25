// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { PROGRESS_VIEW_ID } from '../progress/progressView';
import type { ProgressStore } from '../progress/store';

export { SHOW_PROGRESS_COMMAND_ID } from '../progress/progressView';
export const REMOVE_FINISHED_PROGRESS_COMMAND_ID = 'aitoolbelt.removeFinishedProgress';
export const COLLAPSE_PROGRESS_COMMAND_ID = 'aitoolbelt.collapseProgress';

export async function showProgress(): Promise<void> {
  await vscode.commands.executeCommand(`${PROGRESS_VIEW_ID}.focus`);
}

/** Removes the closed cards of all environments. The handover files stay. */
export async function removeFinishedProgress(store: ProgressStore): Promise<void> {
  await store.refresh();
  for (const { id, closedAt } of store.all()) {
    if (closedAt !== undefined) {
      await store.remove(id);
    }
  }
}
