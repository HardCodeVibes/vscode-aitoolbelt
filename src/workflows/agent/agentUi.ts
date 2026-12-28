// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// What the user sees of the workflow tools of agents: notifications, pages, and the list of all that waits.
//
// No endless loops (CLAUDE.md): a text goes into the terminal of an agent only with "tellAgent", once per
// click of the user: right after it, or after the end of the run that the click started.

import * as vscode from 'vscode';

import { findEnvironmentFolders } from '../../environment/detection';
import { pickAgentTarget, sendToTarget } from '../../prompts/targets';
import type { WorkflowParts } from '../workflowParts';
import { RunRequestPages } from './runRequestPages';
import { SuggestionPages } from './suggestionPage';

/** One thing of an agent that waits for the user, in the list of the command. */
export interface AgentReviewItem extends vscode.QuickPickItem {
  open: () => Promise<void>;
}

export interface AgentReviews {
  /** "folders": the coding environments of this window. */
  items(folders: readonly vscode.WorkspaceFolder[]): AgentReviewItem[];
}

export type TellAgent = (environment: vscode.Uri, text: string) => Promise<void>;

let reviews: readonly AgentReviews[] = [];

/** Call it once per window. */
export function registerAgentUi(parts: WorkflowParts): void {
  const runRequests = new RunRequestPages(parts, tellAgent);
  const suggestions = new SuggestionPages(parts, tellAgent);
  // An agent has at most one run request, and it ends soon: it comes first.
  reviews = [runRequests, suggestions];
  parts.context.subscriptions.push(runRequests, suggestions);
}

/**
 * AI Tools: Show workflows from agents. A missed notification is not a dead end: the user finds everything
 * here, also after a reload of the window.
 */
export async function showAgentReviews(): Promise<void> {
  const folders = await findEnvironmentFolders();
  if (folders.length === 0) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('No coding environment found. Open the folder of a coding environment first.'),
    );
    return;
  }
  const items = reviews.flatMap((source) => source.items(folders));
  if (items.length === 0) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t('Nothing from an agent waits for you.'),
    );
    return;
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Workflows from AI Agents'),
    placeHolder: vscode.l10n.t('Select what you want to review'),
    matchOnDetail: true,
  });
  await picked?.open();
}

/**
 * Only for a click of the user. The agent terminal, else a pick, else a notification with "Copy Result".
 */
export async function tellAgent(environment: vscode.Uri, text: string): Promise<void> {
  const folder = (vscode.workspace.workspaceFolders ?? []).find(
    ({ uri }) => uri.toString() === environment.toString(),
  );
  const target =
    folder &&
    (await pickAgentTarget([folder], {
      title: vscode.l10n.t('Send Result To'),
      placeHolder: vscode.l10n.t('Pick the AI agent that gets the result'),
    }));
  // The terminal can end while the user picks.
  if (target && target.terminal.exitStatus === undefined) {
    await sendToTarget(target, text, true);
    return;
  }
  const copy = vscode.l10n.t('Copy Result');
  const answer = await vscode.window.showInformationMessage(
    vscode.l10n.t(
      'No AI agent terminal got the result. Copy it, and paste it into the terminal of the agent.',
    ),
    copy,
  );
  if (answer === copy) {
    await vscode.env.clipboard.writeText(text);
  }
}
