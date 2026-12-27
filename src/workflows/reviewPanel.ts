// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The review page: the user sees all of a workflow that somebody else wrote, before it runs. Only a click
// on "Approve" stores an approval, and only of exactly the content that the page shows.

import * as vscode from 'vscode';

import { showError } from '../api/dialogs';
import { messageText } from '../archives/visibleText';
import { webviewHtml } from '../utils/webviewHtml';
import { Approvals } from './approval';
import { withMarks } from './hiddenMarks';
import {
  APPROVE_PAUSE_MS,
  isWorkflowReviewMessage,
  WORKFLOW_REVIEW_STRINGS,
  type WorkflowReviewFromWebview,
  type WorkflowReviewToWebview,
} from './reviewProtocol';
import { reviewContentOf, writtenHosts } from './reviewView';
import type { ReviewRequest, ReviewTarget, ShowReview } from './workflowParts';

const VIEW_TYPE = 'aitoolbelt.workflowReview';
const MAX_TITLE = 60;

type Answer = Awaited<ReturnType<ShowReview>>;
type Notice = NonNullable<WorkflowReviewToWebview['notice']>;

interface Waiter {
  request: ReviewRequest;
  answer: (answer: Answer) => void;
}

/** Everything that the page shows and the approval covers. */
function isSame(a: ReviewTarget, b: ReviewTarget): boolean {
  return (
    a.hash === b.hash &&
    a.server === b.server &&
    a.hosts.length === b.hosts.length &&
    a.hosts.every((host) => b.hosts.includes(host))
  );
}

/** Call it once per window: a workflow has only one page, also for several requests. */
export function createShowReview(context: vscode.ExtensionContext): ShowReview {
  const pages = new Map<string, ReviewPage>();
  const approvals = new Approvals(context.workspaceState);
  return (request) => {
    if (request.signal.aborted) {
      return Promise.resolve('cancelled');
    }
    const id = JSON.stringify([request.key, request.workflow.id]);
    let page = pages.get(id);
    if (!page) {
      page = new ReviewPage(context, approvals, request, () => {
        pages.delete(id);
      });
      pages.set(id, page);
    }
    return page.add(request);
  };
}

class ReviewPage {
  private readonly panel: vscode.WebviewPanel;
  /** The page shows the target of the last one, or a newer one. */
  private waiters: Waiter[] = [];
  private version = 1;
  /** When the open page got other content. Not with "Date": the user or the system can set it back. */
  private changedAt = -Infinity;
  private notice: Notice | undefined;
  private isReady = false;
  private isBusy = false;
  private isClosed = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly approvals: Approvals,
    private target: ReviewTarget,
    private readonly closed: () => void,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      this.title(),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      },
    );
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      // Messages from the WebView are not trusted: check the shape first.
      if (isWorkflowReviewMessage(message)) {
        void this.receive(message).catch(showError);
      }
    });
    this.panel.onDidDispose(() => {
      this.close('cancelled');
    });
    this.panel.webview.html = webviewHtml(
      context.extensionUri,
      this.panel.webview,
      'workflow-review',
      vscode.l10n.t('Workflow Review'),
      WORKFLOW_REVIEW_STRINGS,
    );
  }

  /** The answer comes with the decision of the user, or when the request ends. */
  add(request: ReviewRequest): Promise<Answer> {
    if (this.waiters.length > 0) {
      this.show(request);
      this.panel.reveal();
    }
    return new Promise((resolve) => {
      const leave = (): void => {
        this.leave(waiter);
      };
      const waiter: Waiter = {
        request,
        answer: (answer) => {
          request.signal.removeEventListener('abort', leave);
          resolve(answer);
        },
      };
      this.waiters.push(waiter);
      request.signal.addEventListener('abort', leave, { once: true });
    });
  }

  /** One request ended. The page stays for the others. */
  private leave(waiter: Waiter): void {
    if (this.waiters.length === 1) {
      this.close('cancelled');
      return;
    }
    this.waiters = this.waiters.filter((item) => item !== waiter);
    waiter.answer('cancelled');
  }

  private close(answer: Answer): void {
    if (this.isClosed) {
      return;
    }
    this.isClosed = true;
    // First: a new request must get a new page.
    this.closed();
    const { waiters } = this;
    this.waiters = [];
    this.panel.dispose();
    for (const waiter of waiters) {
      waiter.answer(answer);
    }
  }

  private title(): string {
    const text = withMarks(this.target.workflow.title);
    return vscode.l10n.t(
      'Review: {0}',
      text.length > MAX_TITLE ? text.slice(0, MAX_TITLE) + '…' : text,
    );
  }

  /** Another content gets another version, so a click for the old one approves nothing. */
  private show(target: ReviewTarget, notice?: Notice): void {
    if (!isSame(this.target, target)) {
      this.version++;
      this.changedAt = performance.now();
    }
    this.target = target;
    this.notice = notice;
    this.panel.title = this.title();
    this.post();
  }

  private post(): void {
    if (!this.isReady || this.isClosed) {
      return;
    }
    const { uri, key, workflow, hash, server, serverSource, fileServer, state, hosts } =
      this.target;
    const message: WorkflowReviewToWebview = {
      type: 'show',
      version: this.version,
      isTrusted: vscode.workspace.isTrusted,
      ...(this.notice === undefined ? {} : { notice: this.notice }),
      content: reviewContentOf({
        workflow,
        server,
        serverSource,
        fileServer,
        state,
        hosts,
        // Before the first approval, all of them are new: a mark would say nothing.
        newHosts: state === 'new' ? [] : this.approvals.newHosts(key, workflow.id, hosts),
        saved: this.approvals.approved(key, workflow.id),
        savedServer: this.approvals.approvedServer(key, workflow.id),
        isServerNew: this.approvals.isServerNew(key, workflow.id, hash),
        file: vscode.workspace.asRelativePath(uri),
      }),
    };
    // No answer: the page was closed or hidden in the meantime. A new page asks again.
    void Promise.resolve(this.panel.webview.postMessage(message)).catch(() => undefined);
  }

  private async receive(message: WorkflowReviewFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.isReady = true;
        // VS Code made the page new, for example after another tab: it shows the content only now.
        if (this.version > 1) {
          this.changedAt = performance.now();
        }
        this.post();
        return;
      case 'cancel':
        this.close('cancelled');
        return;
      case 'showHost':
        await this.showHost();
        return;
      case 'approve':
        await this.approve(message.version);
        return;
    }
  }

  /** The real host can be a value of an .env file, so it is only in this message of VS Code. */
  private async showHost(): Promise<void> {
    const { workflow, server, hosts } = this.target;
    const written = writtenHosts(workflow, server);
    const [host] = hosts.filter((item) => !written.includes(item));
    await vscode.window.showInformationMessage(messageText(withMarks(server ?? '')), {
      modal: true,
      detail:
        host === undefined
          ? vscode.l10n.t(
              'The placeholder has no value yet, or its host is one of the other hosts of the list.',
            )
          : vscode.l10n.t('The real host now: {0}', host),
    });
  }

  private async approve(version: number): Promise<void> {
    if (this.isBusy) {
      return;
    }
    // Too early is like too old: the user cannot have read what came just now.
    if (version !== this.version || performance.now() - this.changedAt < APPROVE_PAUSE_MS) {
      this.post();
      return;
    }
    if (!vscode.workspace.isTrusted) {
      this.show(this.target, 'untrusted');
      return;
    }
    this.isBusy = true;
    try {
      const { target } = this;
      const now = await this.waiters.at(-1)?.request.reload();
      // In the meantime, the page was closed, or another request brought new content.
      if (this.isClosed || version !== this.version) {
        this.post();
        return;
      }
      if (!now) {
        this.show(target, 'unreadable');
      } else if (!isSame(target, now)) {
        this.show(now, 'changed');
      } else {
        const { key, workflow, hash, hosts, fileServer } = target;
        await this.approvals.approve(key, workflow.id, hash, hosts, workflow, fileServer);
        this.close('approved');
      }
    } catch (error) {
      // The page can be used again.
      this.post();
      throw error;
    } finally {
      this.isBusy = false;
    }
  }
}
