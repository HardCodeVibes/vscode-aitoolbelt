// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react';

import type { PageState, RemoteEvent } from '../../remote/protocol';
import { SignedOutError, type RemoteClient } from './client';

const FIRST_PAUSES_MS = [1000, 2000, 4000];
const PAUSE_MS = 5000;
/** A stream that lived this long was a real connection, so the pauses start again. */
const STEADY_MS = 5000;
/** After this time without an answer, the page says that the list can be old. */
const SLOW_WAKE_MS = 1000;
/** A tunnel can hold the events back without an error. */
const REFRESH_MS = 30_000;

interface View {
  phase: 'loading' | 'signed-out' | 'ready' | 'connecting';
  state?: PageState;
}

/** `connected`: a new stream is open. Events before that are lost. */
export type News = RemoteEvent | { kind: 'connected' };
/** Returns how to stop it. */
export type Listen = (listener: (news: News) => void) => () => void;

/** Keeps the state of the page current: loads it, listens to the events, and connects again. */
class Connection {
  private stream?: { close(): void } | undefined;
  private openedAt = 0;
  private tries = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private slow?: ReturnType<typeof setTimeout>;
  /** The request that counts. Answers of older ones are ignored. */
  private running?: symbol | undefined;
  private isAgain = false;
  private isSignedOut = false;

  constructor(
    private readonly client: RemoteClient,
    private readonly change: (update: (view: View) => View) => void,
    private readonly tell: (news: News) => void,
  ) {}

  /** During a request it only notes that one more is needed. */
  load(): void {
    clearTimeout(this.retry);
    if (this.running) {
      this.isAgain = true;
    } else {
      void this.loadNow();
    }
  }

  /** Only with a stream: without one, the next try or the sign-in loads the state. */
  refresh(): void {
    if (this.stream && !this.running) {
      this.load();
    }
  }

  /** The phone was in the pocket: requests and the stream can be dead without an error. */
  wake(): void {
    if (this.isSignedOut) {
      return;
    }
    this.close();
    this.tries = 0;
    this.slow = setTimeout(() => {
      this.showConnecting();
    }, SLOW_WAKE_MS);
    this.load();
  }

  close(): void {
    this.running = undefined;
    clearTimeout(this.retry);
    clearTimeout(this.slow);
    this.endStream();
  }

  private async loadNow(): Promise<void> {
    const own = Symbol();
    this.running = own;
    this.isAgain = false;
    let state: PageState | undefined;
    let error: unknown;
    try {
      state = await this.client.state();
    } catch (reason) {
      error = reason;
    }
    if (this.running !== own) {
      return;
    }
    this.running = undefined;
    clearTimeout(this.slow);
    if (state) {
      this.show(state);
    } else if (error instanceof SignedOutError) {
      this.isSignedOut = true;
      this.close();
      this.change(() => ({ phase: 'signed-out' }));
    } else {
      this.lost();
    }
  }

  private show(state: PageState): void {
    clearTimeout(this.retry);
    this.isSignedOut = false;
    this.change((view) => ({ ...view, phase: 'ready', state }));
    if (!this.stream) {
      this.openStream();
    }
    if (this.isAgain) {
      this.load();
    }
  }

  private openStream(): void {
    this.openedAt = Date.now();
    let isNew = true;
    this.stream = this.client.events(
      (event) => {
        if (isNew) {
          isNew = false;
          this.tell({ kind: 'connected' });
        }
        this.tell(event);
        // The open tab and the open terminal load them.
        if (event.kind !== 'text' && event.kind !== 'screen') {
          this.load();
        }
      },
      () => {
        if (Date.now() - this.openedAt >= STEADY_MS) {
          this.tries = 0;
        }
        this.lost();
      },
    );
  }

  private endStream(): void {
    this.stream?.close();
    this.stream = undefined;
  }

  private lost(): void {
    this.endStream();
    this.showConnecting();
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.load();
    }, FIRST_PAUSES_MS[this.tries] ?? PAUSE_MS);
    this.tries++;
  }

  private showConnecting(): void {
    this.change((view) => ({ ...view, phase: 'connecting' }));
  }
}

export function useRemote(client: RemoteClient): View & {
  reload: () => void;
  listen: Listen;
} {
  const [view, setView] = useState<View>({ phase: 'loading' });
  const connection = useRef<Connection>(undefined);
  const listeners = useRef(new Set<(news: News) => void>());

  useEffect(() => {
    const own = new Connection(client, setView, (news) => {
      for (const listener of listeners.current) {
        listener(news);
      }
    });
    connection.current = own;
    own.load();
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        own.wake();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        own.refresh();
      }
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      own.close();
    };
  }, [client]);

  const reload = useCallback(() => {
    connection.current?.load();
  }, []);
  // Not a state: React can join two updates, and one of the events would be lost.
  const listen = useCallback<Listen>((listener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  return { ...view, reload, listen };
}
