// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import path from 'node:path';

import * as vscode from 'vscode';

import { looksLikeOpenApi } from './detect';

/** Context key: the active text editor shows an OpenAPI file. */
const OPEN_API_CONTEXT_KEY = 'aitoolbelt.isOpenApi';

const MAX_CHECKED_LENGTH = 5 * 1024 * 1024;
const CHECK_DELAY_MS = 300;

/** The files that the API client can open. */
export function hasApiExtension(uri: vscode.Uri): boolean {
  return /^\.(?:json|ya?ml)$/i.test(path.posix.extname(uri.path));
}

function isOpenApi(document: vscode.TextDocument | undefined): boolean {
  if (!document || !hasApiExtension(document.uri)) {
    return false;
  }
  const text = document.getText();
  return text.length <= MAX_CHECKED_LENGTH && looksLikeOpenApi(text);
}

export function registerOpenApiContext(context: vscode.ExtensionContext): void {
  let timer: NodeJS.Timeout | undefined;
  let last: boolean | undefined;
  const update = (): void => {
    clearTimeout(timer);
    const value = isOpenApi(vscode.window.activeTextEditor?.document);
    if (value !== last) {
      last = value;
      void vscode.commands.executeCommand('setContext', OPEN_API_CONTEXT_KEY, value);
    }
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(update),
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (document === vscode.window.activeTextEditor?.document) {
        clearTimeout(timer);
        timer = setTimeout(update, CHECK_DELAY_MS);
      }
    }),
    {
      dispose: () => {
        clearTimeout(timer);
      },
    },
  );
  update();
}
