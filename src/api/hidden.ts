// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the texts of a request that come from a secret but are not its full value, for example the
// Base64 text of a login or a base address without its login. Hiding by value does not find them.
import { encodeLogin } from './basicAuth';
import {
  encodePiece,
  hasSecret,
  type Piece,
  plainText,
  secretOf,
  sourceText,
  splitAround,
} from './pieces';
import type { HiddenValue } from './types';

/** Shorter texts are in many addresses by accident. */
const MIN_SECRET_LENGTH = 4;
/** For the parts of a secret address: "/api/v1" or "users" is in many other addresses. */
const MIN_PART_LENGTH = 8;
/** The start of all addresses is no secret, also when it comes from one. */
const SCHEME = /^(?:https?(?::\/\/)?)?$/i;

/** The full values of all secrets and every form in which they can be sent. Never show or store them. */
export function secretTexts(pieces: readonly Piece[], hidden: readonly HiddenValue[]): string[] {
  const values = pieces.flatMap((piece) =>
    secretOf(piece) ? [piece.placeholder?.value ?? '', piece.text] : [],
  );
  const texts = [...values, ...hidden.map(({ value }) => value)].filter(isSecretText);
  const forms = texts.flatMap((text) => [
    text,
    encodePiece({ text, as: 'url' }),
    encodePiece({ text, as: 'json' }),
    ...shortBase64(encodeLogin([{ text, as: 'raw' }])),
  ]);
  return [...new Set(forms)];
}

/** Base64 without "=" at the end, because a server can leave that out. Also as written in addresses. */
export function shortBase64(base64: string): string[] {
  const short = base64.replace(/=+$/, '');
  return [short, short.replaceAll('+', '-').replaceAll('/', '_')];
}

/** Also the rule for what mask.ts hides: "1" must not change every number of a response. */
export function isSecretText(text: string): boolean {
  return text.length >= MIN_SECRET_LENGTH && !SCHEME.test(text);
}

/**
 * The path and query of an address, and their parts, as they are written, sent and meant. For example, the
 * secret of a webhook is in its path. The host name alone is not in the list. With "onlyTokens", normal
 * words do not count: "/api/products" of a base address is no secret.
 */
function addressParts(address: string, onlyTokens: boolean): string[] {
  const written = /^https?:\/\/[^/\\?#]*([^#]*)/i.exec(address)?.[1];
  if (written === undefined || !URL.canParse(address)) {
    return [];
  }
  const { pathname, search } = new URL(address);
  return [written, pathname + search]
    .flatMap((text) => {
      const [path = '', query = ''] = text.split(/\?(.*)/s, 2);
      const parts = [
        ...path.split(/[/\\]/).map((part) => [part, decodeText(part)] as const),
        ...query
          .split('&')
          .map((part) => part.slice(part.indexOf('=') + 1))
          .map((part) => [part, decodeText(part.replaceAll('+', ' '))] as const),
      ].filter(([, meant]) => !onlyTokens || isToken(meant));
      return onlyTokens && parts.length === 0 ? [] : [text.replace(/\/$/, ''), ...parts.flat()];
    })
    .filter((text) => text.length >= MIN_PART_LENGTH);
}

/** Not a word or some words: it has letters and digits, or it is long and has nothing between words. */
function isToken(text: string): boolean {
  return (
    (text.length >= MIN_PART_LENGTH && /\p{L}/u.test(text) && /\d/.test(text)) ||
    /^[^-_.\s]{20,}$/.test(text)
  );
}

function decodeText(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Collects the texts. The full values themselves are not in the list: the caller knows them. */
export class HiddenTexts {
  private readonly byValue = new Map<string, HiddenValue>();

  get list(): HiddenValue[] {
    return [...this.byValue.values()];
  }

  /** The parts of all secrets that are an address, wherever they are in the request. */
  addSecretAddresses(pieces: readonly Piece[]): void {
    for (const piece of pieces) {
      // "env" and "dotenv" often have a normal base address.
      const onlyTokens = secretOf(piece)?.type !== 'secret';
      for (const part of addressParts(piece.placeholder?.value ?? '', onlyTokens)) {
        this.add(part, [piece]);
      }
    }
  }

  /** Pieces of a header or a body. */
  addPieces(pieces: readonly Piece[]): void {
    for (const piece of pieces) {
      this.add(encodePiece(piece), [piece]);
    }
  }

  /** The address without its login, also as the URL parser writes it. */
  addAddress(address: readonly Piece[], url: string): void {
    this.addPieces(address);
    const hostEnd = /^https?:\/\/[^/\\?#]*/i.exec(url)?.[0].length ?? 0;
    let end = 0;
    for (const piece of address) {
      const text = encodePiece(piece);
      const isInHost = end < hostEnd;
      end += text.length;
      if (piece.as === 'url') {
        this.add(text.replaceAll("'", '%27'), [piece]);
        if (isInHost) {
          this.add(text.toLowerCase(), [piece]);
        }
      } else if (URL.canParse(text)) {
        const { href } = new URL(text);
        this.add(text.endsWith('/') ? href : href.replace(/\/$/, ''), [piece]);
      }
    }
  }

  /** As Base64 and as plain text, and the password alone. */
  addLogin(login: readonly Piece[]): void {
    const text = plainText(login);
    this.add(encodeLogin(login), login);
    const [user, password] = splitAround(login, text.indexOf(':'));
    // A user name out of a longer value, as in "https://user@host", is not hidden on its own.
    const isHiddenUser = user.some(
      (piece) => secretOf(piece) && piece.text !== '' && piece.text === piece.placeholder?.value,
    );
    if (isHiddenUser || plainText(password) !== '') {
      this.add(text, login);
    }
    this.add(plainText(password), password);
  }

  private add(value: string, pieces: readonly Piece[]): void {
    const isKnown = pieces.some((piece) => secretOf(piece) && piece.placeholder?.value === value);
    // The start of all addresses is no secret, also when it comes from one.
    if (
      hasSecret(pieces) &&
      !isKnown &&
      !/^(?:https?:\/\/)?$/i.test(value) &&
      !this.byValue.has(value)
    ) {
      this.byValue.set(value, { placeholder: sourceText(pieces), value });
    }
  }
}
