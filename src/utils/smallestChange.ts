// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** True if "index" is between the two parts of a CRLF or of a surrogate pair. */
function splitsPair(text: string, index: number): boolean {
  return (
    (text[index - 1] === '\r' && text[index] === '\n') ||
    (text.codePointAt(index - 1) ?? 0) > 0xffff
  );
}

/** The one replacement that turns "before" into "after": the common start and end stay. */
export function smallestChange(
  before: string,
  after: string,
): { start: number; end: number; text: string } | undefined {
  if (before === after) {
    return undefined;
  }
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) {
    start++;
  }
  while (start > 0 && (splitsPair(before, start) || splitsPair(after, start))) {
    start--;
  }
  let same = 0;
  while (same < shorter - start && before.at(-1 - same) === after.at(-1 - same)) {
    same++;
  }
  while (
    same > 0 &&
    (splitsPair(before, before.length - same) || splitsPair(after, after.length - same))
  ) {
    same--;
  }
  return { start, end: before.length - same, text: after.slice(start, after.length - same) };
}
