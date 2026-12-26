// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Makes a GIF of the recorded pictures. */

import { execFile } from 'node:child_process';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

import { readGif } from './gifInfo.ts';
import type { DemoTools } from './tools.ts';

const run = promisify(execFile);

/** One step of the GIF: 12.5 pictures per second. ffmpeg reads pictures in steps of 40 ms. */
export const STEP_MS = 80;

export interface RecordedFrame {
  file: string;
  /** Milliseconds since the start of the recording. */
  at: number;
}

export interface GifFrame {
  file: string;
  ms: number;
}

/** Time that is not in the GIF. */
export interface Cut {
  from: number;
  to: number;
}

/** Decides which picture is visible for how long. */
export function planFrames(
  frames: readonly RecordedFrame[],
  cuts: readonly Cut[],
  end: number,
): GifFrame[] {
  if (frames.length === 0) {
    throw new Error('The recording has no pictures.');
  }
  const cutBefore = (at: number): number =>
    cuts.reduce((sum, cut) => sum + Math.max(0, Math.min(at, cut.to) - cut.from), 0);
  const step = (at: number): number => Math.floor((at - cutBefore(at)) / STEP_MS);

  const last = Math.max(1, step(end));
  const bySteps = new Map<number, string>();
  for (const frame of frames) {
    bySteps.set(Math.min(step(frame.at), last - 1), frame.file);
  }
  const starts = [...bySteps].sort(([a], [b]) => a - b);
  return starts.map(([start, file], i) => ({
    file,
    // The first picture also fills the time before it.
    ms: ((starts[i + 1]?.[0] ?? last) - (i === 0 ? 0 : start)) * STEP_MS,
  }));
}

/** How long the GIF shows the poster before the story starts. */
export const POSTER_MS = 19 * STEP_MS;

/** Starts with the picture that is visible after `seconds`, so nobody sees an empty window first. */
export function withPoster(frames: readonly GifFrame[], seconds: number): GifFrame[] {
  let end = 0;
  for (const { file, ms } of frames) {
    end += ms;
    if (Math.round(seconds * 1000) < end) {
      return [{ file, ms: POSTER_MS }, ...frames];
    }
  }
  throw new Error(`The recording has only ${end / 1000} s, but the poster is at ${seconds} s.`);
}

export type Scale = 1 | 0.75 | 0.6667 | 0.5;
/** Writes the GIF. An error keeps the old file. */
export async function encodeGif(
  frames: readonly GifFrame[],
  target: string,
  options: { scale: Scale },
  tools: Pick<DemoTools, 'ffmpeg' | 'gifsicle' | 'libraryPath'>,
): Promise<void> {
  const list = `${target}.txt`;
  const raw = `${target}.raw.gif`;
  const result = `${target}.new`;
  const env = { ...process.env, LD_LIBRARY_PATH: tools.libraryPath };
  const entry = ({ file, ms }: GifFrame): string => `file '${file}'\nduration ${ms / 1000}`;
  const last = frames.at(-1);
  // The last picture of a GIF gets the duration of the one before it. So it is there twice.
  const lines = [
    ...frames.slice(0, -1),
    ...(last ? [last, last].map(({ file, ms }) => ({ file, ms: Math.ceil(ms / 80) * 40 })) : []),
  ].map(entry);
  // One palette for all pictures: a palette for each picture makes the file 8 times larger, and
  // nobody sees the difference.
  const filter = [
    ...(options.scale === 1
      ? []
      : [`scale=trunc(iw*${options.scale}/2)*2:-2:flags=lanczos+accurate_rnd`]),
    'split[a][b];[a]palettegen=stats_mode=full[p]',
    '[b][p]paletteuse=dither=none:diff_mode=rectangle',
  ];
  // The first two parts belong to one chain, the last one starts a new chain.
  const graph = `${filter.slice(0, -1).join(',')};${filter.at(-1) ?? ''}`;
  try {
    await writeFile(list, `ffconcat version 1.0\n${lines.join('\n')}\n`);
    const input = ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list];
    await run(tools.ffmpeg, [...input, '-lavfi', graph, '-fps_mode', 'vfr', '-loop', '0', raw], {
      env,
    });
    await run(tools.gifsicle, ['-O3', '--no-warnings', raw, '-o', result], { env });
    readGif(await readFile(result));
    await rename(result, target);
  } finally {
    await Promise.all([list, raw, result].map((file) => rm(file, { force: true })));
  }
}
