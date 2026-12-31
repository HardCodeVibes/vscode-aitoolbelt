// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { CSSProperties } from 'react';

import type { ScreenPart } from '../../remote/types';
import { canRepeat, drawingOf } from './terminalBoxes';

/** Colors of terminals, and the cells of their characters. The same in light and dark mode. Pure. */

/** Also in phone.css. */
const BACKGROUND = '#16171b';
const TEXT = '#e4e3df';

/** Readable on the background: at least 4.5:1, only black has less. */
const BASE = [
  ...['#6e717c', '#ff9a92', '#93dba9', '#ffc978', '#8fbaff', '#d2a4ff', '#7fd8e0', '#c9c8c4'],
  ...['#9a9aa3', '#ffb8b2', '#b5ebc5', '#ffdd9f', '#b3d1ff', '#e3c6ff', '#aeeaf0', '#ffffff'],
];

type Rgb = [number, number, number];
const toHex = (parts: number[]): string =>
  `#${parts.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
const toRgb = (color: string): Rgb => {
  const value = parseInt(color.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
};

function paletteColor(index: number): string {
  const base = BASE[index];
  if (base !== undefined) {
    return base;
  }
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10;
    return toHex([gray, gray, gray]);
  }
  const level = (step: number): number => (step === 0 ? 0 : 55 + step * 40);
  const place = index - 16;
  return toHex([Math.floor(place / 36), Math.floor(place / 6) % 6, place % 6].map(level));
}

function lightness(color: string): number {
  const [r, g, b] = toRgb(color).map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [first, second] = [lightness(a), lightness(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const mix = (color: string, other: string, share: number): string => {
  const end = toRgb(other);
  return toHex(toRgb(color).map((value, index) => value + ((end[index] ?? 0) - value) * share));
};

type Color = number | string | undefined;
const colorOf = (color: Color, normal: string): string =>
  color === undefined ? normal : typeof color === 'number' ? paletteColor(color) : color;
/** Programs use a black background for dark areas, so there it is really black. */
const backgroundOf = (color: Color): string =>
  color === 0 ? '#000000' : colorOf(color, BACKGROUND);

/** As the terminals of VS Code: 4.5:1 for text, and half of it for dim text. */
const TEXT_CONTRAST = 4.5;
const DIM_CONTRAST = TEXT_CONTRAST / 2;
const DIM_SHARE = 0.35;

/** Goes to white or black in small steps, until it is readable or there. */
function moveTo(end: string, color: string, background: string, ratio: number): string {
  let next = color;
  for (let step = 1; step <= 10 && contrast(next, background) < ratio; step++) {
    next = mix(color, end, step / 10);
  }
  return next;
}

function findReadable(color: string, background: string, ratio: number): string {
  if (contrast(color, background) >= ratio) {
    return color;
  }
  // Text that is darker than its background gets darker, if that is enough.
  const isDarker = lightness(color) < lightness(background);
  const first = moveTo(isDarker ? '#000000' : '#ffffff', color, background, ratio);
  if (contrast(first, background) >= ratio) {
    return first;
  }
  return moveTo(isDarker ? '#ffffff' : '#000000', color, background, ratio);
}

/** Programs can use very many colors, for example for a picture. */
const MAX_KNOWN = 4096;
const known = new Map<string, string>();

function readable(color: string, background: string, ratio: number): string {
  const key = `${color} ${background} ${String(ratio)}`;
  let found = known.get(key);
  if (found === undefined) {
    found = findReadable(color, background, ratio);
    if (known.size >= MAX_KNOWN) {
      known.clear();
    }
    known.set(key, found);
  }
  return found;
}

/** The colors as the program sent them. */
function sentColors({ fg, bg, style = '' }: ScreenPart): { color: string; background: string } {
  const isInverse = style.includes('v');
  const background = isInverse ? colorOf(fg, TEXT) : backgroundOf(bg);
  const color = isInverse ? backgroundOf(bg) : colorOf(fg, TEXT);
  return { color: style.includes('d') ? mix(color, background, DIM_SHARE) : color, background };
}

/** Frames and blocks are pictures, not text: another color would change them. */
export const drawnColor = (part: ScreenPart): string => sentColors(part).color;

export function partStyle(part: ScreenPart): CSSProperties {
  const { fg, bg, style = '' } = part;
  const hasBackground = bg !== undefined || style.includes('v');
  const isDim = style.includes('d');
  const sent = fg !== undefined || hasBackground || isDim ? sentColors(part) : undefined;
  return {
    ...(sent && {
      color: readable(sent.color, sent.background, isDim ? DIM_CONTRAST : TEXT_CONTRAST),
    }),
    ...(hasBackground && { backgroundColor: sent?.background }),
    ...(style.includes('b') && { fontWeight: 700 }),
    ...(style.includes('i') && { fontStyle: 'italic' }),
    ...(style.includes('u') && { textDecoration: 'underline' }),
  };
}

/** Characters with two cells in Unicode 11, as in the emulator. A test compares both. */
const WIDE =
  // eslint-disable-next-line no-misleading-character-class -- Some wide ranges start with a mark.
  /[\u1100-\u115f\u231a\u231b\u2329\u232a\u23e9-\u23ec\u23f0\u23f3\u25fd\u25fe\u2614\u2615\u2648-\u2653\u267f\u2693\u26a1\u26aa\u26ab\u26bd\u26be\u26c4\u26c5\u26ce\u26d4\u26ea\u26f2\u26f3\u26f5\u26fa\u26fd\u2705\u270a\u270b\u2728\u274c\u274e\u2753-\u2755\u2757\u2795-\u2797\u27b0\u27bf\u2b1b\u2b1c\u2b50\u2b55\u2e80-\u2ffb\u3000-\u3029\u302e-\u303e\u3041-\u3096\u309b-\u31ba\u31c0-\u31e3\u31f0-\u3247\u3250-\u4dbf\u4e00-\ua4c6\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6b\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{16fe3}\u{17000}-\u{187f7}\u{18800}-\u{18af2}\u{1b000}-\u{1b11e}\u{1b150}-\u{1b152}\u{1b164}-\u{1b2fb}\u{1f004}\u{1f0cf}\u{1f18e}\u{1f191}-\u{1f19a}\u{1f200}-\u{1f320}\u{1f32d}-\u{1f335}\u{1f337}-\u{1f37c}\u{1f37e}-\u{1f393}\u{1f3a0}-\u{1f3ca}\u{1f3cf}-\u{1f3d3}\u{1f3e0}-\u{1f3f0}\u{1f3f4}\u{1f3f8}-\u{1f43e}\u{1f440}\u{1f442}-\u{1f4fc}\u{1f4ff}-\u{1f53d}\u{1f54b}-\u{1f54e}\u{1f550}-\u{1f567}\u{1f57a}\u{1f595}\u{1f596}\u{1f5a4}\u{1f5fb}-\u{1f64f}\u{1f680}-\u{1f6c5}\u{1f6cc}\u{1f6d0}-\u{1f6d2}\u{1f6d5}\u{1f6eb}\u{1f6ec}\u{1f6f4}-\u{1f6fa}\u{1f7e0}-\u{1f7eb}\u{1f90d}-\u{1f971}\u{1f973}-\u{1f976}\u{1f97a}-\u{1f9a2}\u{1f9a5}-\u{1f9aa}\u{1f9ae}-\u{1f9ca}\u{1f9cd}-\u{1f9ff}\u{1fa70}-\u{1fa73}\u{1fa78}-\u{1fa7a}\u{1fa80}-\u{1fa82}\u{1fa90}-\u{1fa95}\u{20000}-\u{3fffd}]/u;
export const isWide = (char: string): boolean => WIDE.test(char);

/** They belong to the character before them. */
const JOINED = /[\p{Mn}\p{Me}\p{Cf}]/u;
/** What our font has. All other characters come from a font of the phone, with an unknown width. */
const PLAIN = /[ -~\u00a0-\u00ac\u00ae-\u00ff\u2013\u2014\u2018-\u201a\u201c-\u201e\u2022\u2026]/;
const NOT_PLAIN = new RegExp(`[^${PLAIN.source.slice(1)}`, 'u');
/** Phones show some of them as a colored picture, if nothing asks for text. */
const PICTURE = /\p{Extended_Pictographic}/u;
const AS_TEXT = '\ufe0e';
const AS_PICTURE = '\ufe0f';

/** One character, or many of the same drawing, in a box with the width of its cells. */
export interface Cell {
  text: string;
  width: number;
  /** CSS background in place of the glyph. */
  drawing?: string;
}

/** Texts and boxes, so each line keeps its grid. */
export function cellsOf(text: string): (string | Cell)[] {
  if (!NOT_PLAIN.test(text)) {
    return [text];
  }
  const cells: (string | Cell)[] = [];
  for (const char of text) {
    const last = cells.at(-1);
    const isPlain = PLAIN.test(char);
    const drawing = drawingOf(char);
    if (typeof last === 'string' && (isPlain || JOINED.test(char))) {
      cells[cells.length - 1] = last + char;
    } else if (typeof last === 'object' && JOINED.test(char)) {
      last.text += char;
    } else if (typeof last === 'object' && canRepeat(char) && last.drawing === drawing) {
      last.text += char;
      last.width++;
    } else if (isPlain) {
      cells.push(char);
    } else {
      cells.push({
        text: char,
        width: isWide(char) ? 2 : 1,
        ...(drawing !== undefined && { drawing }),
      });
    }
  }
  for (const cell of cells) {
    if (typeof cell === 'object' && cell.width === 1 && !cell.text.endsWith(AS_PICTURE)) {
      cell.text += PICTURE.test(cell.text) ? AS_TEXT : '';
    }
  }
  return cells;
}
