// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The tabs of the review page: everything that the extension sends to them, and the clicks of the user.

import {
  APPROVE_PAUSE_MS,
  type WorkflowReviewFromWebview,
  type WorkflowReviewToWebview,
} from '../../src/workflows/reviewProtocol';
import { FakeEmitter } from './progressVscode';

export interface Page {
  html: string;
  title: string;
  posted: WorkflowReviewToWebview[];
  isClosed: boolean;
  revealed: number;
  send: (message: WorkflowReviewFromWebview) => void;
  /** The user closes the tab. */
  close: () => void;
}

/** For "createWebviewPanel". The new page goes to "pages". */
export function createPage(pages: Page[], title: unknown): unknown {
  const messages = new FakeEmitter();
  const disposed = new FakeEmitter();
  const page: Page = {
    html: '',
    title: String(title),
    posted: [],
    isClosed: false,
    revealed: 0,
    send: (message) => {
      messages.fire(message);
    },
    close: () => {
      if (!page.isClosed) {
        page.isClosed = true;
        disposed.fire();
      }
    },
  };
  pages.push(page);
  return {
    get title() {
      return page.title;
    },
    set title(text: string) {
      page.title = text;
    },
    reveal: () => page.revealed++,
    dispose: page.close,
    onDidDispose: disposed.event,
    webview: {
      set html(text: string) {
        page.html = text;
        setTimeout(() => {
          messages.fire({ type: 'ready' });
        });
      },
      cspSource: 'test:',
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: messages.event,
      postMessage: (message: WorkflowReviewToWebview) => {
        page.posted.push(structuredClone(message));
        return Promise.resolve(true);
      },
    },
  };
}

export const shown = (page: Page): WorkflowReviewToWebview =>
  page.posted.at(-1) as WorkflowReviewToWebview;

/** After this time, a click counts for content that came later than the page. */
export const pause = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, APPROVE_PAUSE_MS + 20));
