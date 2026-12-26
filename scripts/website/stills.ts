// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Makes the still pictures of the website from the demo GIFs: "npm run website:stills".
 * Needs ImageMagick ("magick" or "convert"). Run it after each new recording.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';

import { parseCatalog } from '../demos/lib/catalog.ts';
import { cropHeight, pageTools, parseTools } from './lib/tools.ts';

const STILLS = path.join('website', 'stills');

function findImageMagick(): string {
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

function main(): void {
  const program = findImageMagick();
  const { tools } = pageTools(
    parseTools(readFileSync(path.join('website', 'tools.json'), 'utf8')),
    parseCatalog(readFileSync(path.join('scripts', 'demos', 'demos.json'), 'utf8')),
  );
  mkdirSync(STILLS, { recursive: true });
  const wanted = tools.flatMap(({ id }) => [`${id}.png`, `${id}-crop.png`]);
  for (const name of readdirSync(STILLS)) {
    if (!wanted.includes(name)) {
      rmSync(path.join(STILLS, name));
    }
  }
  for (const { id, crop } of tools) {
    const gif = path.join('media', 'demos', `${id}.gif`);
    const [x, y, width] = crop;
    const area = `${width}x${cropHeight(crop)}+${x}+${y}`;
    for (const [name, change] of [
      [`${id}.png`, []],
      [`${id}-crop.png`, ['-crop', area, '+repage']],
    ] as const) {
      const png = path.join(STILLS, name);
      // The GIF starts with the picture that shows the feature best ("poster" in demos.json).
      execFileSync(program, [`${gif}[0]`, ...change, '-strip', png]);
      process.stdout.write(`${png}\n`);
    }
  }
}

main();
