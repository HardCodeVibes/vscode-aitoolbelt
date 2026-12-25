// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomBytes } from 'node:crypto';

import * as vscode from 'vscode';

import { parseChangelog, selectSections } from './changelog';
import {
  CHANGELOG_STRINGS,
  isChangelogMessage,
  isWebLink,
  type ChangelogFromWebview,
  type ChangelogToWebview,
} from './protocol';

const VIEW_TYPE = 'aitoolbelt.changelog';
export const SETTING_SECTION = 'aitoolbelt';
export const SETTING_SHOW_ON_UPDATE = 'showChangelogOnUpdate';

export function isShowOnUpdateEnabled(): boolean {
  return vscode.workspace
    .getConfiguration(SETTING_SECTION)
    .get<boolean>(SETTING_SHOW_ON_UPDATE, true);
}

/** The "AI ToolBelt: Changelog" editor tab. One tab per window. */
export class ChangelogPanel {
  private static current: ChangelogPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private disposed = false;

  /** Shows the new versions after an update (`since` given), or all versions. */
  static show(context: vscode.ExtensionContext, since?: string): void {
    if (ChangelogPanel.current) {
      ChangelogPanel.current.since = since;
      ChangelogPanel.current.panel.reveal();
      void ChangelogPanel.current.postData();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      vscode.l10n.t('AI ToolBelt: Changelog'),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      },
    );
    ChangelogPanel.current = new ChangelogPanel(context, panel, since);
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private since: string | undefined,
  ) {
    panel.iconPath = new vscode.ThemeIcon('versions');
    panel.webview.html = this.renderHtml();
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => {
        if (isChangelogMessage(message)) {
          void this.handleMessage(message).catch((error: unknown) => {
            void vscode.window.showErrorMessage(
              vscode.l10n.t(
                'AI ToolBelt: {0}',
                error instanceof Error ? error.message : String(error),
              ),
            );
          });
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${SETTING_SECTION}.${SETTING_SHOW_ON_UPDATE}`)) {
          void this.postData();
        }
      }),
      panel.onDidDispose(() => {
        this.dispose();
      }),
    );
  }

  private dispose(): void {
    this.disposed = true;
    ChangelogPanel.current = undefined;
    this.disposables.forEach((d) => {
      d.dispose();
    });
  }

  private async handleMessage(message: ChangelogFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.postData();
        return;
      case 'showAll':
        this.since = undefined;
        await this.postData();
        return;
      case 'setShowOnUpdate':
        await vscode.workspace
          .getConfiguration(SETTING_SECTION)
          .update(SETTING_SHOW_ON_UPDATE, message.value, vscode.ConfigurationTarget.Global);
        return;
      case 'openLink':
        if (isWebLink(message.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(message.url));
        }
        return;
    }
  }

  private async postData(): Promise<void> {
    const current = String((this.context.extension.packageJSON as { version?: unknown }).version);
    const text = new TextDecoder().decode(
      await vscode.workspace.fs.readFile(
        vscode.Uri.joinPath(this.context.extensionUri, 'CHANGELOG.md'),
      ),
    );
    const message: ChangelogToWebview = {
      type: 'changelog',
      mode: this.since === undefined ? 'all' : 'update',
      sections: selectSections(parseChangelog(text), this.since, current),
      current,
      showOnUpdate: isShowOnUpdateEnabled(),
      ...(this.since === undefined ? {} : { since: this.since }),
    };
    if (this.disposed) {
      return;
    }
    try {
      await this.panel.webview.postMessage(message);
    } catch {
      // The tab was closed while we sent the message.
    }
  }

  private renderHtml(): string {
    const webview = this.panel.webview;
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    const nonce = randomBytes(16).toString('base64');
    const strings = Object.fromEntries(
      CHANGELOG_STRINGS.map((text) => [text, vscode.l10n.t(text)]),
    );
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
  <link rel="stylesheet" href="${asset('webview', 'changelog-style.css')}" nonce="${nonce}">
  <title>${escapeHtml(vscode.l10n.t('AI ToolBelt: Changelog'))}</title>
</head>
<body>
  <div id="root" data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script nonce="${nonce}" src="${asset('webview', 'changelog.js')}"></script>
</body>
</html>`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
