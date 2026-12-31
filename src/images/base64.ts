// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pictures as Base64 in the messages of the remote control. No vscode. */

import { imageTypeOf } from './format';

/** Characters of Base64 for this many bytes. */
export const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;

/** The bytes of a PNG or JPEG. `undefined` for all else: other files, wrong Base64, too big. */
export function decodeImage(text: string, maxBytes: number): Buffer | undefined {
  if (text.length > base64Length(maxBytes)) {
    return undefined;
  }
  const data = Buffer.from(text, 'base64');
  // Node.js skips characters that are not Base64.
  const isRight =
    data.length <= maxBytes && imageTypeOf(data) !== undefined && data.toString('base64') === text;
  return isRight ? data : undefined;
}
