// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react';

import { SignedOutError } from './client';

export interface Loaded<T> {
  /** Stays when a later request fails. */
  value?: T;
  error?: unknown;
}

/** One request at a time. Answers of requests that do not count any more are ignored. */
class Loader<T> {
  private running?: AbortController | undefined;
  private isAgain = false;

  constructor(
    private readonly load: (signal: AbortSignal) => Promise<T>,
    private readonly change: (update: (old: Loaded<T>) => Loaded<T>) => void,
    private readonly onSignedOut: () => void,
  ) {}

  /** During a request it only notes that one more is needed. */
  reload(): void {
    if (this.running) {
      this.isAgain = true;
    } else {
      void this.loadNow();
    }
  }

  /** A running request can be dead, for example after the phone was in the pocket. */
  async loadNow(): Promise<void> {
    this.running?.abort();
    const own = new AbortController();
    this.running = own;
    this.isAgain = false;
    let update: (old: Loaded<T>) => Loaded<T>;
    let isSignedOut = false;
    try {
      const value = await this.load(own.signal);
      update = () => ({ value });
    } catch (error) {
      isSignedOut = error instanceof SignedOutError;
      update = (old) => ({ ...old, error });
    }
    if (this.running !== own) {
      return;
    }
    this.running = undefined;
    if (isSignedOut) {
      this.onSignedOut();
    } else {
      this.show(update);
    }
  }

  private show(update: (old: Loaded<T>) => Loaded<T>): void {
    this.change(update);
    // A hidden page loads again when the phone wakes up.
    if (this.isAgain && document.visibilityState === 'visible') {
      this.reload();
    }
  }

  end(): void {
    this.running?.abort();
    this.running = undefined;
  }
}

/**
 * The signal ends when nobody waits for the answer any more.
 * `load` and `onSignedOut` must stay the same function while they mean the same.
 */
export function useLoaded<T>(
  load: (signal: AbortSignal) => Promise<T>,
  onSignedOut: () => void,
): Loaded<T> & {
  reload: () => void;
  /** Does not wait for a running request. */
  loadNow: () => void;
  /** For the user: takes the problem away until the answer is there. */
  retry: () => void;
} {
  const [loaded, setLoaded] = useState<Loaded<T>>({});
  const loader = useRef<Loader<T>>(undefined);

  useEffect(() => {
    const own = new Loader(load, setLoaded, onSignedOut);
    loader.current = own;
    own.reload();
    return () => {
      own.end();
    };
  }, [load, onSignedOut]);

  const reload = useCallback(() => {
    loader.current?.reload();
  }, []);
  const loadNow = useCallback(() => {
    void loader.current?.loadNow();
  }, []);
  const retry = useCallback(() => {
    setLoaded(({ value }) => (value === undefined ? {} : { value }));
    void loader.current?.loadNow();
  }, []);
  return { ...loaded, reload, loadNow, retry };
}
