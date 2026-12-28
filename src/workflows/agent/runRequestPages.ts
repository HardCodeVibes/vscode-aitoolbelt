// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The run requests of this window: their notifications, the list of the command, and their pages. Nothing
// here runs a workflow, and no page opens without a click.

import * as vscode from 'vscode';

import { showError } from '../../api/dialogs';
import { itemText, messageText } from '../../archives/visibleText';
import { ensureTrusted } from '../../utils/trust';
import { OpenApiFinder } from '../openApiSource';
import type { WorkflowParts } from '../workflowParts';
import type { AgentReviewItem, AgentReviews, TellAgent } from './agentUi';
import { RunRequestPage, warnNotOpen } from './runRequestPage';
import { interruptRuns, RUN_REQUEST_WAIT_MS } from './runRequestStore';
import { shownPath } from './workflowFiles';
import { getRunRequests, onRunRequested, updateRunRequests } from './workflowTools';

interface OpenPage {
  page: RunRequestPage;
  timer: NodeJS.Timeout;
}

export class RunRequestPages implements AgentReviews, vscode.Disposable {
  private readonly pages = new Map<string, OpenPage>();
  private readonly finder: OpenApiFinder;
  private readonly listener: vscode.Disposable;

  constructor(
    private readonly parts: WorkflowParts,
    private readonly tellAgent: TellAgent,
  ) {
    const { context } = parts;
    this.finder = new OpenApiFinder(context.workspaceState);
    if (Object.values(getRunRequests(context)).some(({ state }) => state === 'running')) {
      void updateRunRequests(context, interruptRuns).catch(showError);
    }
    this.listener = onRunRequested(({ id, agent, workflowId }) => {
      void this.notify(id, agent, workflowId).catch(showError);
    });
  }

  dispose(): void {
    this.listener.dispose();
    for (const { page } of [...this.pages.values()]) {
      page.dispose();
    }
  }

  /** The ones that wait for the user, for the list of the command. */
  items(folders: readonly vscode.WorkspaceFolder[]): AgentReviewItem[] {
    return Object.values(getRunRequests(this.parts.context)).flatMap((request) => {
      const folder = folders.find(({ uri }) => uri.toString() === request.environment);
      if (!folder || request.state !== 'waiting') {
        return [];
      }
      return [
        {
          label: '$(play) ' + itemText(request.workflowId),
          description: itemText(vscode.l10n.t('{0} asks for one run', request.agent)),
          detail: [
            itemText(folder.name),
            itemText(shownPath(request)),
            vscode.l10n.t('Waiting for your decision'),
          ].join(' - '),
          open: () => this.open(request.id),
        },
      ];
    });
  }

  private async notify(id: string, agent: string, workflowId: string): Promise<void> {
    const review = vscode.l10n.t('Review');
    const answer = await vscode.window.showInformationMessage(
      messageText(vscode.l10n.t('{0} wants to run the workflow "{1}".', agent, workflowId)),
      review,
    );
    if (answer === review) {
      await this.open(id);
    }
  }

  private async open(id: string): Promise<void> {
    if (!(await ensureTrusted(vscode.l10n.t('Trust this folder to run workflows.'), false))) {
      return;
    }
    const shown = this.pages.get(id);
    if (shown) {
      await shown.page.open();
      return;
    }
    const request = getRunRequests(this.parts.context)[id];
    if (request?.state !== 'waiting') {
      warnNotOpen(request?.state);
      return;
    }
    const page = new RunRequestPage(
      {
        ...{ parts: this.parts, finder: this.finder, tellAgent: this.tellAgent },
        closed: () => {
          clearTimeout(this.pages.get(id)?.timer);
          this.pages.delete(id);
        },
      },
      request,
    );
    const timer = setTimeout(
      () => {
        page.expire();
      },
      request.at + RUN_REQUEST_WAIT_MS - Date.now(),
    );
    this.pages.set(id, { page, timer });
    await page.open();
  }
}
