// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

type Stop = () => unknown;

/** Runs the work, then stops everything that it started: after success, an error and Ctrl+C. */
export async function withCleanup<T>(
  work: (later: (stop: Stop) => void) => Promise<T>,
): Promise<T> {
  const stops: Stop[] = [];
  let closed = false;
  const later = (stop: Stop): void => {
    if (closed) {
      // It started while the cleanup ran, for example a server that needs some seconds.
      void Promise.resolve(stop()).catch(() => undefined);
      throw new Error('Stopped by the user.');
    }
    stops.push(stop);
  };
  let interrupt: () => void = () => undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    interrupt = () => {
      reject(new Error('Stopped by the user.'));
    };
  });
  const signals = ['SIGINT', 'SIGTERM'] as const;
  signals.forEach((signal) => process.once(signal, interrupt));
  try {
    return await Promise.race([work(later), interrupted]);
  } finally {
    closed = true;
    signals.forEach((signal) => process.off(signal, interrupt));
    for (const stop of stops.reverse()) {
      try {
        await stop();
      } catch {
        // It is already stopped. The other ones must stop too.
      }
    }
  }
}
