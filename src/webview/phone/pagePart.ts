// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** A part of the page itself did not load. After an update of the extension, its name can be old. */
export class PagePartError extends Error {}

/** For the parts that are not in the first load. */
export function part<T>(loading: Promise<T>): Promise<T> {
  return loading.catch(() => {
    throw new PagePartError();
  });
}
