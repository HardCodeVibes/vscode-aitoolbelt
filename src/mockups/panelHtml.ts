// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the HTML of the panel around a design mockup. No vscode import, so the CSP is tested.
//
// Exception to "strict CSP with a nonce" (CLAUDE.md section 9): the sandboxed srcdoc frame of the
// mockup inherits this CSP, and mockups need inline scripts. A nonce would turn off
// 'unsafe-inline'. So the panel never puts text of the agent into its own HTML without escaping.

export interface MockupPanelHtmlOptions {
  /** `webview.cspSource`. */
  cspSource: string;
  lang: string;
  title: string;
  scriptUri: string;
  styleUri: string;
  codiconCssUri: string;
  /** Translated MOCKUP_STRINGS. */
  strings: Record<string, string>;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildMockupPanelHtml(options: MockupPanelHtmlOptions): string {
  const { cspSource } = options;
  const csp = [
    "default-src 'none'",
    `script-src ${cspSource} 'unsafe-inline'`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `img-src ${cspSource} data: blob:`,
    `font-src ${cspSource} data: blob:`,
    'media-src data: blob:',
    'connect-src data: blob:',
    // srcdoc still works. The mockup cannot open a web address in its frame.
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="${escapeHtml(options.lang)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${escapeHtml(options.codiconCssUri)}" id="vscode-codicon-stylesheet">
  <link rel="stylesheet" href="${escapeHtml(options.styleUri)}">
  <title>${escapeHtml(options.title)}</title>
</head>
<body>
  <div id="root" data-strings="${escapeHtml(JSON.stringify(options.strings))}"></div>
  <script src="${escapeHtml(options.scriptUri)}"></script>
</body>
</html>`;
}
