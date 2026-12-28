// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The calls of ctx in one script step, with their limits. The script is not trusted. What it gets is
 * real data, and what goes into the run is masked. Pure: no vscode import.
 */

import { createHash, createHmac } from 'node:crypto';

import type { ApiRequest } from '../api/build';
import { SendError } from '../api/send';
import type { ApiResponse } from '../api/types';
import { type ScriptCall, ScriptCallError, type ScriptHost } from './engine/client';
import type { RunMask } from './runMask';
import { RUN_LIMITS, StepError, type ScriptRequestRun, type StepRun } from './runTypes';
import { scriptRequestText } from './scriptRequest';
import { toStepResult } from './stepValues';
import { type Json, SCRIPT_LIMITS, type WorkflowField } from './types';

type CallOf<Name extends ScriptCall['name']> = Extract<ScriptCall, { name: Name }>;

const ALGORITHMS: readonly string[] = ['sha1', 'sha256', 'sha512', 'md5'];
/** The longest time of a timer in Node.js. The time limit of the step ends the wait before. */
const MAX_TIMER_MS = 2 ** 31 - 1;
const CANCELLED = 'Cancelled.';

export interface ScriptCallsContext {
  /** "fields" of the workflow. */
  fields: readonly WorkflowField[];
  /** The markers of this run of the step. */
  markers: Readonly<Record<string, string>>;
  /** The full values, also of secrets. */
  values: Readonly<Record<string, string>>;
  mask: RunMask;
  /** Aborts when the step ends in any way. */
  signal: AbortSignal;
  /** Throws a StepError. */
  build: (text: string) => ApiRequest;
  /** Checks the host, asks for secrets and sends. */
  send: (request: ApiRequest) => Promise<ApiResponse>;
  /** Gets each request before it is sent, and again with its answer, before the script has it. */
  exchanged: (request: ApiRequest, response?: ApiResponse) => void;
  /** Gets each result of ctx.hmac with a secret as key, before the script has it. */
  signed: (signature: string) => void;
  /** The run of the step has new data. */
  changed: () => void;
}

/** The start of a text, without a broken character at the end. */
export function cutText(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text);
  return bytes.length <= maxBytes
    ? text
    : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, maxBytes), {
        stream: true,
      });
}

export class ScriptCalls implements ScriptHost {
  private readonly pending = new Set<Promise<Json>>();
  private readonly requests: ScriptRequestRun[] = [];
  private logBytes = 0;
  private logLines = 0;
  private isLogFull = false;
  private isDebugFull = false;

  constructor(
    private readonly run: StepRun,
    private readonly context: ScriptCallsContext,
  ) {}

  call(call: ScriptCall): Promise<Json> {
    const answer = this.answer(call);
    this.pending.add(answer);
    const done = (): void => {
      this.pending.delete(answer);
    };
    answer.then(done, done);
    return answer;
  }

  /** Waits for calls that the script did not wait for. The signal must be aborted before. */
  async end(): Promise<void> {
    await Promise.allSettled(this.pending);
  }

  private async answer(call: ScriptCall): Promise<Json> {
    if (this.context.signal.aborted) {
      throw new ScriptCallError(CANCELLED);
    }
    switch (call.name) {
      case 'request':
        return this.request(call);
      case 'debug':
        this.debug(call);
        return null;
      case 'log':
        this.log(call.text);
        return null;
      case 'sleep':
        await this.sleep(call.ms);
        return null;
      case 'hash':
        this.refuseMarkers(call.text);
        return createHash(algorithmOf(call)).update(call.text).digest(call.encoding);
      case 'hmac': {
        this.refuseMarkers(call.text);
        const signature = createHmac(algorithmOf(call), this.keyOf(call.key))
          .update(call.text)
          .digest(call.encoding);
        if (typeof call.key !== 'string') {
          this.context.signed(signature);
        }
        return signature;
      }
    }
  }

  private async request(call: CallOf<'request'>): Promise<Json> {
    if (this.requests.length >= SCRIPT_LIMITS.requests) {
      throw new ScriptCallError(
        `A script can send at most ${String(SCRIPT_LIMITS.requests)} requests.`,
      );
    }
    const { fields, markers, build, send, exchanged } = this.context;
    const start = performance.now();
    const entry: ScriptRequestRun = {
      method: this.shown(call.method),
      url: this.shown(call.address),
      durationMs: 0,
    };
    this.requests.push(entry);
    this.run.requests = this.requests;
    this.context.changed();
    try {
      const request = build(scriptRequestText(call, fields, markers));
      entry.method = this.shown(request.method);
      entry.url = this.shown(request.url);
      for (const { name } of request.secretNames) {
        this.secretValue(name);
      }
      // A request without an answer has credentials too.
      exchanged(request);
      const response = await send(request);
      exchanged(request, response);
      entry.status = response.status;
      return toStepResult(response);
    } catch (error) {
      entry.error = this.messageOf(error);
      throw new ScriptCallError(entry.error);
    } finally {
      entry.durationMs = Math.round(performance.now() - start);
      this.context.changed();
    }
  }

  private debug({ key, value }: CallOf<'debug'>): void {
    const max = SCRIPT_LIMITS.debugEntries;
    if (this.run.debug.length >= max) {
      if (!this.isDebugFull) {
        this.isDebugFull = true;
        this.note(`There are more than ${String(max)} debug entries. The others are not saved.`);
      }
      return;
    }
    const name = this.shown(key);
    // Masked before it is cut: a part of a secret would not be found.
    const masked = this.context.mask.data(value);
    const json = JSON.stringify(masked);
    if (Buffer.byteLength(json) > SCRIPT_LIMITS.debugBytes) {
      const text = typeof masked === 'string' ? masked : json;
      this.run.debug.push({ name, value: cutText(text, SCRIPT_LIMITS.debugBytes) });
      this.note(
        `The debug value "${name}" is larger than 64 KB. Only its start is saved, as text.`,
      );
    } else {
      this.run.debug.push({ name, value: masked });
      this.context.changed();
    }
  }

  private log(text: string): void {
    if (this.isLogFull) {
      return;
    }
    const line = this.context.mask.text(text);
    this.logLines++;
    this.logBytes += Buffer.byteLength(line);
    if (this.logLines > RUN_LIMITS.logLines || this.logBytes > RUN_LIMITS.logBytes) {
      this.isLogFull = true;
      this.note('The log is full: 1000 lines or 1 MB. The rest is not saved.');
    } else {
      this.run.log.push(line);
      this.context.changed();
    }
  }

  /** A line of the extension. It does not count for the limit. */
  private note(line: string): void {
    this.run.log.push(line);
    this.context.changed();
  }

  private sleep(ms: number): Promise<void> {
    const { signal } = this.context;
    return new Promise((resolve, reject) => {
      const cancel = (): void => {
        clearTimeout(timer);
        reject(new ScriptCallError(CANCELLED));
      };
      const timer = setTimeout(
        () => {
          signal.removeEventListener('abort', cancel);
          resolve();
        },
        Math.min(ms, MAX_TIMER_MS),
      );
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  private keyOf(key: CallOf<'hmac'>['key']): string {
    if (typeof key === 'string') {
      this.refuseMarkers(key);
      return key;
    }
    // Only "secret" and "env" of "fields" have a marker.
    if (!Object.hasOwn(this.context.markers, key.secret)) {
      throw new ScriptCallError(
        `There is no secret "${this.shown(key.secret)}" in "fields" of the workflow.`,
      );
    }
    return this.secretValue(key.secret);
  }

  /** An empty value would give a wrong signature or login without a message. */
  private secretValue(name: string): string {
    const { values } = this.context;
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined || value === '') {
      throw new ScriptCallError(`The secret "${name}" is empty.`);
    }
    return value;
  }

  /** The result would be wrong without a message: the marker is not the value. */
  private refuseMarkers(text: string): void {
    for (const [name, marker] of Object.entries(this.context.markers)) {
      if (text.includes(marker)) {
        throw new ScriptCallError(
          `ctx.secret("${name}") works only in requests. For a signature, use ctx.hmac with { secret: "${name}" } as key.`,
        );
      }
    }
  }

  private shown(text: string): string {
    return this.context.mask.text(text).slice(0, SCRIPT_LIMITS.errorLength);
  }

  /** For the script and for the run. The text of an unknown error can have anything. */
  private messageOf(error: unknown): string {
    // They have their own reason, also when it ended the step.
    if (error instanceof ScriptCallError || error instanceof StepError) {
      return this.shown(error.message);
    }
    if (this.context.signal.aborted) {
      return CANCELLED;
    }
    return error instanceof SendError ? this.shown(error.message) : 'The call failed.';
  }
}

function algorithmOf({ algorithm }: { algorithm: string }): string {
  if (!ALGORITHMS.includes(algorithm)) {
    throw new ScriptCallError(
      `The algorithm "${algorithm.slice(0, 100)}" is not known. Use ${ALGORITHMS.join(', ')}.`,
    );
  }
  return algorithm;
}
