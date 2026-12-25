// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Decides what of the work on one archive can run at the same time. No vscode import.

type Work<T> = () => T | Promise<T>;

const settled = (work: Promise<unknown>): Promise<void> =>
  work.then(
    () => undefined,
    () => undefined,
  );

/**
 * Changes and writes run one after the other. Reads run at the same time, also next to changes. A
 * write replaces files that a read uses, so it waits for the reads before it, and later reads wait
 * for the write.
 */
export class WorkQueue {
  private tail: Promise<void> = Promise.resolve();
  private lastWrite: Promise<void> = Promise.resolve();
  private readonly reads = new Set<Promise<void>>();

  change<T>(work: Work<T>): Promise<T> {
    const running = this.tail.then(work);
    this.tail = settled(running);
    return running;
  }

  /** after: runs after a good end. The next work waits for it, but the caller does not. */
  write<T>(work: Work<T>, after?: (result: T) => Promise<void>): Promise<T> {
    // Only the reads that are here now. A later one waits for this write.
    const running = Promise.all([this.tail, ...this.reads]).then(work);
    this.tail = settled(after === undefined ? running : running.then(after));
    this.lastWrite = this.tail;
    return running;
  }

  read<T>(work: Work<T>): Promise<T> {
    const running = this.lastWrite.then(work);
    const end = settled(running);
    this.reads.add(end);
    void end.then(() => this.reads.delete(end));
    return running;
  }

  /** Ends when no work is left, also work that starts in the meantime. */
  async idle(): Promise<void> {
    let last: Promise<void> | undefined;
    while (last !== this.tail || this.reads.size > 0) {
      last = this.tail;
      await Promise.all([last, ...this.reads]);
    }
  }
}
