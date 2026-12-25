// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the rules of the hot reload of app panels. No vscode, no node.

/** Changes are collected for this time, then the panel reacts once. */
export const RELOAD_DEBOUNCE_MS = 300;
/** At most this many reloads in RELOAD_WINDOW_MS; then hot reload pauses (loop guard). */
export const MAX_RELOADS = 5;
export const RELOAD_WINDOW_MS = 10_000;

export type ReloadAction = 'reload' | 'askReview' | 'ignore';

function inNodeModules(file: string): boolean {
  return file.split(/[\\/]/).includes('node_modules');
}

/**
 * What an open panel does after files of its app changed.
 * changedPaths: the changed paths, relative to the app folder (or the .ai-app file name).
 */
export function reloadAction(input: {
  agentWritable: boolean;
  review: boolean;
  hotReload: boolean;
  changedPaths: readonly string[];
}): ReloadAction {
  // Review panels run from a fixed snapshot: they never reload.
  if (input.review || !input.hotReload) {
    return 'ignore';
  }
  if (input.changedPaths.every(inNodeModules)) {
    return 'ignore';
  }
  // An agent could change the app after the approval: the user must look at it first.
  return input.agentWritable ? 'askReview' : 'reload';
}

/**
 * Loop guard: allows `max` reloads in `windowMs`. The next one pauses the hot reload until
 * resume() (an app that writes into its own folder must not reload forever).
 */
export class ReloadLimiter {
  private readonly times: number[] = [];
  private isPaused = false;

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  get paused(): boolean {
    return this.isPaused;
  }

  /** True: reload now (and count it). False: hot reload is paused. */
  tryReload(now: number): boolean {
    if (this.isPaused) {
      return false;
    }
    while (this.times.length > 0 && now - (this.times[0] ?? now) >= this.windowMs) {
      this.times.shift();
    }
    if (this.times.length >= this.max) {
      this.isPaused = true;
      return false;
    }
    this.times.push(now);
    return true;
  }

  resume(): void {
    this.isPaused = false;
    this.times.length = 0;
  }
}
