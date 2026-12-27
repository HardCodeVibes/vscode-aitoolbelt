// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The lines that are different in two texts, for the review of a changed workflow. Pure. */

export interface ComparedLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/** With more changes than this, the texts have not much in common, and the search would be slow. */
const MAX_CHANGES = 2000;

const linesOf = (kind: ComparedLine['kind'], texts: readonly string[]): ComparedLine[] =>
  texts.map((text) => ({ kind, text }));

/** All lines of both texts in their order. Removed lines come before the added ones. */
export function compareTexts(before: string, after: string): ComparedLine[] {
  const old = before.split('\n');
  const now = after.split('\n');
  const shorter = Math.min(old.length, now.length);
  let start = 0;
  while (start < shorter && old[start] === now[start]) {
    start++;
  }
  let end = 0;
  while (end < shorter - start && old[old.length - 1 - end] === now[now.length - 1 - end]) {
    end++;
  }
  return [
    ...linesOf('same', old.slice(0, start)),
    ...compareMiddle(old.slice(start, old.length - end), now.slice(start, now.length - end)),
    ...linesOf('same', old.slice(old.length - end)),
  ];
}

/** The algorithm of Myers: the fewest added and removed lines. */
function compareMiddle(old: readonly string[], now: readonly string[]): ComparedLine[] {
  const max = Math.min(old.length + now.length, MAX_CHANGES);
  const center = max + 1;
  /** By diagonal (place in "old" minus place in "now"): how far the search came in "old". */
  const reached = new Int32Array(2 * max + 3);
  const steps: Int32Array[] = [];
  for (let changes = 0; changes <= max; changes++) {
    // Only the part that the way back needs.
    steps.push(reached.slice(center - changes - 1, center + changes + 2));
    for (let diagonal = -changes; diagonal <= changes; diagonal += 2) {
      const [left = 0, right = 0] = [
        reached[center + diagonal - 1],
        reached[center + diagonal + 1],
      ];
      let x = diagonal === -changes || (diagonal !== changes && left < right) ? right : left + 1;
      while (x < old.length && x - diagonal < now.length && old[x] === now[x - diagonal]) {
        x++;
      }
      reached[center + diagonal] = x;
      if (x >= old.length && x - diagonal >= now.length) {
        return wayBack(old, now, steps);
      }
    }
  }
  return [...linesOf('removed', old), ...linesOf('added', now)];
}

function wayBack(
  old: readonly string[],
  now: readonly string[],
  steps: readonly Int32Array[],
): ComparedLine[] {
  const lines: ComparedLine[] = [];
  let x = old.length;
  let y = now.length;
  const same = (until: number): void => {
    while (x > until) {
      x--;
      y--;
      lines.push({ kind: 'same', text: old[x] ?? '' });
    }
  };
  for (let changes = steps.length - 1; changes > 0; changes--) {
    const diagonal = x - y;
    const at = (other: number): number => steps[changes]?.[other + changes + 1] ?? 0;
    const isAdded =
      diagonal === -changes || (diagonal !== changes && at(diagonal - 1) < at(diagonal + 1));
    if (isAdded) {
      same(at(diagonal + 1));
      y--;
      lines.push({ kind: 'added', text: now[y] ?? '' });
    } else {
      same(at(diagonal - 1) + 1);
      x--;
      lines.push({ kind: 'removed', text: old[x] ?? '' });
    }
  }
  same(0);
  return lines.reverse();
}
