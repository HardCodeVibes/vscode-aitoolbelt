// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the text of a template as pieces, one for each text and placeholder, with the filled values.
// The pieces keep where a value comes from, so a value can be encoded, hidden or written as a name.
import { type FieldDefinition, type ParsedTemplate } from '../prompts/template';
import { escapeTemplate } from './sample';
import type { SecretName } from './types';

/** How the text of a piece is written into the request. */
export type PieceEncoding = 'raw' | 'url' | 'json';

export interface Piece {
  /** A text of the template, or the value of the placeholder. Not encoded. */
  text: string;
  as: PieceEncoding;
  /** Not there: the text is a part of the template. */
  placeholder?: FieldDefinition & {
    /** The placeholder as it is written, for example "${token:secret}". */
    source: string;
    /** The full value. The text of the piece can be only a part of it. */
    value: string;
  };
}

/** "template" is the text that was parsed. A missing value is an empty text. */
export function toPieces(
  template: string,
  { parts }: ParsedTemplate,
  values: Readonly<Record<string, string>>,
): Piece[] {
  return parts.map((part) => {
    if (part.kind === 'text') {
      return { text: part.text, as: 'raw' };
    }
    const { name, type, argument, range } = part.placeholder;
    const value = (Object.hasOwn(values, name) ? values[name] : undefined) ?? '';
    return {
      text: value,
      as: 'raw',
      placeholder: {
        name,
        type,
        ...(argument === undefined ? {} : { argument }),
        source: template.slice(range.start, range.end),
        value,
      },
    };
  });
}

export function encodePiece({ text, as }: Piece): string {
  switch (as) {
    case 'raw':
      return text;
    case 'url':
      return encodeURIComponent(text.toWellFormed());
    case 'json':
      return JSON.stringify(text).slice(1, -1);
  }
}

/** The finished text. */
export function encodePieces(pieces: readonly Piece[]): string {
  return pieces.map(encodePiece).join('');
}

/** The filled text without any encoding. */
export function plainText(pieces: readonly Piece[]): string {
  return pieces.map(({ text }) => text).join('');
}

/** The text of the template, with placeholders and no values. */
export function sourceText(pieces: readonly Piece[]): string {
  return pieces
    .map(({ text, placeholder }) => placeholder?.source ?? escapeTemplate(text))
    .join('');
}

/** The types whose values are never shown or stored. */
export function isHiddenType(type: string | undefined): type is SecretName['type'] {
  return type === 'secret' || type === 'dotenv' || type === 'env';
}

/** The secret of a piece. undefined: the text may be shown and stored. */
export function secretOf({ placeholder }: Piece): SecretName | undefined {
  const { type, name = '' } = placeholder ?? {};
  return isHiddenType(type) ? { type, name } : undefined;
}

export function hasSecret(pieces: readonly Piece[]): boolean {
  return pieces.some((piece) => secretOf(piece) !== undefined);
}

/** Splits right after the character at the index of the plain text. */
export function splitAfter(pieces: readonly Piece[], index: number): [Piece[], Piece[]] {
  const before: Piece[] = [];
  const after: Piece[] = [];
  let left = index + 1;
  for (const piece of pieces) {
    if (left <= 0) {
      after.push(piece);
    } else if (piece.text.length <= left) {
      before.push(piece);
      left -= piece.text.length;
    } else {
      before.push({ ...piece, text: piece.text.slice(0, left) });
      after.push({ ...piece, text: piece.text.slice(left) });
      left = 0;
    }
  }
  return [before, after];
}

/** Splits at the character at the index of the plain text. This character is in no part. */
export function splitAround(pieces: readonly Piece[], index: number): [Piece[], Piece[]] {
  const [before, after] = splitAfter(pieces, index);
  const last = before.pop();
  if (last && (last.text.length > 1 || last.placeholder)) {
    before.push({ ...last, text: last.text.slice(0, -1) });
  }
  return [before, after];
}
