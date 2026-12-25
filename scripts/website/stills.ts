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
import { stillFrame } from './lib/stillFrame.ts';
import { pageTools, parseTools } from './lib/tools.ts';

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
  for (const name of readdirSync(STILLS)) {
    if (!tools.some((tool) => `${tool.id}.png` === name)) {
      rmSync(path.join(STILLS, name));
    }
  }
  for (const { id, still } of tools) {
    const gif = path.join('media', 'demos', `${id}.gif`);
    const delays = execFileSync(program, [gif, '-format', '%T\\n', 'info:'], { encoding: 'utf8' });
    const frame = stillFrame(delays.trim().split(/\s+/).map(Number), still);
    // The pictures of a GIF hold only what changed, so all pictures before are needed too.
    const only = frame > 0 ? ['-delete', '0--2'] : [];
    const png = path.join(STILLS, `${id}.png`);
    execFileSync(program, [`${gif}[0-${frame}]`, '-coalesce', ...only, '-strip', png]);
    process.stdout.write(`${png}\n`);
  }
}

main();
