// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Makes media/demos/overview.gif from the last recordings: "npm run demos:overview".
 * Record the demos of the overview first ("npm run demos -- <id> ..."). Needs ImageMagick.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

import { encodeGif, type GifFrame } from './lib/encode.ts';
import { findImageMagick } from './lib/imageMagick.ts';
import { cutFrames, MAX_OVERVIEW_MS, OVERVIEW } from './lib/overview.ts';
import { CACHE, installTools } from './lib/tools.ts';

const run = promisify(execFile);
const WORK = path.join(CACHE, 'work');
const FOLDER = path.join(WORK, 'overview');
const FONTS = path.join(CACHE, 'system', 'usr', 'share', 'fonts', 'opentype', 'inter');
const NOTE = 'Agent dialog replayed and shortened';
const JOBS = 8;

const log = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

/** Draws the line below the window. */
async function drawCaption(program: string, number: number, text: string): Promise<string> {
  const file = path.join(FOLDER, `caption-${number}.png`);
  await run(program, [
    ...['-size', '960x40', 'xc:#101014', '-font', path.join(FONTS, 'Inter-Medium.otf')],
    ...['-gravity', 'West', '-pointsize', '16', '-fill', '#8ab4f8'],
    ...['-annotate', '+16+0', `${number}/${OVERVIEW.length}`],
    ...['-fill', '#f0f0f0', '-annotate', '+52+0', text],
    ...['-gravity', 'East', '-pointsize', '12', '-fill', '#9a9aa2', '-annotate', '+16+0', NOTE],
    file,
  ]);
  return file;
}

async function readRecording(id: string): Promise<GifFrame[]> {
  const file = path.join(WORK, id, 'frames.json');
  if (!existsSync(file)) {
    throw new Error(`There is no recording of ${id}. Run: npm run demos -- ${id}`);
  }
  // The first picture is the poster. The overview shows only the story.
  return (JSON.parse(await readFile(file, 'utf8')) as GifFrame[]).slice(1);
}

async function main(): Promise<void> {
  const tools = await installTools(log);
  const program = findImageMagick();
  await rm(FOLDER, { recursive: true, force: true });
  await mkdir(FOLDER, { recursive: true });

  const frames: GifFrame[] = [];
  const jobs: (() => Promise<unknown>)[] = [];
  for (const [i, part] of OVERVIEW.entries()) {
    const caption = await drawCaption(program, i + 1, part.caption);
    const cut = cutFrames(await readRecording(part.id), part);
    log(`${part.id}: ${cut.reduce((sum, { ms }) => sum + ms, 0) / 1000} s`);
    for (const { file, ms } of cut) {
      const target = path.join(FOLDER, `${String(frames.length).padStart(5, '0')}.png`);
      frames.push({ file: target, ms });
      jobs.push(() => run(program, [file, caption, '-append', target]));
    }
  }
  const total = frames.reduce((sum, { ms }) => sum + ms, 0);
  if (total > MAX_OVERVIEW_MS) {
    throw new Error(`The overview is too long: ${total / 1000} s.`);
  }
  while (jobs.length > 0) {
    await Promise.all(jobs.splice(0, JOBS).map((job) => job()));
  }

  const gif = path.join('media', 'demos', 'overview.gif');
  await encodeGif(frames, path.resolve(gif), { scale: 1 }, tools);
  log(`${gif}: ${total / 1000} s, ${Math.round((await readFile(gif)).length / 1024)} KB`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
