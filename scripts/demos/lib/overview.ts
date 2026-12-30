// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The parts of the overview GIF, and how they are cut out of the recordings. Pure. */

import type { GifFrame } from './encode.ts';

export interface OverviewPart {
  /** Id of the demo. */
  id: string;
  /** Text below the window. */
  caption: string;
  /** From and to, in seconds of the recording (without the poster at its start). */
  ranges: readonly (readonly [number, number])[];
  /** Shows the last picture longer, in milliseconds. */
  hold?: number;
}

/** Longest time of the overview. */
export const MAX_OVERVIEW_MS = 150_000;

/** Look at the GIF after each new recording: the times of a recording can move a little. */
export const OVERVIEW: readonly OverviewPart[] = [
  {
    id: 'create-environment',
    caption: 'Create a Docker environment for AI agents',
    ranges: [
      [3, 4.6],
      [7, 9.9],
      [10.2, 13.8],
      [17, 19],
      [20.2, 23.4],
    ],
  },
  {
    id: 'vscode-bridge',
    caption: 'Agents open files and editors, and offer text to copy',
    ranges: [
      [2.2, 4.8],
      [6.7, 8.4],
      [10, 19.4],
    ],
  },
  {
    id: 'design-mockups',
    caption: 'Compare design mockups and send feedback',
    ranges: [
      [2.9, 4.6],
      [7.3, 21.5],
    ],
  },
  {
    id: 'ai-progress',
    caption: 'Follow the tasks of an agent and read its handover',
    ranges: [[1.4, 21.2]],
  },
  {
    id: 'remote-control',
    caption: 'See all windows and waiting agents on your phone',
    ranges: [
      [4.5, 7.3],
      [8.7, 10.3],
      [13.4, 21.2],
      [23, 31.6],
    ],
  },
  {
    id: 'boards',
    caption: 'Plan on a Kanban board together with an agent',
    ranges: [
      [1.2, 5.4],
      [7, 10],
      [11.7, 20.5],
    ],
  },
  {
    id: 'apps',
    caption: 'Review and try an app that an agent built',
    ranges: [
      [2.8, 6.8],
      [8.6, 12.7],
      [14.4, 20.2],
      [21.8, 23.1],
    ],
  },
  {
    id: 'api-agent',
    caption: 'Review an API workflow of an agent, then allow one run',
    ranges: [
      [2.8, 5.3],
      [7.3, 14.2],
      [14.6, 15.5],
      [19.2, 24.9],
      [26.4, 28],
    ],
    hold: 1200,
  },
];

/** Returns the pictures that are visible in the ranges. */
export function cutFrames(
  frames: readonly GifFrame[],
  { id, ranges, hold = 0 }: Pick<OverviewPart, 'id' | 'ranges' | 'hold'>,
): GifFrame[] {
  const result: GifFrame[] = [];
  for (const [from, to] of ranges) {
    let start = 0;
    for (const { file, ms } of frames) {
      const visible = Math.min(start + ms, to * 1000) - Math.max(start, from * 1000);
      if (visible > 0) {
        result.push({ file, ms: Math.round(visible) });
      }
      start += ms;
    }
    // A little tolerance: a new recording is never exactly as long as the old one.
    if (start < to * 1000 - 500) {
      throw new Error(`The recording of ${id} has only ${start / 1000} s, not ${to} s.`);
    }
  }
  const last = result.pop();
  return last ? [...result, { ...last, ms: last.ms + hold }] : [];
}
