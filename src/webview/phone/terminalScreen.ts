// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { ScreenPart, TerminalScreenView } from '../../remote/types';

/** All lines of a terminal, joined from the updates of its window. Pure. */
export interface ShownScreen {
  version: string;
  cols: number;
  /** Number of the first line. */
  first: number;
  /** A line without a change keeps its object, so React does not draw it again. */
  lines: ScreenPart[][];
  isCut: boolean;
  canBeWrong: boolean;
}

export function joinScreen(old: ShownScreen | undefined, update: TerminalScreenView): ShownScreen {
  const { version, cols, first, end, isWhole, isCut, canBeWrong } = update;
  // The first line of a whole screen can have the number of another old line.
  const base = isWhole ? undefined : old;
  if (base?.version === version && base.isCut === isCut && base.canBeWrong === canBeWrong) {
    return base;
  }
  const lines = Array.from(
    { length: end - first },
    (_, index) => base?.lines[first + index - base.first] ?? [],
  );
  for (const { index, parts } of update.lines) {
    lines[index - first] = parts;
  }
  return { version, cols, first, lines, isCut, canBeWrong };
}

export const isEmptyScreen = ({ lines }: ShownScreen): boolean =>
  lines.every((parts) => parts.length === 0);
