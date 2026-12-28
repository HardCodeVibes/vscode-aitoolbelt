// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The loop guard of the tools that read and change files, for example boards (CLAUDE.md "No endless
 * loops"), per coding environment. The agents of one environment share the limits.
 */

import { createHash } from 'node:crypto';

export const MAX_SAME_ANSWERS = 3;
export const SAME_ANSWER_MS = 10 * 60_000;
export const MAX_READS_PER_HOUR = 600;
export const MAX_UPDATES_PER_HOUR = 300;
const HOUR_MS = 60 * 60_000;

/** A count of calls since its first one. */
interface Window {
  start: number;
  count: number;
}

interface Answer extends Window {
  environment: string;
  answer: string;
}

const hash = (text: string) => createHash('sha256').update(text).digest('base64');

function dropOld(entries: Map<string, Window>, age: number, now: number): void {
  for (const [key, { start }] of entries) {
    if (now - start >= age) {
      entries.delete(key);
    }
  }
}

/** Counts a call of the window of one hour. False if the limit is reached. */
function count(windows: Map<string, Window>, key: string, max: number, now: number): boolean {
  dropOld(windows, HOUR_MS, now);
  const window = windows.get(key) ?? { start: now, count: 0 };
  windows.set(key, window);
  if (window.count >= max) {
    return false;
  }
  window.count += 1;
  return true;
}

export class ToolCallLimits {
  private readonly reads = new Map<string, Window>();
  private readonly updates = new Map<string, Window>();
  private readonly answers = new Map<string, Answer>();

  /** Counts a read call, before its work. False: no more read calls in this hour. */
  countRead(environment: string, now: number): boolean {
    return count(this.reads, environment, MAX_READS_PER_HOUR, now);
  }

  /** The answer of a read call. "same": this call got it "max" times within 10 minutes. */
  sameAnswer(
    environment: string,
    call: string,
    answer: string,
    now: number,
    max = MAX_SAME_ANSWERS,
  ): 'ok' | 'same' {
    dropOld(this.answers, SAME_ANSWER_MS, now);
    const key = hash(JSON.stringify([environment, call]));
    const found = this.answers.get(key);
    const given = hash(answer);
    if (found?.answer !== given) {
      this.answers.set(key, { environment, answer: given, start: now, count: 1 });
      return 'ok';
    }
    if (found.count >= max) {
      return 'same';
    }
    found.count += 1;
    return 'ok';
  }

  /** False: no more update calls in this hour. */
  update(environment: string, now: number): boolean {
    return count(this.updates, environment, MAX_UPDATES_PER_HOUR, now);
  }

  /** After a change of the data: read calls can be answered again. The limits per hour stay. */
  changed(environment: string): void {
    for (const [key, entry] of this.answers) {
      if (entry.environment === environment) {
        this.answers.delete(key);
      }
    }
  }
}
