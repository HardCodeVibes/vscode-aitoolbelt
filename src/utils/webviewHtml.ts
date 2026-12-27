// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomBytes } from 'node:crypto';

import * as vscode from 'vscode';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * HTML of a WebView that loads `dist/webview/<name>.js` and `<name>-style.css`, with a strict CSP.
 * `texts` are the English texts of the view; the page gets them translated. With "dataImages" the
 * page can show images of "data:" addresses. "data-nonce" is for editors that write their own styles.
 * "mode" is for a page that has more than one view.
 */
export function webviewHtml(
  extensionUri: vscode.Uri,
  webview: vscode.Webview,
  name: string,
  title: string,
  texts: readonly string[],
  options?: { dataImages?: boolean; mode?: string },
): string {
  const asset = (...parts: string[]): string =>
    escapeHtml(
      webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', ...parts)).toString(),
    );
  const nonce = randomBytes(16).toString('base64');
  const strings = Object.fromEntries(texts.map((text) => [text, vscode.l10n.t(text)]));
  const csp = [
    "default-src 'none'",
    `font-src ${webview.cspSource}`,
    `style-src ${webview.cspSource} 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
    ...(options?.dataImages === true ? ['img-src data:'] : []),
  ].join('; ');
  const mode = options?.mode === undefined ? '' : ` data-mode="${escapeHtml(options.mode)}"`;
  return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('codicons', 'codicon.css')}" id="vscode-codicon-stylesheet" nonce="${nonce}">
  <link rel="stylesheet" href="${asset('webview', name + '-style.css')}" nonce="${nonce}">
  <title>${escapeHtml(title)}</title>
</head>
<body>
  <div id="root" data-nonce="${nonce}"${mode} data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script nonce="${nonce}" src="${asset('webview', name + '.js')}"></script>
</body>
</html>`;
}
