// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The requests of one script. A script can ask for many big answers and never read them. So only a
// few requests run at the same time, and answers wait until the script reads the earlier ones.

import { SCRIPT_LIMITS } from '../types';
import type { CallAnswer } from './protocol';

export class RequestQueue {
  private waiting: (() => Promise<CallAnswer>)[] = [];
  /** Requests that run, and those with an answer in "ready". */
  private running = 0;
  private ready: CallAnswer[] = [];
  private readonly unread = new Map<number, number>();
  private unreadBytes = 0;
  private readonly send: (answer: CallAnswer) => void;

  constructor(send: (answer: CallAnswer) => void) {
    this.send = send;
  }

  /** "run" never rejects. */
  add(run: () => Promise<CallAnswer>): void {
    this.waiting.push(run);
    this.next();
  }

  /** The script read this answer. */
  read(id: number): void {
    this.unreadBytes -= this.unread.get(id) ?? 0;
    this.unread.delete(id);
    this.next();
  }

  /** Requests that wait never start, and answers that come later are thrown away. */
  end(): void {
    this.waiting = [];
    this.ready = [];
    this.running = Infinity;
  }

  private next(): void {
    for (let answer = this.ready[0]; answer !== undefined; answer = this.ready[0]) {
      // Read it before "send": that moves the data to the Worker.
      const bytes = answer.json.length;
      if (this.unread.size > 0 && this.unreadBytes + bytes > SCRIPT_LIMITS.unreadAnswerBytes) {
        break;
      }
      this.ready.shift();
      this.running--;
      this.unread.set(answer.id, bytes);
      this.unreadBytes += bytes;
      this.send(answer);
    }
    while (this.running < SCRIPT_LIMITS.parallelRequests) {
      const request = this.waiting.shift();
      if (request === undefined) {
        return;
      }
      this.running++;
      void request().then((answer) => {
        if (this.running !== Infinity) {
          this.ready.push(answer);
          this.next();
        }
      });
    }
  }
}
