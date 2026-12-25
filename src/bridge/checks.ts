// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Checks of texts and arguments that come from agents. Pure: no vscode import. */

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_URL_LENGTH = 2000;

export function unknownKeys(a: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(a).filter((key) => !allowed.includes(key));
}

/**
 * Line breaks, control characters and invisible characters: they could fake lines or change how a
 * title looks. Two joiners are allowed, because emojis and some languages need them.
 */
export function hasHiddenCharacters(text: string): boolean {
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(/[\u{200c}\u{200d}]/gu, ''));
}

/**
 * An absolute web address without a user name or password. No backslash: for "https://a.b\@c.d" this
 * check sees the host a.b, but the browser can get another address from VS Code and open c.d.
 */
export function isHttpUrl(text: string): boolean {
  if (
    text.length > MAX_URL_LENGTH ||
    !/^https?:\/\/[^\\]+$/i.test(text) ||
    hasHiddenCharacters(text)
  ) {
    return false;
  }
  try {
    const url = new URL(text);
    return url.username === '' && url.password === '' && url.hostname !== '';
  } catch {
    return false;
  }
}
