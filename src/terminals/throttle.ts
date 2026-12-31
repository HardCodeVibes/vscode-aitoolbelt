// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** At most 5 events per second. */
const PAUSE_MS = 200;

/** Calls at once, then at most once per pause. The last change is always told. */
export class Throttle {
  private timer: NodeJS.Timeout | undefined;
  private hasChange = false;

  constructor(private readonly tell: () => void) {}

  call(): void {
    if (this.timer) {
      this.hasChange = true;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.hasChange) {
        this.hasChange = false;
        this.call();
      }
    }, PAUSE_MS);
    this.tell();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.hasChange = false;
  }
}
