// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { buildZip, decodePng, figmaPath, fileBaseName } from '../src/mockups/exportFiles';
import { MAX_EXPORT_BYTES } from '../src/mockups/protocol';
import type { MockupDesign } from '../src/mockups/sets';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString('base64');
const size = { width: 390, height: 844 };

function design(id: string, title: string): MockupDesign {
  return {
    id,
    title,
    path: `/workspace/.aitools/mockups/${id}.html`,
    device: 'smartphone',
    size,
    html: `<p>${id}</p>`,
    revision: 1,
    open: true,
    chosen: false,
    comment: '',
    dirty: false,
  };
}

describe('fileBaseName', () => {
  it.each([
    ['Login, variant A', 'login-variant-a'],
    ['a/b:c', 'a-b-c'],
    ['CON', 'con-design'],
    ['com1', 'com1-design'],
    ['日本', '日本'],
    ['...', 'design'],
    ['x'.repeat(100), 'x'.repeat(60)],
  ])('%s -> %s', (title, name) => {
    expect(fileBaseName(title)).toBe(name);
  });
});

describe('decodePng', () => {
  it('accepts only PNG data up to 50 MB', () => {
    expect(decodePng(PNG)).toHaveLength(10);
    expect(decodePng('not base64!')).toBeUndefined();
    expect(decodePng(Buffer.from('<svg/>').toString('base64'))).toBeUndefined();
    const big = Buffer.alloc(MAX_EXPORT_BYTES + 1);
    big.set(Buffer.from(PNG, 'base64'));
    expect(decodePng(big.toString('base64'))).toBeUndefined();
  });
});

it('figmaPath is next to the mockup', () => {
  expect(figmaPath('/workspace/.aitools/mockups/a.HTML', '1f')).toBe(
    '/workspace/.aitools/mockups/a.1f.figma.html',
  );
});

describe('buildZip', () => {
  it('has all files of all designs, also with equal titles', () => {
    const { zip, missing } = buildZip(
      [design('a', 'Login'), design('b', 'login'), design('c', 'Login 2')],
      [
        { id: 'a', size, png: PNG, svg: '<svg/>' },
        { id: 'b', size, svg: '<svg/>' },
        { id: 'x', size, svg: '<svg/>' },
      ],
    );
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual([
      'designs.json',
      'login-2-2.html',
      'login-2.html',
      'login-2.svg',
      'login.html',
      'login.png',
      'login.svg',
    ]);
    expect(missing).toEqual(['login-2.png', 'login-2-2.png', 'login-2-2.svg']);
    const read = (name: string): string => strFromU8(files[name] ?? new Uint8Array());
    expect(read('login-2.html')).toBe('<p>b</p>');
    const list = JSON.parse(read('designs.json')) as { designs: unknown[] };
    expect(list.designs[0]).toEqual({
      title: 'Login',
      device: 'smartphone',
      width: 390,
      height: 844,
      files: ['login.html', 'login.png', 'login.svg'],
    });
    expect(list.designs[1]).toMatchObject({
      files: ['login-2.html', 'login-2.svg'],
      missing: ['png'],
    });
  });
});
