// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The WebView of one table tab: its page, the checked messages, and the answers about rows, cells and
// copies. What the table is and what can be changed comes from the two editors.

import { randomBytes } from 'node:crypto';

import * as vscode from 'vscode';

import { showError } from '../archives/dialogs';
import { CanceledError } from '../archives/engine/client';
import type { Marks } from './csv/marks';
import type { TableSource } from './types';
import { MAX_COPY_CELLS } from './limits';
import {
  isTableMessage,
  type ReadyTableView,
  TABLE_STRINGS,
  type TableFromWebview,
  type TableToWebview,
  type TableViewState,
} from './protocol';
import { type TableTab, TooManyCellsError } from './tableView';
import { numberText } from './texts';

/** A source can be closed while the view is built from it. Then the next one is there. */
const MAX_VIEW_TRIES = 3;

type EditAnswer = NonNullable<ReadyTableView['editAnswer']>;
/** The messages that get a `requestAnswer`. */
export type RequestMessage = Extract<
  TableFromWebview,
  { type: 'search' | 'header' | 'sheet' | 'setWrite' }
>;
/** `request`: this message, and all before it, are done. */
export interface ViewAnswer {
  editAnswer?: EditAnswer;
  request?: RequestMessage | undefined;
}
export type CopyMessage = Extract<TableFromWebview, { type: 'copy' }>;
export type HostMessage = Exclude<TableFromWebview, { type: 'rows' | 'cell' }>;

export interface TableHost {
  readonly tab: TableTab | undefined;
  readonly marks: Marks | undefined;
  /** The current state of `tab` at the start of the call, without the answer to an edit. */
  view(): Promise<TableViewState>;
  handle(message: HostMessage): Promise<void>;
  /** The table cannot give its content any more. The next view must say so. */
  onFailed(error: unknown): void;
  /** The user closed the tab. */
  onClosed(): void;
}

export class TablePanel {
  private isReady = false;
  private isClosed = false;
  /** Of the last view that this page got. */
  private lastSource: TableSource | undefined;
  /** Of this page. Only the newest one is answered. */
  private newestRequest: RequestMessage | undefined;
  private posts: Promise<void> = Promise.resolve();
  private readonly disposables: vscode.Disposable[];

  constructor(
    extensionUri: vscode.Uri,
    private readonly panel: vscode.WebviewPanel,
    private readonly host: TableHost,
  ) {
    const dist = vscode.Uri.joinPath(extensionUri, 'dist');
    panel.webview.options = { enableScripts: true, localResourceRoots: [dist] };
    this.disposables = [
      panel.webview.onDidReceiveMessage((message: unknown) => {
        // Messages from the WebView are not trusted: check the shape first.
        if (isTableMessage(message)) {
          void this.receive(message).catch(showError);
        }
      }),
      panel.onDidDispose(() => {
        this.isClosed = true;
        this.disposables.forEach((item) => {
          item.dispose();
        });
        host.onClosed();
      }),
    ];
    panel.webview.html = this.renderHtml(dist);
  }

  /** Sends the current view. The views go out in the order of the calls. Never rejects. */
  post(answer: ViewAnswer = {}): Promise<void> {
    this.posts = this.posts.then(() => this.sendView(answer));
    return this.posts;
  }

  /** Ends when all views that were asked for until now are out. */
  sent(): Promise<void> {
    return this.posts;
  }

  private async receive(message: TableFromWebview): Promise<void> {
    if (message.type === 'rows' || message.type === 'cell') {
      const { tab } = this.host;
      // The view asks again when it has the new version.
      if (tab === undefined || tab.version !== message.version) {
        return;
      }
      try {
        await this.answer(tab, message);
      } catch (error) {
        if (!(error instanceof CanceledError)) {
          this.host.onFailed(error);
        }
      }
      return;
    }
    if (message.type === 'ready') {
      this.isReady = true;
      this.lastSource = undefined;
      this.newestRequest = undefined;
    }
    if (isRequest(message)) {
      this.newestRequest = message;
    }
    await this.host.handle(message);
  }

  private async answer(
    tab: TableTab,
    message: Extract<TableFromWebview, { type: 'rows' | 'cell' }>,
  ): Promise<void> {
    const { version } = message;
    if (message.type === 'rows') {
      const { from, to } = message;
      this.send({ type: 'rows', version, from, rows: await tab.rows(from, to, this.host.marks) });
    } else {
      const { row, column } = message;
      this.send({ type: 'cell', version, row, column, text: await tab.cellText(row, column) });
    }
  }

  private send(message: TableToWebview): void {
    if (this.isReady && !this.isClosed) {
      void this.panel.webview.postMessage(message);
    }
  }

  private async sendView({ editAnswer, request }: ViewAnswer): Promise<void> {
    if (!this.isReady || this.isClosed) {
      return;
    }
    const current = await this.currentView();
    if (current === undefined) {
      return;
    }
    const { view, source } = current;
    if (view.kind !== 'ready') {
      this.lastSource = undefined;
      this.send({ type: 'view', view });
      return;
    }
    const isSameContent = source !== undefined && source === this.lastSource;
    this.lastSource = source;
    this.send({
      type: 'view',
      view: {
        ...view,
        ...(isSameContent ? { sameContent: true } : {}),
        ...(editAnswer === undefined ? {} : { editAnswer }),
        // The same object, not only the same number: a new page starts to count again.
        ...(request !== undefined && request === this.newestRequest
          ? { requestAnswer: request.id }
          : {}),
      },
    });
  }

  /**
   * With the source of the view: it can be another one after the wait. Undefined: the table is
   * broken, and the host sends a view with the error.
   */
  private async currentView(): Promise<
    { view: TableViewState; source: TableSource | undefined } | undefined
  > {
    for (let tries = 1; ; tries++) {
      const source = this.host.tab?.source;
      try {
        return { view: await this.host.view(), source };
      } catch (error) {
        if (!(error instanceof CanceledError) || tries === MAX_VIEW_TRIES) {
          if (!this.isClosed) {
            this.host.onFailed(error);
          }
          return undefined;
        }
      }
    }
  }

  private renderHtml(dist: vscode.Uri): string {
    const { webview } = this.panel;
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    const nonce = randomBytes(16).toString('base64');
    const strings = Object.fromEntries(TABLE_STRINGS.map((text) => [text, vscode.l10n.t(text)]));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('codicons', 'codicon.css')}" id="vscode-codicon-stylesheet" nonce="${nonce}">
  <link rel="stylesheet" href="${asset('webview', 'table-style.css')}" nonce="${nonce}">
  <title>${escapeHtml(vscode.l10n.t('Table Editor'))}</title>
</head>
<body>
  <div id="root" data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script nonce="${nonce}" src="${asset('webview', 'table.js')}"></script>
</body>
</html>`;
  }
}

function isRequest(message: TableFromWebview): message is RequestMessage {
  return ['search', 'header', 'sheet', 'setWrite'].includes(message.type);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Writes a block to the clipboard. */
export async function copyCells(tab: TableTab | undefined, message: CopyMessage): Promise<void> {
  if (tab === undefined || tab.version !== message.version) {
    void vscode.window.showWarningMessage(vscode.l10n.t('The table changed. Copy again.'));
    return;
  }
  const { from, to, column, columns } = message;
  let text: string;
  try {
    text = await tab.copyText(from, to, column, columns);
  } catch (error) {
    if (!(error instanceof TooManyCellsError)) {
      throw error;
    }
    void vscode.window.showWarningMessage(
      vscode.l10n.t('You can copy at most {0} cells at once.', numberText(MAX_COPY_CELLS)),
    );
    return;
  }
  await vscode.env.clipboard.writeText(text);
}
