// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the HTML of an app WebView. No vscode import, so the CSP and the escaping are tested.
// The app code is never put into the HTML: it is loaded from files with the nonce.

import type { BundleError } from './bundler/core';

export interface AppPanelInfo {
  name: string;
  displayName: string;
  version?: string;
}

export interface AppHtmlOptions {
  /** `webview.cspSource`. */
  cspSource: string;
  nonce: string;
  lang: string;
  /** Title of the document. */
  title: string;
  runtimeUri: string;
  baseCssUri: string;
  codiconCssUri: string;
  app: AppPanelInfo;
  /** WebView URIs of the built view.tsx (JS, CSS). Without it, `errorText` is shown. */
  bundle?: { jsUri: string; cssUri?: string };
  errorText?: string;
  /** Translated texts of the runtime (APP_RUNTIME_STRINGS), read by t() from #root. */
  strings?: Record<string, string>;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** JSON in a script tag: every "<" becomes the JSON escape of "<", so the text cannot close the tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** One line per error: "file:line:column: text". */
export function formatBundleErrors(errors: readonly BundleError[]): string {
  return errors
    .map((error) => {
      if (error.file === undefined) {
        return error.text;
      }
      const place = [error.file, error.line, error.column]
        .filter((part) => part !== undefined)
        .join(':');
      return `${place}: ${error.text}`;
    })
    .join('\n');
}

export function buildAppHtml(options: AppHtmlOptions): string {
  const { cspSource, nonce, bundle } = options;
  const csp = [
    "default-src 'none'",
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
    `style-src ${cspSource} 'nonce-${nonce}'`,
    ...(bundle ? [`script-src 'nonce-${nonce}'`] : []),
  ].join('; ');

  const body = bundle
    ? `<div id="root"${
        options.strings === undefined
          ? ''
          : ` data-strings="${escapeHtml(JSON.stringify(options.strings))}"`
      }></div>
  <script id="aitoolbelt-app" type="application/json">${scriptJson(options.app)}</script>
  <script nonce="${nonce}" src="${escapeHtml(options.runtimeUri)}"></script>
  <script nonce="${nonce}" src="${escapeHtml(bundle.jsUri)}"></script>`
    : `<div class="aitoolbelt-error" role="alert"><pre>${escapeHtml(options.errorText ?? '')}</pre></div>`;

  const appStyle =
    bundle?.cssUri === undefined
      ? ''
      : `\n  <link rel="stylesheet" href="${escapeHtml(bundle.cssUri)}" nonce="${nonce}">`;

  return `<!DOCTYPE html>
<html lang="${escapeHtml(options.lang)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${escapeHtml(options.codiconCssUri)}" id="vscode-codicon-stylesheet" nonce="${nonce}">
  <link rel="stylesheet" href="${escapeHtml(options.baseCssUri)}" nonce="${nonce}">${appStyle}
  <title>${escapeHtml(options.title)}</title>
</head>
<body>
  ${body}
</body>
</html>`;
}
