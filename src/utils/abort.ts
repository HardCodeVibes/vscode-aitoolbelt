// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** A function, so that TypeScript does not keep the result of an earlier check. */
export function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}
