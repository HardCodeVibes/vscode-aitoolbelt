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

/** The computer said no. After all other errors, the request can have done its work. */
export function isRefused(error: unknown): boolean {
  return (
    error instanceof RemoteRequestError && error.error !== 'offline' && error.error !== 'no-answer'
  );
}

/** The same as `problemText` for a terminal. */
export function terminalProblem(error: unknown): string {
  switch (error instanceof RemoteRequestError ? error.error : undefined) {
    case 'gone':
      return t('This terminal is closed.');
    case 'changed':
      return t('The terminal is still open. Close it on your computer.');
    // The folder is not trusted, or the page does not know yet that input is off or not possible.
    case 'input-off':
    case 'not-shown':
      return t('This terminal cannot take input right now.');
    // The computer could not save it, or the list of the page is old.
    case 'no-image':
      return t('The picture could not be used here.');
    case 'wait':
      return t('Other pictures are being sent. Try again in a moment.');
    case 'too-large':
      return t('The pictures are too large.');
    default:
      return problemText(error);
  }
}
