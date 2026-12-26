// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { linkKind } from '../src/boards/linkKind';
import { cleanFileName, freeName, relativeLink } from '../src/boards/links';

describe('linkKind', () => {
  it.each(['http://a.b/c', 'https://a.b/c?d#e', 'mailto:sam@example.org'])(
    'opens %s in the browser',
    (url) => {
      expect(linkKind(url)).toEqual({ kind: 'web', url });
    },
  );

  it.each([
    ['images/a.png', 'images/a.png'],
    ['../my%20file.md#top', '../my file.md'],
    ['a.md?x=1', 'a.md'],
    ['a%23b.md', 'a#b.md'],
    ['100%25.md', '100%.md'],
    // Decoded once, like a browser: the path check comes later.
    ['%2e%2e%2fa.md', '../a.md'],
  ])('reads %s as a file', (href, file) => {
    expect(linkKind(href)).toEqual({ kind: 'file', path: file });
  });

  it.each([
    'javascript:x',
    'JavaScript:x',
    'file:///x',
    'command:x',
    '//host/x',
    '%2F%2Fhost/x',
    '/etc/passwd',
    '%2Fetc/passwd',
    'C:\\x',
    'C:/x',
    'C%3A/x',
    'c%3a%5cx',
    '..\\x',
    '..%5Cx',
    'a%00.png',
    'a\0.png',
    'java\nscript:x',
    'a%zz',
    'https://sam:secret@a.b/',
    'https://a.b\\@c.d',
    'mailto:',
    '',
    '#top',
    '?x',
  ])('refuses %j', (href) => {
    expect(linkKind(href)).toEqual({ kind: 'refused' });
  });
});

describe('relativeLink', () => {
  it('uses "/" on all systems', () => {
    expect(relativeLink('/w/boards/a.ai-board', '/w/src/x.ts', path.posix)).toBe('../src/x.ts');
    expect(relativeLink('C:\\w\\boards\\a.ai-board', 'C:\\w\\src\\x.ts', path.win32)).toBe(
      '../src/x.ts',
    );
  });

  it('encodes everything that ends a link in Markdown or has a meaning in an address', () => {
    const name = 'a (1) #2?%20 ü:b.png';
    const link = relativeLink('/w/a.ai-board', '/w/' + name, path.posix);
    expect(link).toMatch(/^[\w%.-]+$/);
    expect(linkKind(link)).toEqual({ kind: 'file', path: name });
  });

  it('gives no usable link to another drive', () => {
    const link = relativeLink('C:\\w\\a.ai-board', 'D:\\x.png', path.win32);
    expect(linkKind(link)).toEqual({ kind: 'refused' });
  });
});

describe('freeName', () => {
  it('counts up', () => {
    const taken = new Set(['a.png', 'a-2.png', 'b']);
    const isTaken = (name: string): boolean => taken.has(name);
    expect(freeName('c.png', isTaken)).toBe('c.png');
    expect(freeName('a.png', isTaken)).toBe('a-3.png');
    expect(freeName('b', isTaken)).toBe('b-2');
  });

  it('keeps the limit and the ending', () => {
    const long = 'x'.repeat(96) + '.png';
    const name = freeName(long, (other) => other === long);
    expect(name).toBe('x'.repeat(94) + '-2.png');
  });
});

describe('cleanFileName', () => {
  it.each([
    ['a.png', 'a.png'],
    ['../../a.png', 'a.png'],
    ['C:\\Users\\sam\\a.png', 'a.png'],
    ['a\u{202e}gnp\n.exe\0', 'agnp.exe'],
    ['a:b*c?.png', 'a-b-c-.png'],
    ['..', 'file'],
    ['', 'file'],
    ['x/', 'file'],
    ['\u{200b}', 'file'],
    ['.env', 'env'],
    ['a.png. .', 'a.png'],
    ['con', '_con'],
    ['NUL.txt', '_NUL.txt'],
    ['com1.tar.gz', '_com1.tar.gz'],
  ])('%j becomes %j', (name, clean) => {
    expect(cleanFileName(name)).toBe(clean);
  });

  it('cuts long names and keeps the ending', () => {
    expect(cleanFileName('x'.repeat(300) + '.png')).toBe('x'.repeat(96) + '.png');
    expect(cleanFileName('a.' + 'x'.repeat(300))).toHaveLength(100);
    expect(cleanFileName('con' + ' '.repeat(200) + 'x.png')).toBe('con x.png');
  });

  it('keeps names short enough for file systems that count bytes', () => {
    const name = cleanFileName('😀'.repeat(150) + '.png');
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(220);
    expect(name).toMatch(/^(😀)+\.png$/u);
  });
});
