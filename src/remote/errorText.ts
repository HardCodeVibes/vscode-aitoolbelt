// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { RemoteProblem } from './remoteProblem';

function problemText({ code, values }: RemoteProblem): string {
  const [first = 0, last = 0] = values;
  switch (code) {
    case 'ports-taken':
      return first === last
        ? vscode.l10n.t('The port {0} is already in use.', String(first))
        : vscode.l10n.t(
            'All ports from {0} to {1} are already in use.',
            String(first),
            String(last),
          );
    case 'wrong-port':
      return vscode.l10n.t(
        'The port must be a number from {0} to {1}.',
        String(first),
        String(last),
      );
    case 'wrong-address':
      return vscode.l10n.t('The network address must be one IPv4 address of this computer.');
    case 'devices-locked':
      return vscode.l10n.t('Another window changes the list of devices right now. Try again.');
  }
}

/** For the user. Errors of the system keep their own text. */
export function errorText(error: unknown): string {
  if (error instanceof RemoteProblem) {
    return problemText(error);
  }
  return error instanceof Error ? error.message : String(error);
}
