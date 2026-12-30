// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS } from '../../src/boards/types';
import {
  blockKeys,
  headingIds,
  hideComments,
  splitFrontMatter,
} from '../../src/webview/phone/markdownText';
import { Pictures } from '../../src/webview/phone/pictures';

describe('splitFrontMatter', () => {
  it.each([
    ['---\nname: a\n---\n# T', { yaml: 'name: a', body: '# T' }],
    ['---\r\nname: a\r\nb: 1\r\n---\r\n# T', { yaml: 'name: a\r\nb: 1', body: '# T' }],
    ['---\nname: a\n---', { yaml: 'name: a', body: '' }],
    ['# T\n---\n', { body: '# T\n---\n' }],
    ['---\nno end', { body: '---\nno end' }],
    ['', { body: '' }],
  ])('%j', (text, parts) => {
    expect(splitFrontMatter(text)).toEqual(parts);
  });
});

describe('headingIds', () => {
  it('makes the ids of GitHub, each one once', () => {
    const heading = (value: string, properties = {}) => ({
      type: 'element' as const,
      tagName: 'h2',
      properties,
      children: [{ type: 'text' as const, value }],
    });
    const texts = ['Next Steps!', 'Next Steps!', 'Über uns', 'A & B', 'snake_case'];
    const tree = {
      type: 'root' as const,
      children: [...texts.map((text) => heading(text)), heading('Own', { id: 'own' })],
    };
    headingIds()(tree);
    expect(tree.children.map(({ properties }) => (properties as { id?: string }).id)).toEqual([
      'md-next-steps',
      'md-next-steps-1',
      'md-über-uns',
      'md-a--b',
      'md-snake_case',
      'own',
    ]);
  });
});

describe('hideComments', () => {
  it('takes away only the comments', () => {
    const html = (value: string) => ({ type: 'html' as const, value });
    const tree = {
      type: 'root' as const,
      children: [
        html('<!-- a -->'),
        html('<!-- a --><b>x</b><!-- b -->'),
        { type: 'paragraph' as const, children: [html('<!-- c -->'), html('<i>')] },
      ],
    };
    hideComments()(tree);
    expect(tree).toEqual({
      type: 'root',
      children: [html('<b>x</b>'), { type: 'paragraph', children: [html('<i>')] }],
    });
  });
});

describe('blockKeys', () => {
  const blocks = (text: string) => text.split(' ').map((source) => ({ tag: 'p', source }));

  it.each([
    ['added at the end', 'a b', 'a b c', [0, 1, null]],
    ['added at the start', 'a b', 'x y a b', [null, null, 0, 1]],
    ['added in the middle', 'a b', 'a x b', [0, null, 1]],
    ['removed', 'a b c', 'a c', [0, 2]],
    ['changed', 'a b c', 'a x c', [0, 1, 2]],
    ['the same text twice', 'a a', 'a a a', [0, 1, null]],
  ])('%s', (_name, before, after, places) => {
    const old = blockKeys([], blocks(before));
    const now = blockKeys(old, blocks(after)).map(({ key }) => key);
    const oldKeys = old.map(({ key }) => key);
    expect(new Set(now).size).toBe(now.length);
    expect(now.map((key) => (oldKeys.includes(key) ? oldKeys.indexOf(key) : null))).toEqual(places);
  });

  it('does not use the key again for another kind of block', () => {
    const old = blockKeys([], [{ tag: 'p', source: 'a' }]);
    const [now] = blockKeys(old, [{ tag: 'h1', source: '# a' }]);
    expect(now?.key).not.toBe(old[0]?.key);
  });
});

describe('Pictures', () => {
  let made: Blob[];
  const revoked = vi.fn<(url: string) => void>();

  beforeEach(() => {
    made = [];
    revoked.mockReset();
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      made.push(blob as Blob);
      return `blob:${made.length}`;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoked);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads each one once, one after the other', async () => {
    let running = 0;
    let most = 0;
    const load = vi.fn(async (src: string) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      return new Blob([src]);
    });
    const pictures = new Pictures(load);
    const urls = await Promise.all(['a', 'b', 'a'].map((src) => pictures.get(src)));
    expect(urls).toEqual(['blob:1', 'blob:2', 'blob:1']);
    expect(load.mock.calls).toEqual([['a'], ['b']]);
    expect(most).toBe(1);
  });

  it('stops at the number of pictures', async () => {
    const load = vi.fn(() => Promise.resolve(new Blob(['x'])));
    const pictures = new Pictures(load);
    const all = Array.from({ length: LIMITS.images + 1 }, (_item, index) => String(index));
    const urls = await Promise.all(all.map((src) => pictures.get(src)));
    expect(urls.filter((url) => url === undefined)).toHaveLength(1);
    expect(urls.at(-1)).toBeUndefined();
    expect(await pictures.get('0')).toBe('blob:1');
    expect(load).toHaveBeenCalledTimes(LIMITS.images);
  });

  it('stops at the size of all pictures', async () => {
    const largest = new Blob([new Uint8Array(LIMITS.imageBytes)]);
    const load = vi.fn(() => Promise.resolve(largest));
    const pictures = new Pictures(load);
    const fitting = LIMITS.imagesBytes / LIMITS.imageBytes;
    const all = Array.from({ length: fitting + 3 }, (_item, index) => String(index));
    const urls = await Promise.all(all.map((src) => pictures.get(src)));
    expect(urls.map((url) => url !== undefined)).toEqual(all.map((_item, i) => i < fitting));
    // The one that does not fit is loaded, the others are not.
    expect(load).toHaveBeenCalledTimes(fitting + 1);
  });

  it('loads a failed one again only when asked to', async () => {
    const load = vi
      .fn<(src: string) => Promise<Blob>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(() => Promise.resolve(new Blob(['x'])));
    const pictures = new Pictures(load);
    expect(await pictures.get('a')).toBeUndefined();
    expect(await pictures.get('a')).toBeUndefined();
    expect(await pictures.get('b')).toBe('blob:1');
    pictures.retry();
    expect(await pictures.get('a')).toBe('blob:2');
    expect(await pictures.get('b')).toBe('blob:1');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('does not wait for a dead request after a new connection', async () => {
    const load = vi
      .fn<(src: string) => Promise<Blob>>()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockImplementation(() => Promise.resolve(new Blob(['x'])));
    const pictures = new Pictures(load);
    void pictures.get('a');
    void pictures.get('b');
    await new Promise((resolve) => setTimeout(resolve, 1));
    pictures.retry();
    expect(await pictures.get('a')).toBe('blob:1');
    expect(await pictures.get('b')).toBe('blob:2');
    expect(load.mock.calls).toEqual([['a'], ['a'], ['b']]);
  });

  it('gives all addresses back at the end, also of a late answer', async () => {
    let finish: (blob: Blob) => void = () => undefined;
    const pictures = new Pictures((src) =>
      src === 'a'
        ? Promise.resolve(new Blob(['x']))
        : new Promise((resolve) => {
            finish = resolve;
          }),
    );
    await pictures.get('a');
    const late = pictures.get('b');
    await new Promise((resolve) => setTimeout(resolve, 1));
    pictures.dispose();
    finish(new Blob(['x']));
    expect(await late).toBeUndefined();
    expect(revoked.mock.calls).toEqual([['blob:1']]);
    expect(made).toHaveLength(1);
  });
});
