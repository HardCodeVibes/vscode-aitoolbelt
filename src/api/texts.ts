// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Texts for the user, by the ids of the pure modules. Every text is a literal string in an "l10n.t" call, so
// the l10n tooling finds it. No vscode import: the extension passes "vscode.l10n".

import type { L10n } from '../prompts/translate';
import type { BuildProblem } from './build';
import type { SendErrorId } from './types';

export function problemText(l10n: L10n, problem: BuildProblem): string {
  const text = 'text' in problem ? (problem.text ?? '') : '';
  switch (problem.id) {
    case 'noAddress':
      return l10n.t('The address is missing. Write for example: GET https://example.com');
    case 'badMethod':
      return l10n.t('This is not a method. Use for example GET or POST.');
    case 'badHeader':
      return l10n.t('This is not a header. Write "Name: value", without control characters.');
    case 'badAddress':
      return l10n.t('The address is not valid. It must start with http:// or https://.');
    case 'lineBreak':
      return l10n.t('A value has a line break. This works only in the body.');
    case 'template':
      // The parser of the placeholders has only its English text here.
      return text;
    case 'dotSegment':
      return l10n.t('The value of {0} is "." or "..". It would change the path.', text);
    case 'backslash':
      return l10n.t('There is a single "\\" before a placeholder. Write two of them.');
    case 'secondContentType':
      return l10n.t('There is already a Content-Type header.');
    case 'formLine':
      return l10n.t('A line of a form needs a name and a value, like title=Shoe.');
    case 'formName':
      return l10n.t('The name of a form field cannot be empty or have a placeholder.');
    case 'uploadPlace':
      return l10n.t(
        'An upload works only as the whole value of a form field (multipart/form-data without a boundary), or as the whole body.',
      );
    case 'bodyTooBig':
      return l10n.t('The body is larger than 50 MB.');
  }
}

export function sendErrorText(l10n: L10n, id: SendErrorId): string {
  switch (id) {
    case 'cancelled':
      return l10n.t('The request was cancelled.');
    case 'timeout':
      return l10n.t('The server sent nothing for 30 seconds.');
    case 'tooBig':
      return l10n.t('The answer is too big. The limit is 50 MB.');
    case 'tooManyRedirects':
      return l10n.t('The server sent more than 10 redirects.');
    case 'network':
      return l10n.t('There is no answer. Check the address, and if the server runs.');
    case 'certificate':
      return l10n.t(
        'The certificate of the server is not trusted. Add it to the certificate store of the system, then send again.',
      );
    case 'broken':
      return l10n.t('The answer is not complete, or it cannot be read.');
    case 'forbiddenHost':
      return l10n.t('The request may not go to this host.');
  }
}
