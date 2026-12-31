// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { decodeImage } from '../src/images/base64';
import { imageName, imageTypeOf, isImageName, MAX_IMAGE_BYTES } from '../src/images/format';
import { saveImage } from '../src/images/saveImage';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const OTHERS = {
  gif: Buffer.from('GIF89a...'),
  svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  html: Buffer.from('<!DOCTYPE html><script>alert(1)</script>'),
  webp: Buffer.from('RIFF\0\0\0\0WEBPVP8 '),
  cut: PNG.subarray(0, 7),
  empty: Buffer.alloc(0),
};

describe('type and name', () => {
  it('knows PNG and JPEG by their first bytes, and nothing else', () => {
    expect(imageTypeOf(PNG)).toBe('png');
    expect(imageTypeOf(JPEG)).toBe('jpeg');
    for (const [name, data] of Object.entries(OTHERS)) {
      expect(imageTypeOf(data), name).toBeUndefined();
    }
  });

  it('makes names that it knows again', () => {
    const name = imageName(new Date(2026, 11, 30, 3, 5, 9), 'jpeg', '1a2b3c4d');
    expect(name).toBe('20261230-030509-1a2b3c4d.jpg');
    expect(imageName(new Date(2026, 0, 1), 'png', '00000000')).toBe('20260101-000000-00000000.png');
    expect(isImageName(name)).toBe(true);
    for (const other of ['photo.jpg', `my-${name}`, `${name}.png`, `../${name}`, `${name}\n`]) {
      expect(isImageName(other), other).toBe(false);
    }
  });
});

describe('Base64', () => {
  it('gives the bytes of a picture', () => {
    expect(decodeImage(PNG.toString('base64'), PNG.length)).toEqual(PNG);
    expect(decodeImage(JPEG.toString('base64'), JPEG.length)).toEqual(JPEG);
  });

  it('refuses wrong Base64, other files and pictures that are too big', () => {
    const text = PNG.toString('base64');
    for (const wrong of [
      '',
      `${text} `,
      `${text}\n`,
      `!${text}`,
      text.slice(0, -1),
      `data:image/png;base64,${text}`,
      ...Object.values(OTHERS).map((data) => data.toString('base64')),
    ]) {
      expect(decodeImage(wrong, 1000), wrong).toBeUndefined();
    }
    expect(decodeImage(text, PNG.length - 1)).toBeUndefined();
  });

  it('takes a picture with the largest size', () => {
    const data = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES - PNG.length)]);
    expect(decodeImage(data.toString('base64'), MAX_IMAGE_BYTES)).toHaveLength(MAX_IMAGE_BYTES);
    const larger = Buffer.concat([data, Buffer.alloc(1)]);
    expect(decodeImage(larger.toString('base64'), MAX_IMAGE_BYTES)).toBeUndefined();
  });
});

describe('saveImage', () => {
  let folder: string;
  let images: string;

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'save-image-'));
    images = path.join(folder, 'workspace', '.aitools', 'images');
    await fs.mkdir(path.dirname(images), { recursive: true });
  });
  afterEach(() => fs.rm(folder, { recursive: true, force: true }));

  it('saves a picture, and gives its path in the container', async () => {
    const result = await saveImage(folder, PNG, 1000);
    expect(result).toMatch(/^\/workspace\/\.aitools\/images\/\d{8}-\d{6}-[0-9a-f]{8}\.png$/);
    expect(await fs.readFile(path.join(images, path.posix.basename(result)))).toEqual(PNG);
    expect(await fs.readFile(path.join(images, '.gitignore'), 'utf8')).toBe('*\n');
    expect(await saveImage(folder, JPEG, 1000)).toMatch(/\.jpg$/);
    expect(await fs.readdir(images)).toHaveLength(3);
  });

  it('refuses other files and pictures that are too big, and writes nothing', async () => {
    for (const data of Object.values(OTHERS)) {
      await expect(saveImage(folder, data, 1000)).rejects.toThrow();
    }
    await expect(saveImage(folder, PNG, PNG.length - 1)).rejects.toThrow();
    await expect(fs.stat(images)).rejects.toThrow('ENOENT');
  });

  it('does not make a coding environment', async () => {
    await fs.rm(path.join(folder, 'workspace'), { recursive: true });
    await expect(saveImage(folder, PNG, 1000)).rejects.toThrow();
    expect(await fs.readdir(folder)).toEqual([]);
  });

  // Windows needs special rights for symbolic links.
  it.skipIf(process.platform === 'win32').each(['workspace', '.aitools', 'images'])(
    'does not follow a symbolic link at %s',
    async (name) => {
      const outside = path.join(folder, 'outside');
      await fs.mkdir(path.join(outside, '.aitools', 'images'), { recursive: true });
      await fs.mkdir(path.join(outside, 'images'));
      await fs.mkdir(images);
      const link = images.slice(0, images.indexOf(name) + name.length);
      await fs.rm(link, { recursive: true });
      await fs.symlink(name === 'workspace' ? outside : path.join(outside, '.aitools'), link);
      await expect(saveImage(folder, PNG, 1000)).rejects.toThrow();
      const files = await fs.readdir(outside, { recursive: true, withFileTypes: true });
      expect(files.filter((entry) => entry.isFile())).toEqual([]);
    },
  );

  it('removes only its own pictures that are older than 7 days', async () => {
    await fs.mkdir(images);
    const day = 24 * 60 * 60_000;
    const names = {
      old: '20261201-000000-00000001.png',
      new: '20261201-000000-00000002.jpg',
      folder: '20261201-000000-00000003.png',
      other: 'photo.png',
    };
    await fs.mkdir(path.join(images, names.folder));
    for (const name of [names.old, names.new, names.other, '.gitignore']) {
      await fs.writeFile(path.join(images, name), 'x');
    }
    for (const name of Object.values(names)) {
      const time = new Date(Date.now() - (name === names.new ? 6 : 8) * day);
      await fs.utimes(path.join(images, name), time, time);
    }
    const saved = path.posix.basename(await saveImage(folder, PNG, 1000));
    expect((await fs.readdir(images)).sort()).toEqual(
      ['.gitignore', names.new, names.folder, names.other, saved].sort(),
    );
    // An own file of the user stays as it is.
    expect(await fs.readFile(path.join(images, '.gitignore'), 'utf8')).toBe('x');
  });
});
