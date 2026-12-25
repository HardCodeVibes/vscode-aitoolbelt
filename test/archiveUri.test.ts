// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { archiveId, archiveUriOf, entryAddress, entryOf } from '../src/archives/archiveUri';
import { FakeUri } from './helpers/fakeUri';

describe('archive ID', () => {
  it('goes there and back', () => {
    for (const uri of ['file:///a/ü b.zip', 'file:///a/%23%3F.zip', '\u{FEFF}x:y', 'x']) {
      expect(archiveUriOf(archiveId(uri))).toBe(uri);
    }
    expect(archiveId('file')).toBe('66696c65');
  });

  it('accepts upper case, because VS Code does not see a difference', () => {
    expect(archiveUriOf(archiveId('file:///ü').toUpperCase())).toBe('file:///ü');
  });

  it('refuses everything else', () => {
    // No hex, half a byte, and no UTF-8.
    for (const id of ['', 'zz', 'a', '666', '66 6', 'ff', 'c3', '66\n']) {
      expect(archiveUriOf(id), id).toBeUndefined();
    }
  });
});

describe('address of an entry', () => {
  const authority = archiveId('file:///a.zip');

  /** Through the text form, and through the "normalizePath" that VS Code runs for each editor. */
  function roundTrip(entry: string): string | undefined {
    const address = entryAddress(entry);
    if (address === undefined) {
      return undefined;
    }
    const uri = FakeUri.parse(
      new FakeUri({ scheme: 'aitoolbelt-archive', authority, ...address }).toString(),
    );
    return entryOf(uri.with({ path: path.posix.normalize(uri.path) }));
  }

  it('keeps every name', () => {
    for (const entry of [
      'src/main.ts',
      'a#b?c%20d%.txt',
      ' leading and trailing ',
      'Größe/日本語 😀.md',
      'back\\slash\\x.txt',
      '/etc/passwd',
      '/a',
      '...',
      'a:b',
      'c:/x',
      'd/C:/x',
      '__proto__',
      '',
    ]) {
      expect(roundTrip(entry), entry).toBe(entry);
    }
  });

  it('gives "etc/x" and "/etc/x" different addresses', () => {
    expect(entryAddress('etc/x')).not.toEqual(entryAddress('/etc/x'));
  });

  it('has no address for names that VS Code would change', () => {
    for (const entry of ['..', '../x', 'a/../../x', '/../x', 'a/./b', 'a//b', 'C:/x', '/C:/x']) {
      expect(entryAddress(entry), entry).toBeUndefined();
    }
  });

  it('refuses addresses that are not ours', () => {
    for (const uri of [
      { path: '/../x', query: '' },
      { path: '/a/../b', query: '' },
      { path: '//etc/x', query: '' },
      { path: 'x', query: '' },
      { path: '/x', query: 'other' },
    ]) {
      expect(entryOf(uri), JSON.stringify(uri)).toBeUndefined();
    }
    expect(entryOf({ path: '', query: '' })).toBe('');
    expect(entryOf({ path: '/src/', query: '' })).toBe('src');
  });
});
