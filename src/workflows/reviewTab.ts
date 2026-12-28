// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// One tab that shows a workflow before the user decides about it. It knows which content the user saw: a
// click counts only for this content, and only when the user had time to read it.

import * as vscode from 'vscode';

import { showError } from '../api/dialogs';
import { messageText } from '../archives/visibleText';
import { webviewHtml } from '../utils/webviewHtml';
import { withMarks } from './hiddenMarks';
import {
  APPROVE_PAUSE_MS,
  isWorkflowReviewMessage,
  WORKFLOW_REVIEW_STRINGS,
  type WorkflowReviewFromWebview,
  type WorkflowReviewToWebview,
} from './reviewProtocol';
import { writtenHosts } from './reviewView';
import type { ReviewTarget } from './workflowParts';

const VIEW_TYPE = 'aitoolbelt.workflowReview';
const MAX_TITLE = 60;

type Notice = NonNullable<WorkflowReviewToWebview['notice']>;
/** The messages that the tab does not answer itself. */
export type ReviewTabMessage = Exclude<WorkflowReviewFromWebview, { type: 'ready' | 'showHost' }>;

export interface ReviewTabOptions<T extends ReviewTarget> {
  extensionUri: vscode.Uri;
  /** Everything that the page shows and a decision covers. */
  isSame: (a: T, b: T) => boolean;
  /** What the page gets. Never a real host of a placeholder. */
  viewOf: (target: T) => Omit<WorkflowReviewToWebview, 'type' | 'version' | 'isTrusted' | 'notice'>;
  /** The title of the tab, with the title of the workflow. Default: "Review: ..." */
  title?: (workflow: string) => string;
  receive: (message: ReviewTabMessage) => Promise<void> | void;
  /** The user closed the tab. It is not called for "close". */
  closed: () => void;
}

export class ReviewTab<T extends ReviewTarget> {
  private readonly panel: vscode.WebviewPanel;
  private version = 1;
  /** When the open page got other content. Not with "Date": the user or the system can set it back. */
  private changedAt = -Infinity;
  private notice: Notice | undefined;
  private isReady = false;
  private isBusy = false;
  private isClosed = false;

  constructor(
    private readonly options: ReviewTabOptions<T>,
    private target: T,
  ) {
    const { extensionUri } = options;
    this.panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      this.title(),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')],
      },
    );
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      // Messages from the WebView are not trusted: check the shape first.
      if (isWorkflowReviewMessage(message)) {
        void this.receive(message).catch(showError);
      }
    });
    this.panel.onDidDispose(() => {
      if (!this.isClosed) {
        this.isClosed = true;
        options.closed();
      }
    });
    this.panel.webview.html = webviewHtml(
      extensionUri,
      this.panel.webview,
      'workflow-review',
      vscode.l10n.t('Workflow Review'),
      WORKFLOW_REVIEW_STRINGS,
    );
  }

  /** What the page shows. */
  get current(): T {
    return this.target;
  }

  reveal(): void {
    this.panel.reveal();
  }

  close(): void {
    if (!this.isClosed) {
      this.isClosed = true;
      this.panel.dispose();
    }
  }

  /** Another content gets another version, so a click for the old one decides nothing. */
  show(target: T, notice?: Notice): void {
    if (!this.options.isSame(this.target, target)) {
      this.version++;
      this.changedAt = performance.now();
    }
    this.target = target;
    this.notice = notice;
    this.panel.title = this.title();
    this.post();
  }

  /**
   * One click of the user on a button for the content with this version. "work" gets this content. Other
   * clicks do nothing while it runs.
   */
  async decide(version: number, work: (target: T) => Promise<void>): Promise<void> {
    if (this.isBusy || this.isClosed) {
      return;
    }
    // Too early is like too old: the user cannot have read what came just now.
    if (version !== this.version || performance.now() - this.changedAt < APPROVE_PAUSE_MS) {
      this.post();
      return;
    }
    this.isBusy = true;
    try {
      await work(this.target);
    } catch (error) {
      // The page can be used again.
      this.post();
      throw error;
    } finally {
      this.isBusy = false;
    }
  }

  /**
   * For a decision that writes or runs something: is the shown content still the real one? If not, the
   * page shows why. If yes, an older note is gone. "reload" gives undefined when the workflow cannot be read now.
   */
  async isCurrent(reload: () => Promise<T | undefined>): Promise<boolean> {
    const { target, version } = this;
    if (!vscode.workspace.isTrusted) {
      this.show(target, 'untrusted');
      return false;
    }
    const now = await reload();
    // In the meantime, the page was closed, or somebody else brought new content.
    if (this.isClosed || version !== this.version) {
      this.post();
      return false;
    }
    if (!now) {
      this.show(target, 'unreadable');
      return false;
    }
    if (!this.options.isSame(target, now)) {
      this.show(now, 'changed');
      return false;
    }
    // The click is accepted: a note that nothing happened is not true any more.
    this.notice = undefined;
    return true;
  }

  /** Sends the content again. After a click, the page waits for it. */
  post(): void {
    if (!this.isReady || this.isClosed) {
      return;
    }
    const message: WorkflowReviewToWebview = {
      type: 'show',
      version: this.version,
      isTrusted: vscode.workspace.isTrusted,
      ...(this.notice === undefined ? {} : { notice: this.notice }),
      ...this.options.viewOf(this.target),
    };
    // No answer: the page was closed or hidden in the meantime. A new page asks again.
    void Promise.resolve(this.panel.webview.postMessage(message)).catch(() => undefined);
  }

  private title(): string {
    const text = withMarks(this.target.workflow.title);
    const { title = (workflow: string) => vscode.l10n.t('Review: {0}', workflow) } = this.options;
    return title(text.length > MAX_TITLE ? text.slice(0, MAX_TITLE) + '…' : text);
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
      case 'showHost':
        await this.showHost();
        return;
      default:
        await this.options.receive(message);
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
}
