// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: what the languages of "Copy As" share: texts with escapes, expressions and comments.
import { quoted } from '../multipart';
import type { PieceEncoding } from '../pieces';
import {
  allParts,
  type CopyFormPart,
  type CopyHeader,
  type CopyRequest,
  fileNameOf,
  fixedLogin,
  hasBody,
  type Part,
  type SecretPart,
  withoutBody,
} from './parts';

/** How a language writes the parts of a text. */
export interface Language {
  text: (text: string) => string;
  /** The value of a secret, without an encoding. */
  secret: (name: string) => string;
  url: (value: string) => string;
  json: (value: string) => string;
  /** The operator that joins two texts. */
  join: string;
}

export function expression(parts: readonly Part[], language: Language): string {
  return parts.length === 0
    ? language.text('')
    : parts
        .map((part) =>
          typeof part === 'string' ? language.text(part) : secretText(part, language),
        )
        .join(language.join);
}

/** An expression for a place where only one value can be, for example before a ".". */
export function term(parts: readonly Part[], language: Language): string {
  const text = expression(parts, language);
  return parts.length > 1 ? '(' + text + ')' : text;
}

export function secretText({ secret, as }: SecretPart, language: Language): string {
  const value = language.secret(secret);
  return as === 'raw' ? value : language[as](value);
}

/** Is there a secret that the code must encode like this? */
export function usesEncoding(request: CopyRequest, as: PieceEncoding): boolean {
  return allParts(request).some((part) => typeof part !== 'string' && part.as === as);
}

/**
 * Writes escapes for the given characters, and for all characters that cannot be seen, end a line or
 * change the direction of the text. "other" writes a character that has no short escape.
 */
export function escapeText(
  text: string,
  escapes: Readonly<Record<string, string>>,
  other: (code: number) => string,
): string {
  return text.replace(
    /["$'\\#\p{Cc}\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}]/gu,
    (char) => escapes[char] ?? (/["$'#]/.test(char) ? char : other(char.charCodeAt(0))),
  );
}

/** The number of a character with 4 digits, for example "00fc". */
export function hex4(code: number): string {
  return code.toString(16).padStart(4, '0');
}

export function slashComments(notes: readonly string[]): string {
  return notes.map((note) => '// ' + note + '\n').join('');
}

export function hasOnlyAscii(parts: readonly Part[]): boolean {
  return parts.every((part) => typeof part !== 'string' || !/[^\p{ASCII}]/u.test(part));
}

/** Leaves out headers that a library cannot send, and names them after the note. */
export function leaveOut(
  request: CopyRequest,
  isRefused: (header: CopyHeader) => boolean,
  note: string,
): CopyRequest {
  const refused = request.headers.filter(isRefused);
  return refused.length === 0
    ? request
    : {
        ...request,
        headers: request.headers.filter((header) => !refused.includes(header)),
        notes: [...request.notes, note + ' They are left out: ' + namesOf(refused)],
      };
}

export function namesOf(headers: readonly CopyHeader[]): string {
  return headers.map(({ name }) => name).join(', ');
}

/** For libraries that refuse a body with some methods. */
export function leaveOutBody(
  request: CopyRequest,
  methods: readonly string[],
  library: string,
): CopyRequest {
  const { method } = request;
  return hasBody(request) && methods.includes(method)
    ? withoutBody(
        request,
        library + ' cannot send a body with ' + method + '. The body is left out.',
      )
    : request;
}

/** The header Content-Disposition of a part, for libraries that would write another one. */
export function disposition({ name, path }: CopyFormPart): string {
  const file = path === undefined ? '' : '; filename="' + quoted(fileNameOf(path)) + '"';
  return 'form-data; name="' + quoted(name) + '"' + file;
}

/**
 * For libraries that only read addresses of RFC 3986. The URL parser of the client also takes "[" or a
 * single "%" in a path. Their escapes mean the same.
 */
export function withStrictAddress(request: CopyRequest): CopyRequest {
  const address = request.address.map((part, index) => {
    if (typeof part !== 'string') {
      return part;
    }
    const origin = index === 0 ? (/^[a-z]+:\/\/[^/?]*/i.exec(part)?.[0] ?? '') : '';
    return (
      origin +
      part
        .slice(origin.length)
        .replace(/%(?![\da-f]{2})|[\][\\^`|{}]/gi, (char) => encodeURIComponent(char))
    );
  });
  return { ...request, address };
}

/** The value of the header for a login: a finished text, or an expression that makes it. */
export function loginExpression(
  { login }: CopyRequest,
  language: Language,
  encode: (login: readonly Part[]) => string,
): string | undefined {
  if (!login) {
    return undefined;
  }
  const fixed = fixedLogin(login);
  return fixed === undefined
    ? language.text('Basic ') + language.join + encode(login.text)
    : language.text(fixed);
}
