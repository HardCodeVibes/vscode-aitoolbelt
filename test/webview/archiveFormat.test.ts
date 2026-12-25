// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  fileIcon,
  formatSize,
  formatTime,
  parentOf,
  visibleText,
} from '../../src/webview/archive/format';

describe('archive texts', () => {
  it('formats sizes', () => {
    const cases: [number | undefined, string][] = [
      [undefined, ''],
      [0, '0 B'],
      [1023, '1023 B'],
      [4310, '4.2 KB'],
      [1024 * 1024 - 1, '1.0 MB'],
      [3 * 1024 ** 3, '3.0 GB'],
      [2048 * 1024 ** 4, '2048.0 TB'],
    ];
    for (const [size, text] of cases) {
      expect(formatSize(size)).toBe(text);
    }
  });

  it('formats times in the local time zone', () => {
    expect(formatTime(new Date(2026, 11, 5, 4, 7).getTime())).toBe('2026-12-05 04:07');
    expect(formatTime(undefined)).toBe('');
    expect(formatTime(Number.MAX_VALUE)).toBe('');
  });

  it('shows control and direction characters', () => {
    expect(visibleText('a\nb\0\x7f')).toBe('a␊b␀␡');
    expect(visibleText('photo\u{202E}gpj.exe')).toBe('photo[U+202E]gpj.exe');
    expect(visibleText('a\u{2028}\u{200B}\x85')).toBe('a[U+2028][U+200B][U+0085]');
    expect(visibleText('a\u{AD}b\u{3164}\u{E0041}')).toBe('a[U+00AD]b[U+3164][U+E0041]');
    expect(visibleText('Grüße 日本 👩\u{200D}💻.txt')).toBe('Grüße 日本 👩\u{200D}💻.txt');
  });

  it('finds the parent folder', () => {
    expect([parentOf('a/b/c'), parentOf('a'), parentOf('/abs')]).toEqual(['a/b', '', '']);
  });

  it('picks an icon', () => {
    const icon = (name: string, extra = {}): string => fileIcon({ name, folder: false, ...extra });
    expect(icon('src', { folder: true })).toBe('folder');
    expect(icon('main.TS')).toBe('file-code');
    expect(icon('constructor')).toBe('file');
    expect(icon('to', { link: '' })).toBe('file-symlink-file');
  });
});
