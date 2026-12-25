// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Index of the picture that a GIF shows at a time. `delays` are in 1/100 s. Pure. */
export function stillFrame(delays: readonly number[], seconds: number): number {
  const time = Math.round(seconds * 100);
  let end = 0;
  for (const [index, delay] of delays.entries()) {
    end += delay;
    if (time < end) {
      return index;
    }
  }
  throw new Error(`The GIF has only ${end / 100} s.`);
}
