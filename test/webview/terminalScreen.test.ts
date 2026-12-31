// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { Unicode11Addon } from '@xterm/addon-unicode11';
import { describe, expect, it } from 'vitest';

import { cellsOf, drawnColor, isWide, partStyle } from '../../src/webview/phone/terminalLook';
import { isEmptyScreen, joinScreen } from '../../src/webview/phone/terminalScreen';
import { screenOf } from './phoneFakes';

const BACKGROUND = '#16171b';

function lightness(color: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((at) => parseInt(color.slice(at, at + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [dark = 0, light = 0] = [lightness(a), lightness(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

describe('joinScreen', () => {
  const old = joinScreen(undefined, screenOf('v-1', ['a', 'b', 'c', 'd']));

  it('joins updates', () => {
    const next = joinScreen(old, {
      ...screenOf('v-2', []),
      first: 1,
      end: 6,
      lines: [
        { index: 2, parts: [{ text: 'C' }] },
        { index: 4, parts: [{ text: 'e' }] },
        { index: 5, parts: [] },
      ],
      isWhole: false,
      isCut: true,
    });
    expect(next).toMatchObject({ version: 'v-2', cols: 80, first: 1, isCut: true });
    expect(next.lines.map((parts) => parts.map(({ text }) => text).join(''))).toEqual([
      'b',
      'C',
      'd',
      'e',
      '',
    ]);
    // The same objects, so React does not draw them again.
    expect(next.lines[0]).toBe(old.lines[1]);
    expect(next.lines[2]).toBe(old.lines[3]);
  });

  it('replaces all lines with a whole screen, also with the same numbers', () => {
    const next = joinScreen(old, screenOf('w-1', ['x', 'y']));
    expect(next.lines).toEqual([[{ text: 'x' }], [{ text: 'y' }]]);
    expect(next.first).toBe(0);
  });

  it('gets shorter', () => {
    const next = joinScreen(old, { ...screenOf('v-2', []), end: 2, isWhole: false });
    expect(next.lines).toEqual([[{ text: 'a' }], [{ text: 'b' }]]);
    expect(next.lines[0]).toBe(old.lines[0]);
  });

  it('is the same object without a change', () => {
    const same = { ...screenOf('v-1', []), end: 4, isWhole: false };
    expect(joinScreen(old, same)).toBe(old);
    // The warning can change without a new line.
    expect(joinScreen(old, { ...same, canBeWrong: true }).canBeWrong).toBe(true);
  });

  it('knows an empty screen', () => {
    expect(isEmptyScreen(joinScreen(undefined, screenOf('v-1', [[], []])))).toBe(true);
    expect(isEmptyScreen(old)).toBe(false);
  });
});

describe('colors', () => {
  const colorOf = (fg: number | string | undefined, more = {}) =>
    String(partStyle({ text: 'x', ...(fg !== undefined && { fg }), ...more }).color);

  it('has readable base colors, and black is visible', () => {
    for (let index = 1; index < 16; index++) {
      expect(contrast(colorOf(index), BACKGROUND), String(index)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(colorOf(0), BACKGROUND)).toBeGreaterThan(3);
  });

  it('has the usual colors from 16 on, and takes others as they are', () => {
    const shown = [16, 21, 67, 196, 231, 232, 255].map(
      (bg) => partStyle({ text: 'x', bg }).backgroundColor,
    );
    expect(shown).toEqual([
      '#000000',
      '#0000ff',
      '#5f87af',
      '#ff0000',
      '#ffffff',
      '#080808',
      '#eeeeee',
    ]);
    expect(colorOf('#010203', { bg: '#ffffff' })).toBe('#010203');
    expect(colorOf('#d77757')).toBe('#d77757');
    expect(colorOf(67)).toBe('#5f87af');
  });

  it('makes text readable, as VS Code does', () => {
    // [text, background]: a light theme, a dark blue, our own backgrounds, one in the middle.
    const pairs: [number | string, number | string | undefined][] = [
      ['#000000', undefined],
      ['#010203', undefined],
      [16, undefined],
      [21, undefined],
      ['#333333', '#16171b'],
      ['#ffffff', '#f0f0f0'],
      ['#ffff00', 15],
      ['#777777', '#808080'],
      [240, 232],
    ];
    for (const [fg, bg] of pairs) {
      const style = partStyle({ text: 'x', fg, ...(bg !== undefined && { bg }) });
      const value = contrast(String(style.color), String(style.backgroundColor ?? BACKGROUND));
      expect(value, `${String(fg)} on ${String(bg)}`).toBeGreaterThanOrEqual(4.5);
      const other = partStyle({
        text: 'x',
        fg: bg ?? BACKGROUND,
        bg: fg,
        style: 'v',
      });
      expect(
        contrast(String(other.color), String(other.backgroundColor)),
        `inverse ${String(fg)} on ${String(bg)}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
    // It stays blue, and gets not much lighter than needed.
    const [, r = 0, g = 0, b = 0] = (/^#(..)(..)(..)$/.exec(colorOf(21)) ?? []).map((part) =>
      parseInt(part, 16),
    );
    expect(b).toBeGreaterThan(Math.max(r, g));
    expect(contrast(colorOf(21), BACKGROUND)).toBeLessThan(6);
  });

  it('keeps dim text weaker, but visible', () => {
    const dim = contrast(colorOf('#101010', { style: 'd' }), BACKGROUND);
    expect(dim).toBeGreaterThanOrEqual(2.25);
    expect(dim).toBeLessThan(4.5);
    // Not touched: weaker than 4.5, but still easy to see.
    expect(colorOf(8, { style: 'd' })).toBe('#6c6c73');
  });

  it('gives drawn frames and blocks the color of the program', () => {
    expect(drawnColor({ text: '█', fg: '#010203' })).toBe('#010203');
    expect(drawnColor({ text: '█', fg: 15, bg: '#f0f0f0' })).toBe('#ffffff');
    expect(drawnColor({ text: '█', fg: 1, bg: 0, style: 'v' })).toBe('#000000');
  });

  it('keeps base colors readable on each base background', () => {
    for (let fg = 0; fg < 16; fg++) {
      for (let bg = 0; bg < 16; bg++) {
        const style = partStyle({ text: 'x', fg, bg });
        const value = contrast(String(style.color), String(style.backgroundColor));
        expect(value, `${String(fg)} on ${String(bg)}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    const badge = partStyle({ text: 'x', bg: '#f0f0f0' });
    expect(contrast(String(badge.color), '#f0f0f0')).toBeGreaterThanOrEqual(4.5);
  });

  it('knows the styles', () => {
    expect(partStyle({ text: 'x' })).toEqual({});
    expect(partStyle({ text: 'x', style: 'biu' })).toEqual({
      fontWeight: 700,
      fontStyle: 'italic',
      textDecoration: 'underline',
    });
    const inverse = partStyle({ text: 'x', style: 'v' });
    expect(inverse).toEqual({ color: BACKGROUND, backgroundColor: '#e4e3df' });
    const dim = partStyle({ text: 'x', style: 'd' });
    expect(contrast(String(dim.color), BACKGROUND)).toBeGreaterThanOrEqual(4.5);
    expect(dim.color).not.toBe('#e4e3df');
  });
});

describe('cells', () => {
  it('keeps plain text in one piece', () => {
    expect(cellsOf('npm test -- "é"')).toEqual(['npm test -- "é"']);
  });

  it('gives each character that the font does not have its own cells', () => {
    expect(cellsOf('a ❯ 日本 b')).toEqual([
      'a ',
      { text: '❯', width: 1 },
      ' ',
      { text: '日', width: 2 },
      { text: '本', width: 2 },
      ' b',
    ]);
  });

  it('keeps marks and joiners with their character, as the terminal does', () => {
    expect(cellsOf('e\u0301👩\u200d💻⚠\ufe0f')).toEqual([
      'e\u0301',
      { text: '👩\u200d', width: 2 },
      { text: '💻', width: 2 },
      { text: '⚠\ufe0f', width: 1 },
    ]);
  });

  it('asks for text and not for a picture, when the terminal has one cell', () => {
    expect(cellsOf('⏺')).toEqual([{ text: '⏺\ufe0e', width: 1 }]);
  });

  it('draws lines and blocks itself, a long line in one piece', () => {
    const cells = cellsOf('╭───╮█▌') as { text: string; width: number; drawing?: string }[];
    expect(cells.map(({ text, width }) => [text, width])).toEqual([
      ['╭', 1],
      ['───', 3],
      ['╮', 1],
      ['█', 1],
      ['▌', 1],
    ]);
    expect(cells.every(({ drawing }) => drawing?.includes('gradient'))).toBe(true);
  });

  it('knows the same wide characters as the emulator', () => {
    let widthOf: (code: number) => number = () => 0;
    new Unicode11Addon().activate({
      unicode: {
        register: (provider: { wcwidth(code: number): number }) => {
          widthOf = (code) => provider.wcwidth(code);
        },
      },
    } as Parameters<Unicode11Addon['activate']>[0]);
    const wrong: string[] = [];
    for (let code = 32; code < 0x40000; code++) {
      const char = String.fromCodePoint(code);
      // No program writes characters that do not exist.
      if (!/[\p{Cn}\p{Cs}]/u.test(char) && isWide(char) !== (widthOf(code) === 2)) {
        wrong.push(code.toString(16));
      }
    }
    expect(wrong).toEqual([]);
  });
});
