// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The question before a secret goes to a new host, and where the answer is stored.

import * as vscode from 'vscode';

import type { SecretStore } from './secretStore';
import type { AgreeHost } from './sendFlow';
import type { SecretName } from './types';

/** "environment" is the chosen .env file, when there is one. '' = Default. */
export function secretQuestion(
  secrets: SecretStore,
  fileKey: string,
  environment: () => string | undefined,
): AgreeHost {
  const useOf = (secret: SecretName, value: string) => {
    const name = secret.type === 'dotenv' ? environment() : undefined;
    return { fileKey, secret, value, ...(name === undefined ? {} : { environment: name }) };
  };
  return {
    isAllowed: (secret, value, host) => secrets.isAllowed(useOf(secret, value), host),
    ask: async (placeholders, host) => {
      const send = vscode.l10n.t('Send');
      const answer = await vscode.window.showWarningMessage(
        vscode.l10n.t('Send {0} to {1}?', placeholders.join(', '), host),
        {
          modal: true,
          detail: vscode.l10n.t(
            'These values did not go to this server before. Send them only when you trust it.',
          ),
        },
        send,
      );
      return answer === send;
    },
    allow: (secret, value, host) => secrets.allow(useOf(secret, value), host),
  };
}
