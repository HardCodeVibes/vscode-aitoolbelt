// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { ShownCell } from '../../tables/protocol';

/** Padding and border of a column name, see table.css. One more pixel is for rounding. */
const EXTRA_WIDTH = 18;
/** Longer names reach the maximum width anyway. */
const MAX_MEASURED = 200;
/** Until the font can be measured. */
const CHARACTER_WIDTH = 9;

/** The space that each column name needs, in pixels. */
export function measureNames(names: readonly ShownCell[]): number[] {
  const context = document.createElement('canvas').getContext('2d');
  if (context) {
    const { fontFamily, fontSize } = getComputedStyle(document.body);
    // The same weight as in table.css.
    context.font = `600 ${fontSize} ${fontFamily}`;
  }
  return names.map(({ text }) => {
    const start = text.slice(0, MAX_MEASURED);
    // The sign of a line break is 16 pixels wide, with a space behind it.
    const breaks = start.split('\n').length - 1;
    const width = context?.measureText(start).width ?? start.length * CHARACTER_WIDTH;
    return width + breaks * 20 + EXTRA_WIDTH;
  });
}
