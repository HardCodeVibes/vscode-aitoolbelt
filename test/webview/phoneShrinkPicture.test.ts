// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toBase64, shrinkPicture, sizeFor } from '../../src/webview/phone/shrinkPicture';

const MB = 1024 * 1024;

/** What the browser draws and encodes. Its tests with real pictures need a real browser. */
let steps: string[];
let picture: { width: number; height: number } | undefined;
let sizes: number[];
let canvas: { width: number; height: number };

class FakeImage {
  onload: () => void = () => undefined;
  onerror: () => void = () => undefined;
  naturalWidth = picture?.width ?? 0;
  naturalHeight = picture?.height ?? 0;
  set src(url: string) {
    steps.push(`load ${url}`);
    queueMicrotask(() => {
      (picture ? this.onload : this.onerror)();
    });
  }
  removeAttribute(name: string): void {
    steps.push(`remove ${name}`);
  }
}

beforeEach(() => {
  steps = [];
  sizes = [1000];
  picture = { width: 8064, height: 6048 };
  const context = {
    drawImage: (_image: unknown, ...place: number[]) => steps.push(`draw ${place.join(' ')}`),
    fillRect: () => steps.push('white'),
  };
  canvas = Object.assign(
    { width: 300, height: 150 },
    {
      getContext: () => context,
      toBlob: (done: (blob: Blob | null) => void, type: string, quality?: number) => {
        steps.push(`encode ${type} ${String(quality)}`);
        const size = sizes.shift();
        done(size === undefined ? null : new Blob([new Uint8Array(size)], { type }));
      },
    },
  );
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(document, 'createElement').mockReturnValue(canvas as unknown as HTMLElement);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:1');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    steps.push(`revoke ${url}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const END = ['remove src', 'revoke blob:1'];
const file = (type: string): Blob => new Blob(['x'], { type });

describe('a picture for an agent', () => {
  it.each([
    [8064, 6048, 2000, 1500],
    [3024, 4032, 1500, 2000],
    [800, 600, 800, 600],
    [9000, 1, 2000, 1],
  ])('makes %i x %i to %i x %i', (width, height, toWidth, toHeight) => {
    expect(sizeFor(width, height, 2000)).toEqual({ width: toWidth, height: toHeight });
  });

  it('draws a photo at its small size and gives all memory back', async () => {
    const blob = await shrinkPicture(file('image/jpeg'));
    expect([blob.type, blob.size]).toEqual(['image/jpeg', 1000]);
    expect(steps).toEqual([
      'load blob:1',
      'draw 0 0 2000 1500',
      'white',
      'encode image/jpeg 0.85',
      ...END,
    ]);
    expect(canvas).toMatchObject({ width: 0, height: 0 });
  });

  it('keeps a small PNG, and makes a JPEG of a large one', async () => {
    sizes = [MB];
    expect((await shrinkPicture(file('image/png'))).type).toBe('image/png');
    expect(steps).not.toContain('white');
    sizes = [MB + 1, 1000];
    expect((await shrinkPicture(file('image/png'))).type).toBe('image/jpeg');
  });

  it('tries less quality, then a smaller size, up to 3 MB', async () => {
    sizes = [3 * MB + 1, 3 * MB + 1, 3 * MB];
    expect((await shrinkPicture(file('image/jpeg'))).size).toBe(3 * MB);
    expect(steps.filter((step) => /^(draw|encode)/.test(step))).toEqual([
      'draw 0 0 2000 1500',
      'encode image/jpeg 0.85',
      'draw 0 0 2000 1500',
      'encode image/jpeg 0.6',
      'draw 0 0 1400 1050',
      'encode image/jpeg 0.6',
    ]);
  });

  it.each([
    ['cannot read', () => (picture = undefined)],
    ['has no size for', () => (picture = { width: 0, height: 0 })],
    ['cannot encode', () => (sizes = [])],
  ])('fails for a file that the browser %s', async (_name, prepare) => {
    prepare();
    await expect(shrinkPicture(file('image/heic'))).rejects.toThrow();
    expect(steps.slice(-2)).toEqual(END);
    expect(canvas).toMatchObject({ width: 0, height: 0 });
  });

  it('has no "data:" in its Base64', async () => {
    expect(
      await toBase64(new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' })),
    ).toBe('/9j/');
  });
});
