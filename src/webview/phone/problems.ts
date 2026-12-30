// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { RemoteRequestError } from './client';
import { t } from './strings';

/** What the user can do about a failed request. */
export function problemText(error: unknown): string {
  switch (error instanceof RemoteRequestError ? error.error : undefined) {
    case 'changed':
    case 'gone':
      return t('This tab changed. Look at the list again.');
    case 'not-saved':
      return t('The file was not saved, so its tab is still open. Look at it on your computer.');
    case 'ask-on-computer':
      return t('This tab cannot be closed from here. Close it on your computer.');
    case 'forbidden':
      return t(
        'This address does not work here. Open the address that the page "Remote Control" in VS Code shows.',
      );
    case 'offline':
      return t('No connection to your computer. Try it again.');
    default:
      return t('That did not work. Try it again.');
  }
}
