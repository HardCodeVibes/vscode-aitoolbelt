// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * What is different between two texts, line by line. The reader stays at a line only when this line is
 * not part of a change, so one large change for the whole text would not do. Pure.
 */

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** Lines [from, to) of the old text become the lines [nextFrom, nextTo) of the new one. */
interface Block {
  from: number;
  to: number;
  nextFrom: number;
  nextTo: number;
}

/** In the order of the text. Lines that differ only in the spaces at their ends count as the same line. */
export function changesOf(old: string, next: string): TextChange[] {
  const oldLines = old.split('\n');
  const nextLines = next.split('\n');
  const starts: number[] = [];
  let start = 0;
  for (const line of oldLines) {
    starts.push(start);
    start += line.length + 1;
  }
  starts.push(start);
  const startOf = (line: number): number => starts[line] ?? start;

  const changes: TextChange[] = [];
  /** Until here, all lines are done. */
  let done = 0;
  /** A formatter can move lines to the left or right. */
  const addSpaces = (until: number, shift: number): void => {
    for (let line = done; line < until; line++) {
      const insert = nextLines[line + shift] ?? '';
      if (oldLines[line] !== insert) {
        changes.push({ from: startOf(line), to: startOf(line + 1) - 1, insert });
      }
    }
  };
  const blocks = blocksOf(
    oldLines.map((line) => line.trim()),
    nextLines.map((line) => line.trim()),
  );
  for (const { from, to, nextFrom, nextTo } of blocks) {
    addSpaces(from, nextFrom - from);
    done = to;
    const count = Math.min(to - from, nextTo - nextFrom);
    if (count === 0) {
      const added = nextLines.slice(nextFrom, nextTo).map((line) => `${line}\n`);
      // With the line break before it, so the line after it is not touched.
      changes.push(
        from === 0
          ? { from: 0, to: startOf(to), insert: added.join('') }
          : {
              from: startOf(from) - 1,
              to: startOf(to) - 1,
              insert: added.map((line) => `\n${line.slice(0, -1)}`).join(''),
            },
      );
      continue;
    }
    // Line by line, so each line keeps its place, for example after a formatter.
    for (let index = 0; index < count; index++) {
      const isLast = index === count - 1;
      const line = from + index;
      const nextLine = nextFrom + index;
      const change = {
        from: startOf(line),
        to: startOf(isLast ? to : line + 1) - 1,
        insert: nextLines.slice(nextLine, isLast ? nextTo : nextLine + 1).join('\n'),
      };
      if (old.slice(change.from, change.to) !== change.insert) {
        changes.push(change);
      }
    }
  }
  addSpaces(oldLines.length, nextLines.length - oldLines.length);
  return changes;
}

function blocksOf(old: readonly string[], next: readonly string[]): Block[] {
  const all = trim(old, next, { from: 0, to: old.length, nextFrom: 0, nextTo: next.length });
  const blocks: Block[] = [];
  let { from, nextFrom } = all;
  const addUntil = (to: number, nextTo: number): void => {
    const block = trim(old, next, { from, to, nextFrom, nextTo });
    if (block.from < block.to || block.nextFrom < block.nextTo) {
      blocks.push(block);
    }
  };
  for (const [line, nextLine] of sameLines(old, next, all)) {
    addUntil(line, nextLine);
    from = line + 1;
    nextFrom = nextLine + 1;
  }
  addUntil(all.to, all.nextTo);
  return blocks;
}

/** Without the equal lines at both ends. */
function trim(old: readonly string[], next: readonly string[], block: Block): Block {
  let { from, to, nextFrom, nextTo } = block;
  while (from < to && nextFrom < nextTo && old[from] === next[nextFrom]) {
    from++;
    nextFrom++;
  }
  while (from < to && nextFrom < nextTo && old[to - 1] === next[nextTo - 1]) {
    to--;
    nextTo--;
  }
  return { from, to, nextFrom, nextTo };
}

/** Where each line is, or -1 for a line that is there more than one time. */
function placesOf(lines: readonly string[], from: number, to: number): Map<string, number> {
  const places = new Map<string, number>();
  for (let index = from; index < to; index++) {
    const line = lines[index] ?? '';
    places.set(line, places.has(line) ? -1 : index);
  }
  return places;
}

/**
 * Pairs of equal lines that are there only one time ("patience diff"): the longest list in which both
 * numbers go up. It stays fast when all lines are different.
 */
function sameLines(
  old: readonly string[],
  next: readonly string[],
  { from, to, nextFrom, nextTo }: Block,
): [number, number][] {
  interface Pair {
    line: number;
    nextLine: number;
    before: Pair | undefined;
  }
  const nextPlaces = placesOf(next, nextFrom, nextTo);
  /** At index n: the end of a list with n + 1 pairs, with the smallest possible number. */
  const ends: Pair[] = [];
  for (const [text, line] of placesOf(old, from, to)) {
    const nextLine = nextPlaces.get(text) ?? -1;
    if (line < 0 || nextLine < 0) {
      continue;
    }
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((ends[middle]?.nextLine ?? 0) < nextLine) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    ends[low] = { line, nextLine, before: ends[low - 1] };
  }
  const pairs: [number, number][] = [];
  for (let pair = ends.at(-1); pair; pair = pair.before) {
    pairs.push([pair.line, pair.nextLine]);
  }
  return pairs.reverse();
}
