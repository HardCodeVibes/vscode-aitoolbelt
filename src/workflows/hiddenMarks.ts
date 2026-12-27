// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Makes characters visible that nobody can see or that change the reading direction: a text of an agent
 * could look like another one. Stricter than "visibleText" of the archives, and it keeps the lines. Pure.
 */

/**
 * Not marked: line breaks, tabs, and the two characters that build emojis, but only inside of one.
 * U+2800 is an empty Braille pattern.
 */
const HIDDEN =
  /(?![\n\t]|\u{200d}|\u{fe0e}|\u{fe0f})[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]|(?<!\p{Extended_Pictographic})(?:\u{fe0e}|\u{fe0f})|(?<!\p{Extended_Pictographic}\u{fe0f}?|\p{Emoji_Modifier})\u{200d}|\u{200d}(?!\p{Extended_Pictographic})/gu;

/** For example "[U+202E]". */
export const charMark = (char: string): string =>
  '[U+' + (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0') + ']';

export function withMarks(text: string): string {
  return text.replace(HIDDEN, charMark);
}

export function hiddenCount(text: string): number {
  return text.match(HIDDEN)?.length ?? 0;
}
