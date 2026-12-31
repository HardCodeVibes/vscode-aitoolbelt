// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Lines, corners and blocks of terminals, drawn with CSS. The glyphs of the fonts on phones have other
 * heights than a line, so frames would have gaps. Pure.
 *
 * Known limit: double, dashed, diagonal and mixed lines come from the font and can have small gaps.
 */

const FILL = 'linear-gradient(currentColor, currentColor)';
/** Place and size of one rectangle in the cell. */
const area = (place: string, width: string, height: string, fill = FILL): string =>
  `${fill} ${place} / ${width} ${height} no-repeat`;

const [RIGHT, DOWN, LEFT, UP] = [1, 2, 4, 8];

/** `--pen` and `--row` are in phone.css. A line through the whole cell is one rectangle: it has no seam. */
function lines(arms: number, pen: string): string {
  const half = `calc(50% + ${pen} / 2)`;
  const lengthOf = (both: number): string => ((arms & both) === both ? '100%' : half);
  const [across, along] = [arms & (LEFT | RIGHT), arms & (UP | DOWN)];
  return [
    across && area(`${across === LEFT ? 'left' : 'right'} center`, lengthOf(LEFT | RIGHT), pen),
    along && area(`center ${along === UP ? 'top' : 'bottom'}`, pen, lengthOf(UP | DOWN)),
  ]
    .filter(Boolean)
    .join(', ');
}

/** A quarter of a ring that ends in the middle of the cell, and the rest of the line up or down. */
function roundCorner(arms: number): string {
  const x = arms & RIGHT ? 'right' : 'left';
  const y = arms & DOWN ? 'bottom' : 'top';
  const outer = 'calc(0.5ch + var(--pen) / 2)';
  const inner = 'calc(0.5ch - var(--pen) / 2)';
  const ring = `radial-gradient(circle at ${x} ${y}, transparent ${inner}, currentColor ${inner} ${outer}, transparent ${outer})`;
  const start = 'calc((var(--row) - var(--pen)) / 2)';
  return [
    area(`${x} 0 ${y === 'bottom' ? 'top' : 'bottom'} ${start}`, outer, outer, ring),
    area(`center ${y}`, 'var(--pen)', 'calc(50% - 0.5ch + 1px)'),
  ].join(', ');
}

const DRAWINGS = new Map<string, string>();
const add = (chars: string, draw: (index: number) => string): void => {
  // Each of them is one UTF-16 unit.
  chars.split('').forEach((char, index) => DRAWINGS.set(char, draw(index)));
};

const ARMS = [5, 10, 3, 6, 9, 12, 11, 14, 7, 13, 15, 4, 8, 1, 2];
add('─│┌┐└┘├┤┬┴┼╴╵╶╷', (index) => lines(ARMS[index] ?? 0, 'var(--pen)'));
add('━┃┏┓┗┛┣┫┳┻╋╸╹╺╻', (index) => lines(ARMS[index] ?? 0, 'calc(var(--pen) * 2)'));
add('╭╮╰╯', (index) => roundCorner(ARMS[index + 2] ?? 0));

const eighths = (count: number): string => `${String(count * 12.5)}%`;
add('▁▂▃▄▅▆▇█', (index) => area('center bottom', '100%', eighths(index + 1)));
add('▏▎▍▌▋▊▉', (index) => area('left center', eighths(index + 1), '100%'));
add('▀▔', (index) => area('center top', '100%', eighths(index === 0 ? 4 : 1)));
add('▐▕', (index) => area('right center', eighths(index === 0 ? 4 : 1), '100%'));
add('░▒▓', (index) => {
  const color = `color-mix(in srgb, currentColor ${String(25 * (index + 1))}%, transparent)`;
  return `linear-gradient(${color}, ${color})`;
});

/** They cover a bit of each other, else a small gap could be between them. */
const QUARTER = 'calc(50% + 0.5px)';
const QUARTERS = ['left top', 'right top', 'left bottom', 'right bottom'];
/** One bit for each of the quarters. */
const BLOCKS = [4, 8, 1, 13, 9, 7, 11, 2, 6, 14];
add('▖▗▘▙▚▛▜▝▞▟', (index) =>
  QUARTERS.filter((_, bit) => (BLOCKS[index] ?? 0) & (1 << bit))
    .map((place) => area(place, QUARTER, QUARTER))
    .join(', '),
);

/** The CSS background that shows the character. */
export const drawingOf = (char: string): string | undefined => DRAWINGS.get(char);

/** Many of them side by side are one drawing. */
export const canRepeat = (char: string): boolean => '─━▀▔░▒▓▁▂▃▄▅▆▇█'.includes(char);
