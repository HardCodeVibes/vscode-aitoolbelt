// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { entryNameProblem, linkIsInside, normalizeEntryPath } from '../src/archives/safePaths';

describe('normalizeEntryPath', () => {
  it.each([
    ['./a/b', 'a/b'],
    ['a/b/', 'a/b'],
    ['.', ''],
    ['a//b', 'a/b'],
    ['a/./b', 'a/b'],
    // These must stay visible, so that entryNameProblem can refuse them.
    ['/etc/x', '/etc/x'],
    ['a/../../x', 'a/../../x'],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeEntryPath(raw)).toBe(expected);
  });
});

const PLATFORMS = ['win32', 'darwin', 'linux'] as const;

describe('entryNameProblem', () => {
  describe.each(PLATFORMS)('on %s', (platform) => {
    it.each(['../x', 'a/../../x', '/etc/x', '..', 'a/..'])('%s is outside', (path) => {
      expect(entryNameProblem(path, platform)).toBe('outside');
    });

    it.each(['a/b.txt', '.gitignore', 'a..b/c', '...x', 'console.log', 'com10'])(
      '%s is fine',
      (path) => {
        expect(entryNameProblem(path, platform)).toBeUndefined();
      },
    );

    it.each(['', 'a//b', './a', 'a/', 'a\0b'])('%j is not a valid name', (path) => {
      expect(entryNameProblem(path, platform)).toBe('invalidName');
    });
  });

  it.each(['C:/x', 'c:', 'Z:/a/b'])('%s is outside on win32', (path) => {
    expect(entryNameProblem(path, 'win32')).toBe('outside');
  });

  it.each([
    'a:b',
    'd/a:b',
    'con',
    'd/CON/x',
    'NUL.txt',
    'nul .tar.gz',
    'aux',
    'prn',
    'com1',
    'lpt9.log',
    'com¹',
    'CONIN$',
    'conout$',
    'a.',
    'a ',
    'd./x',
    '...',
    'a\\b',
    '..\\..\\x',
    'a\x01b',
    'a\nb',
    'a*b',
    'a?b',
    'a<b',
    'a>b',
    'a|b',
    'a"b',
  ])('%j is not a valid name on win32', (path) => {
    expect(entryNameProblem(path, 'win32')).toBe('invalidName');
  });

  it.each(['a:b', 'con', 'NUL.txt', 'a.', 'a ', 'a\\b', 'a\x01b', 'C:/x'])(
    '%j is fine on linux',
    (path) => {
      expect(entryNameProblem(path, 'linux')).toBeUndefined();
    },
  );
});

describe('linkIsInside', () => {
  it.each([
    ['d/l', '../a.txt'],
    ['d/l', '..'],
    ['l', 'a.txt'],
    ['l', './d/a.txt'],
    ['a/b/l', '../../c/d'],
    ['./d/l', '../a.txt'],
  ])('%s -> %s stays inside', (linkPath, target) => {
    expect(linkIsInside(linkPath, target)).toBe(true);
  });

  it.each([
    ['l', '../a.txt'],
    ['l', '..'],
    ['d/l', '../../a'],
    ['l', '/etc/passwd'],
    ['d/l', '//server/share'],
    ['l', 'C:/Windows'],
    ['l', 'c:x'],
    ['l', '\\\\server\\share'],
    ['d/l', '..\\..\\x'],
    ['l', ''],
    ['l', 'a\0b'],
    // "d/up" can be a link itself, so ".." after a name can leave the folder.
    ['e', 'd/up/..'],
    ['d/l', 'x/../a'],
    // Windows removes dots and spaces at the end of a name.
    ['l', '.. /x'],
    ['l', '.../x'],
    ['../l', 'a'],
    ['/l', 'a'],
  ])('%s -> %j is not inside', (linkPath, target) => {
    expect(linkIsInside(linkPath, target)).toBe(false);
  });
});
