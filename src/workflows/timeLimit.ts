// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** A time limit that can stand still, for example while a question to the user is open. Pure. */
export class TimeLimit {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Milliseconds before "since". */
  private spent = 0;
  /** undefined: the time stands still. */
  private since: number | undefined;
  private pauses = 0;
  private isEnded = false;

  constructor(readonly ms: number) {
    this.start();
  }

  /** Aborts when the time is over. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get elapsedMs(): number {
    return Math.round(this.spent + (this.since === undefined ? 0 : performance.now() - this.since));
  }

  /** Several questions can be open. The time goes on after the last "resume". */
  pause(): void {
    this.pauses++;
    this.stop();
  }

  resume(): void {
    this.pauses--;
    if (this.pauses === 0 && !this.isEnded) {
      this.start();
    }
  }

  /** No timer is left after it. */
  end(): void {
    this.isEnded = true;
    this.stop();
  }

  private start(): void {
    this.since = performance.now();
    this.timer = setTimeout(
      () => {
        this.controller.abort();
      },
      Math.max(0, this.ms - this.spent),
    );
  }

  private stop(): void {
    clearTimeout(this.timer);
    if (this.since !== undefined) {
      this.spent += performance.now() - this.since;
      this.since = undefined;
    }
  }
}
