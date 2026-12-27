// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the basic login ("user:password") of an Authorization header or of an address. The user writes
// it as plain text, and it is sent as Base64.
import { type Piece, plainText, splitAfter, splitAround } from './pieces';

const SCHEME = 'basic';

/** The login of the value of an Authorization header. undefined: it is sent as it is written. */
export function basicLogin(value: readonly Piece[]): Piece[] | undefined {
  if (!/^basic[ \t]/i.test(plainText(value))) {
    return undefined;
  }
  // More spaces of the text do not count, but a value keeps its spaces.
  const login = splitAfter(value, SCHEME.length)[1].map((piece, index) =>
    index === 0 && !piece.placeholder ? { ...piece, text: piece.text.trimStart() } : piece,
  );
  // Base64 never has a ":".
  return plainText(login).includes(':') ? login : undefined;
}

/**
 * Takes the login out of an http or https address. Values that will be percent-encoded ("url") never
 * end the login or the host. undefined: this is no such address, or it has no host.
 */
export function takeLogin(
  address: readonly Piece[],
): { address: Piece[]; login?: Piece[] } | undefined {
  const shape = address
    .map(({ text, as }) => (as === 'url' ? '_'.repeat(text.length) : text))
    .join('');
  // A "\" ends the host like a "/": the URL parser reads it so.
  const [, scheme = '', authority = ''] = /^(https?:\/\/)([^/\\?#]*)/i.exec(shape) ?? [];
  const at = authority.lastIndexOf('@');
  if (at === authority.length - 1) {
    return undefined;
  }
  if (at < 0) {
    return { address: [...address] };
  }
  const [start, rest] = splitAfter(address, scheme.length - 1);
  const [login, end] = splitAround(rest, at);
  const result = { address: joinValue(start, end) };
  if (plainText(login) === '') {
    return result;
  }
  const plain = login.map((piece): Piece => ({
    ...piece,
    text: piece.as === 'url' ? piece.text : decode(piece.text),
    as: 'raw',
  }));
  const hasPassword = plainText(plain).includes(':');
  return { ...result, login: hasPassword ? plain : [...plain, { text: ':', as: 'raw' }] };
}

/** A base address stays one piece when only a login in its middle was taken out. */
function joinValue(start: Piece[], [next, ...others]: Piece[]): Piece[] {
  const last = start.at(-1);
  return last?.placeholder && next && last.placeholder === next.placeholder
    ? [...start.slice(0, -1), { ...last, text: last.text + next.text }, ...others]
    : [...start, ...(next ? [next] : []), ...others];
}

/**
 * User and password of a login, split at the first ":" of the text of the template. undefined: the ":"
 * is in the value of a placeholder, so there are no two parts before the values are filled in.
 */
export function splitLogin(
  login: readonly Piece[],
): { user: Piece[]; password: Piece[] } | undefined {
  let offset = 0;
  for (const { text, placeholder } of login) {
    const index = placeholder ? -1 : text.indexOf(':');
    if (index >= 0) {
      const [user, password] = splitAround(login, offset + index);
      return { user, password };
    }
    offset += text.length;
  }
  return undefined;
}

/** The Base64 text of a login, from its UTF-8 bytes. */
export function encodeLogin(login: readonly Piece[]): string {
  const bytes = new TextEncoder().encode(plainText(login));
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
