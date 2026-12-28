// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The review page: the user sees all of a workflow that somebody else wrote, before it runs. Only a click
// on "Approve" stores an approval, and only of exactly the content that the page shows.

import * as vscode from 'vscode';

import { Approvals } from './approval';
import { ReviewTab, type ReviewTabMessage } from './reviewTab';
import { reviewContentOf } from './reviewView';
import type { ReviewRequest, ReviewTarget, ShowReview } from './workflowParts';

type Answer = Awaited<ReturnType<ShowReview>>;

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
  private readonly tab: ReviewTab<ReviewTarget>;
  /** The page shows the target of the last one, or a newer one. */
  private waiters: Waiter[] = [];
  private isClosed = false;

  constructor(
    context: vscode.ExtensionContext,
    private readonly approvals: Approvals,
    target: ReviewTarget,
    private readonly closed: () => void,
  ) {
    this.tab = new ReviewTab(
      {
        extensionUri: context.extensionUri,
        isSame,
        viewOf: (shown) => ({ content: this.contentOf(shown) }),
        receive: (message) => this.receive(message),
        closed: () => {
          this.close('cancelled');
        },
      },
      target,
    );
  }

  /** The answer comes with the decision of the user, or when the request ends. */
  add(request: ReviewRequest): Promise<Answer> {
    if (this.waiters.length > 0) {
      this.tab.show(request);
      this.tab.reveal();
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
    // A request can end while the approval is stored. The page of a newer request must stay.
    if (this.isClosed) {
      return;
    }
    this.isClosed = true;
    // First: a new request must get a new page.
    this.closed();
    const { waiters } = this;
    this.waiters = [];
    this.tab.close();
    for (const waiter of waiters) {
      waiter.answer(answer);
    }
  }

  private contentOf(target: ReviewTarget) {
    const { uri, key, workflow, hash, server, serverSource, fileServer, state, hosts } = target;
    return reviewContentOf({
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
    });
  }

  private async receive(message: ReviewTabMessage): Promise<void> {
    if (message.type === 'cancel') {
      this.close('cancelled');
    } else if (message.type === 'approve') {
      await this.tab.decide(message.version, (target) => this.approve(target));
    }
  }

  private async approve(target: ReviewTarget): Promise<void> {
    if (await this.tab.isCurrent(async () => this.waiters.at(-1)?.request.reload())) {
      const { key, workflow, hash, hosts, fileServer } = target;
      await this.approvals.approve(key, workflow.id, hash, hosts, workflow, fileServer);
      this.close('approved');
    }
  }
}
