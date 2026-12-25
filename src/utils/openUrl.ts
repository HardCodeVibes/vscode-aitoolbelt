// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { isHttpUrl } from '../bridge/checks';

/** Opens a web address of an agent in the browser, after a click. Other addresses do nothing. */
export async function openWebUrl(url: string | undefined): Promise<void> {
  if (url !== undefined && isHttpUrl(url)) {
    // vscode.Uri decodes the address, so "%2F" would become "/". VS Code also takes a string and
    // opens it as it is (extHostWindow.openUri), but the types do not say so.
    await vscode.env.openExternal(url as unknown as vscode.Uri);
  }
}
