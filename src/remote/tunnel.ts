// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The internet address of the port, with the port forwarding of VS Code. */

import * as vscode from 'vscode';

/** Nobody answers the question for the GitHub login: then the page must not wait for ever. */
const WAIT_MS = 3 * 60_000;
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$/;

async function askVsCode(port: number): Promise<string | undefined> {
  const { scheme, authority, path } = await vscode.env.asExternalUri(
    vscode.Uri.parse(`http://127.0.0.1:${port}`),
  );
  const { protocol, hostname, pathname, origin } = new URL(`${scheme}://${authority}${path}`);
  // The code must not go through the internet without HTTPS, and our page works only without a path.
  const isUsable = protocol === 'https:' && pathname === '/' && !LOOPBACK.test(hostname);
  return isUsable ? origin : undefined;
}

/** The address without the last "/", or undefined when VS Code gives none for the internet. */
export async function forwardPort(port: number): Promise<string | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, WAIT_MS, undefined);
  });
  try {
    return await Promise.race([askVsCode(port), tooLong]);
  } catch {
    // For example the user cancelled the login. The page shows how to do it by hand.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The code comes after "#", so a browser never sends it to a server. */
export function qrAddress(base: string, code: string): string {
  return `${base}/#code=${code}`;
}
