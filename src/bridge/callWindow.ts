// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pure: a limit of calls in a time, for example per coding environment (no endless loops). */
export class CallWindow {
  /** Times of the accepted calls per key. */
  private readonly calls = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly ms: number,
  ) {}

  /** Counts a call. False if the limit is reached: a refused call does not extend the time. */
  take(key: string, now: number): boolean {
    const recent = (this.calls.get(key) ?? []).filter((time) => now - time < this.ms);
    const allowed = recent.length < this.max;
    this.calls.set(key, allowed ? [...recent, now] : recent);
    return allowed;
  }
}
