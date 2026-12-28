// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Sends what a script says to the extension. Both engines use the same short texts: one letter for
// the kind, then JSON.
//   C  a call that waits for an answer (ScriptCall)
//   N  a call without an answer for the script: debug, log (ScriptCall)
//   D  the result of the script
//   F  the script failed: {message, stack}
//   B  the result is no JSON: a JSON text that says why
//   T  the result is too big

import { parentPort } from 'node:worker_threads';

import { SCRIPT_LIMITS } from '../types';
import { type EndMessage, ENGINE_STOPPED, type WorkerMessage } from './protocol';

/** The name of the script in the stack of an error, for example "step.ts:3" or "step.py", line 3. */
const LINE = /step\.(?:ts:|py", line )(\d+)/g;

/** The driver cuts both texts. As JSON, one character can have six. */
const MAX_PROBLEM_LENGTH = 13 * SCRIPT_LIMITS.errorLength;

const TOO_BIG_ENTRY = '{"name":"log","text":"A debug value over 1 MB is left out."}';

function readText(data: string): string {
  try {
    return String(JSON.parse(data.slice(0, MAX_PROBLEM_LENGTH)));
  } catch {
    return 'Unknown reason.';
  }
}

/** A script can write this data itself, so it can be anything. */
function readProblem(data: string): { message: string; stack: string } | undefined {
  if (data.length > MAX_PROBLEM_LENGTH) {
    return undefined;
  }
  try {
    const { message, stack = '' } = JSON.parse(data) as Record<string, unknown>;
    return typeof message === 'string' && typeof stack === 'string'
      ? { message, stack }
      : undefined;
  } catch {
    return undefined;
  }
}

export class Outbox {
  /** The script ended. Nothing goes out after this. */
  ended = false;
  private readonly open = new Map<number, { bytes: number; waits: boolean }>();
  private openBytes = 0;
  private lastId = 0;
  private readonly lineOf: 'first' | 'last';

  /** lineOf: where the stack of the engine has the place of the error. */
  constructor(lineOf: 'first' | 'last') {
    this.lineOf = lineOf;
  }

  /** The script waits for at least one answer. */
  get waiting(): boolean {
    return [...this.open.values()].some(({ waits }) => waits);
  }

  /** Returns the id of a call, 0 for a text that is no call, or why the call did not go out. */
  say(text: string): number | string {
    const data = text.slice(1);
    switch (text[0]) {
      case 'C':
        return this.call(data, true);
      case 'N':
        return this.call(data, false);
      case 'D':
        this.endWith(
          Buffer.byteLength(data) > SCRIPT_LIMITS.resultBytes
            ? { type: 'tooBig' }
            : { type: 'done', json: data },
        );
        return 0;
      case 'F':
        this.fail(data);
        return 0;
      case 'B':
        this.end({ type: 'broken', message: `The result is no JSON: ${readText(data)}` });
        return 0;
      case 'T':
        this.end({ type: 'tooBig' });
        return 0;
      default:
        return 0;
    }
  }

  end(message: EndMessage): void {
    this.endWith(message);
  }

  /** The engine itself threw an error. Its text can have parts of a script. */
  stopped(error: unknown): void {
    const text = (error instanceof Error && error.message) || 'Unknown reason.';
    this.end({
      type: 'broken',
      message: `${ENGINE_STOPPED} ${text.slice(0, SCRIPT_LIMITS.errorLength)}`,
    });
  }

  /** The extension answered this call. Returns whether the script waits for it. */
  answered(id: number): boolean {
    const call = this.open.get(id);
    this.open.delete(id);
    this.openBytes -= call?.bytes ?? 0;
    return call?.waits === true && !this.ended;
  }

  private call(data: string, waits: boolean): number | string {
    const bytes = Buffer.byteLength(data);
    if (this.ended) {
      return 'The script has ended.';
    }
    if (bytes > SCRIPT_LIMITS.resultBytes) {
      if (!waits) {
        this.call(TOO_BIG_ENTRY, false);
      }
      return 'One call can have at most 1 MB of data.';
    }
    if (
      this.open.size >= SCRIPT_LIMITS.openCalls ||
      this.openBytes + bytes > SCRIPT_LIMITS.openCallBytes
    ) {
      return 'Too many calls at the same time. Is an "await" missing?';
    }
    const id = ++this.lastId;
    this.open.set(id, { bytes, waits });
    this.openBytes += bytes;
    this.post({ type: 'call', id, json: data });
    return id;
  }

  private fail(data: string): void {
    const problem = readProblem(data);
    if (problem === undefined) {
      this.end({ type: 'broken', message: 'The error of the script cannot be read.' });
      return;
    }
    const { message, stack } = problem;
    const places = [...stack.matchAll(LINE)];
    const line = Number(places.at(this.lineOf === 'first' ? 0 : -1)?.[1]);
    this.end({ type: 'failed', message, ...(line > 0 ? { line } : {}) });
  }

  private endWith(message: WorkerMessage): void {
    if (!this.ended) {
      this.ended = true;
      try {
        this.post(message);
      } catch {
        // Without an end, the step would run until its time limit.
        this.post({ type: 'broken', message: 'The result of the script cannot be sent.' });
      }
    }
  }

  private post(message: WorkerMessage): void {
    parentPort?.postMessage(message);
  }
}
