// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Reads the size, the number of frames and the duration of a GIF. Pure. */

export interface GifInfo {
  width: number;
  height: number;
  frames: number;
  durationMs: number;
}

const EXTENSION = 0x21;
const GRAPHIC_CONTROL = 0xf9;
const IMAGE = 0x2c;
const TRAILER = 0x3b;

/** Walks over all blocks of the file. Throws when the file is damaged or not complete. */
export function readGif(bytes: Uint8Array): GifInfo {
  let position = 0;
  const next = (): number => {
    const value = bytes[position++];
    if (value === undefined) {
      throw new Error('The GIF is not complete.');
    }
    return value;
  };
  const next16 = (): number => next() + next() * 256;
  const skip = (count: number): void => {
    position += count;
    if (position > bytes.length) {
      throw new Error('The GIF is not complete.');
    }
  };
  const skipColors = (flags: number): void => {
    if ((flags & 0x80) !== 0) {
      skip(3 * 2 ** ((flags & 7) + 1));
    }
  };
  const skipSubBlocks = (): void => {
    for (let size = next(); size !== 0; size = next()) {
      skip(size);
    }
  };

  const head = String.fromCharCode(...bytes.slice(0, 6));
  if (head !== 'GIF89a' && head !== 'GIF87a') {
    throw new Error('This is not a GIF.');
  }
  skip(6);
  const width = next16();
  const height = next16();
  const flags = next();
  skip(2);
  skipColors(flags);

  let frames = 0;
  let durationMs = 0;
  for (;;) {
    const block = next();
    if (block === TRAILER) {
      return { width, height, frames, durationMs };
    }
    if (block === EXTENSION) {
      if (next() === GRAPHIC_CONTROL) {
        skip(2);
        durationMs += next16() * 10;
        skip(1);
      }
      skipSubBlocks();
    } else if (block === IMAGE) {
      frames++;
      skip(8);
      skipColors(next());
      skip(1);
      skipSubBlocks();
    } else {
      throw new Error('The GIF has a block that is not known.');
    }
  }
}
