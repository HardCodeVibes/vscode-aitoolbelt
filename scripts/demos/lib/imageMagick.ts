// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { execFileSync } from 'node:child_process';

/** Returns the name of the ImageMagick program. */
export function findImageMagick(): string {
  for (const program of ['magick', 'convert']) {
    try {
      // On Windows, "convert" is another program. Only ImageMagick knows "-version" like this.
      if (execFileSync(program, ['-version'], { encoding: 'utf8' }).includes('ImageMagick')) {
        return program;
      }
    } catch {
      // Not there. Try the next one.
    }
  }
  throw new Error('ImageMagick is missing. Install it first.');
}
