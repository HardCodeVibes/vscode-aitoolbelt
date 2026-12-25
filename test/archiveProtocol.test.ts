// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  ARCHIVE_STRINGS,
  MAX_PASSWORD_LENGTH,
  MAX_PATHS,
  MAX_PATH_LENGTH,
  MAX_SEARCH_LENGTH,
  READ_ONLY_TEXTS,
  isArchiveMessage,
} from '../src/archives/protocol';

describe('archive protocol', () => {
  it('accepts every message of the view', () => {
    for (const message of [
      { type: 'ready' },
      { type: 'retry' },
      { type: 'password', value: 'secret' },
      { type: 'openFolder', path: '' },
      { type: 'openFolder', path: 'src/lib' },
      { type: 'openFile', path: 'src/main.ts' },
      { type: 'search', text: '' },
      { type: 'extract', paths: [] },
      { type: 'extract', paths: ['a', 'b/c'] },
      { type: 'addFiles' },
      { type: 'addFolder' },
      { type: 'delete', paths: ['a'] },
      { type: 'restore', paths: ['a'] },
      { type: 'setWrite', write: true },
    ]) {
      expect(isArchiveMessage(message), JSON.stringify(message)).toBe(true);
    }
  });

  it('refuses wrong messages', () => {
    for (const message of [
      null,
      undefined,
      'ready',
      [],
      {},
      { type: 'openFile' },
      { type: 'openFile', path: '' },
      { type: 'openFile', path: ['a'] },
      { type: 'toString' },
      { type: 'password' },
      { type: 'password', value: 1 },
      { type: 'openFolder', path: null },
      { type: 'search', text: ['a'] },
      { type: 'extract' },
      { type: 'extract', paths: 'a' },
      { type: 'extract', paths: ['a', 1] },
      { type: 'extract', paths: [''] },
      { type: 'extract', paths: { length: 0 } },
      // An empty list means "all" only for extract.
      { type: 'delete', paths: [] },
      { type: 'restore', paths: [] },
      { type: 'setWrite', write: 'true' },
    ]) {
      expect(isArchiveMessage(message), JSON.stringify(message)).toBe(false);
    }
  });

  it('refuses lists with holes', () => {
    expect(isArchiveMessage({ type: 'extract', paths: new Array<string>(2) })).toBe(false);
  });

  it('limits the length of texts', () => {
    const check = (type: string, key: string, length: number): boolean =>
      isArchiveMessage({ type, [key]: 'x'.repeat(length) });
    for (const [type, key, max] of [
      ['password', 'value', MAX_PASSWORD_LENGTH],
      ['search', 'text', MAX_SEARCH_LENGTH],
      ['openFolder', 'path', MAX_PATH_LENGTH],
      ['openFile', 'path', MAX_PATH_LENGTH],
    ] as const) {
      expect(check(type, key, max)).toBe(true);
      expect(check(type, key, max + 1)).toBe(false);
    }
    const long = 'x'.repeat(MAX_PATH_LENGTH + 1);
    expect(isArchiveMessage({ type: 'delete', paths: ['a', long] })).toBe(false);
  });

  it('limits the number of paths, but allows 100,000', () => {
    const paths = (count: number): string[] => new Array<string>(count).fill('a');
    expect(isArchiveMessage({ type: 'extract', paths: paths(100_000) })).toBe(true);
    expect(isArchiveMessage({ type: 'extract', paths: paths(MAX_PATHS + 1) })).toBe(false);
  });

  it('has each text once, and an own text for every reason', () => {
    expect(new Set(ARCHIVE_STRINGS).size).toBe(ARCHIVE_STRINGS.length);
    const reasons = Object.values(READ_ONLY_TEXTS);
    expect(new Set(reasons).size).toBe(reasons.length);
    for (const text of reasons) {
      expect(ARCHIVE_STRINGS).toContain(text);
    }
  });
});
