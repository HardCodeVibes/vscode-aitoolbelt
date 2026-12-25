// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// One WebView panel (tab) per design mockup. Thin: the rules are in the pure modules.

import * as vscode from 'vscode';

import { buildMockupPanelHtml } from './panelHtml';
import {
  MOCKUP_STRINGS,
  isMockupMessage,
  type MockupFromWebview,
  type MockupToWebview,
} from './protocol';

const VIEW_TYPE = 'aitoolbelt.designMockup';

export class MockupPanel {
  private readonly panel: vscode.WebviewPanel;

  constructor(
    context: vscode.ExtensionContext,
    title: string,
    onMessage: (message: MockupFromWebview) => void,
    onClose: () => void,
  ) {
    const dist = vscode.Uri.joinPath(context.extensionUri, 'dist');
    this.panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      title,
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
      {
        enableScripts: true,
        // The mockup keeps its state (after clicks) when the user looks at another tab.
        retainContextWhenHidden: true,
        localResourceRoots: [dist],
      },
    );
    const { webview } = this.panel;
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    webview.onDidReceiveMessage((message: unknown) => {
      // Messages from the WebView are not trusted: check the shape first.
      if (isMockupMessage(message)) {
        onMessage(message);
      }
    });
    this.panel.onDidDispose(onClose);
    webview.html = buildMockupPanelHtml({
      cspSource: webview.cspSource,
      lang: vscode.env.language,
      title,
      scriptUri: asset('webview', 'mockups.js'),
      styleUri: asset('webview', 'mockups-style.css'),
      codiconCssUri: asset('codicons', 'codicon.css'),
      strings: Object.fromEntries(MOCKUP_STRINGS.map((text) => [text, vscode.l10n.t(text)])),
    });
  }

  setTitle(title: string): void {
    this.panel.title = title;
  }

  /** Shows the tab in front, without moving the keyboard focus. */
  reveal(): void {
    this.panel.reveal(undefined, true);
  }

  post(message: MockupToWebview): void {
    void this.panel.webview.postMessage(message);
  }
}
