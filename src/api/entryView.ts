// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: an entry of the history as a message for the view.

import type { L10n } from '../prompts/translate';
import { headText } from './httpText';
import { ALL_HIDDEN, maskResponse } from './mask';
import type { ApiToWebview } from './protocol';
import { charsetOf, type ResponseText, responseText, saveName } from './responseView';
import { sendErrorText } from './texts';
import {
  type ApiResponse,
  type HiddenValue,
  type HistoryEntry,
  type HistoryLine,
  MAX_SHOWN_BYTES,
} from './types';

export type EntryMessage = Extract<ApiToWebview, { type: 'entry' }>;

/** Escaping can make up to so many bytes of one byte, for example as JSON inside of JSON. */
const MAX_BYTES_PER_BYTE = 13;

/** "shownBody" is for a body that could not be stored, see startOfBody. */
export function entryMessage(
  l10n: L10n,
  entry: HistoryEntry,
  shownBody?: ResponseText,
): EntryMessage {
  const { text, response, error } = entry;
  return {
    type: 'entry',
    line: lineOf(entry),
    request: text,
    head: response ? headText(response) : '',
    ...(response
      ? {
          body: shownBody ?? responseText(response.headers, response.body),
          bodyEnding: bodyEnding(response),
        }
      : {}),
    ...(error
      ? {
          error:
            sendErrorText(l10n, error.id) + (error.id === 'cancelled' ? '' : '\n' + error.message),
        }
      : {}),
  };
}

/** The ending of a file with the body, for example ".json". */
export function bodyEnding({ url, headers }: ApiResponse): string {
  const type = headers.find(([name]) => /^content-type$/i.test(name))?.[1];
  const name = saveName(url, 'body', type);
  return name.slice(name.lastIndexOf('.'));
}

function lineOf({ id, at, method, url, server, response, error }: HistoryEntry): HistoryLine {
  return {
    id,
    at,
    method,
    url,
    ...(server === undefined ? {} : { server }),
    ...(response ? { status: response.status, durationMs: response.durationMs } : {}),
    ...(error ? { error } : {}),
    size: response?.body.length ?? 0,
  };
}

/** Hiding the values took too much work, so the whole body was replaced (mask.ts). */
export function isBodyReplaced({ body }: ApiResponse): boolean {
  // In UTF-16 each character has 2 bytes, and the marks at the start are there.
  return (
    body.length <= 2 * ALL_HIDDEN.length + 2 &&
    new TextDecoder(charsetOf('', body)).decode(body) === ALL_HIDDEN
  );
}

/**
 * The start of a body that is too much work as a whole, with the values hidden. undefined: the start is too
 * much work too.
 */
export function startOfBody(
  response: ApiResponse,
  hidden: readonly HiddenValue[],
): ResponseText | undefined {
  const { body } = response;
  const longest = Math.max(0, ...hidden.map(({ value }) => new TextEncoder().encode(value).length));
  // At the cut there can be a part of a value. It is not found, so the end is left out after hiding.
  const rest = longest * MAX_BYTES_PER_BYTE;
  const isCut = body.length > MAX_SHOWN_BYTES;
  const masked = maskResponse(
    { ...response, body: isCut ? body.subarray(0, MAX_SHOWN_BYTES + rest) : body },
    hidden,
  );
  if (isBodyReplaced(masked)) {
    return undefined;
  }
  let end = masked.body.length;
  if (isCut) {
    end = Math.min(MAX_SHOWN_BYTES, Math.max(0, end - rest));
    // Not in the middle of a character.
    while (end > 0 && (masked.body[end - 1] ?? 0) >= 0x80) {
      end--;
    }
  }
  const text = responseText(response.headers, masked.body.subarray(0, end));
  return { ...text, cut: text.cut || isCut, size: body.length };
}
