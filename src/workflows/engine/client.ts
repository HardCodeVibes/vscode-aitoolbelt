// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Runs one script in an own Worker (dist/scriptWorker.mjs) and ends the Worker after it.
// No vscode import: tests use a fake Worker file.

import * as path from 'node:path';
import { Worker } from 'node:worker_threads';

import { type Json, SCRIPT_LIMITS, type ScriptLanguage } from '../types';
import {
  type CallAnswer,
  ENGINE_STOPPED,
  readWorkerMessage,
  type ScriptCall,
  type WorkerInput,
} from './protocol';
import { RequestQueue } from './requestQueue';

export type { ScriptCall } from './protocol';

export interface ScriptJob {
  language: ScriptLanguage;
  script: string;
  /** Plain JSON data: "steps" and "values" of ctx, and the markers that ctx.secret gives. */
  input: {
    steps: Record<string, Json>;
    values: Record<string, string>;
    /** Name of a field -> its random marker, never the value. */
    secrets: Record<string, string>;
  };
}

export interface ScriptHost {
  /**
   * The answer goes to the script. An error of the class ScriptCallError is thrown inside of the
   * script. The text of any other error stays here: it can have data that a script must not see.
   */
  call(call: ScriptCall): Promise<Json>;
}

export class ScriptCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScriptCallError';
  }
}

export type ScriptResult =
  | { ok: true; value: Json }
  | {
      ok: false;
      reason: 'failed' | 'broken' | 'tooBig' | 'cancelled';
      message: string;
      line?: number;
      /** The text comes from Node.js or the engine. It can have a path of the host. */
      internal?: true;
    };

/**
 * The JavaScript memory of the Worker. The engines have their own memory beside it. This is only for
 * emergencies: Node.js can end the whole process here, so a script must never fill this memory.
 */
const WORKER_HEAP_MB = 192;

/** Next to the Worker file. */
const WASM_FILES: Record<ScriptLanguage, string> = {
  typescript: 'quickjs.wasm',
  python: 'micropython.wasm',
};

const TOO_BIG = 'The script gave more than 1 MB of data at once.';

function startWorker(workerFile: string, job: ScriptJob): Worker {
  const input: WorkerInput = {
    language: job.language,
    script: job.script,
    input: JSON.stringify(job.input),
    wasmFile: path.join(path.dirname(workerFile), WASM_FILES[job.language]),
  };
  const worker = new Worker(workerFile, {
    workerData: JSON.stringify(input),
    // Nothing of the extension: no variables, no arguments, no input and output.
    env: {},
    argv: [],
    execArgv: [],
    stdin: true,
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
  });
  // Read and forget it. Else it stays in the memory.
  worker.stdout.resume();
  worker.stderr.resume();
  return worker;
}

/** Never rejects. */
async function answerOf(id: number, call: ScriptCall, host: ScriptHost): Promise<CallAnswer> {
  const answer = (failed: boolean, value: Json): CallAnswer => ({
    id,
    failed,
    json: new TextEncoder().encode(JSON.stringify(value)),
  });
  try {
    const good = answer(false, await host.call(call));
    return good.json.length > SCRIPT_LIMITS.answerBytes
      ? answer(true, 'The answer is too big for a script. At most 20 MB are possible.')
      : good;
  } catch (error) {
    return answer(true, error instanceof ScriptCallError ? error.message : 'The call failed.');
  }
}

/** Never rejects. After it resolves, the Worker is ended. */
export function runScript(
  workerFile: string,
  job: ScriptJob,
  host: ScriptHost,
  signal: AbortSignal,
): Promise<ScriptResult> {
  const cancelled: ScriptResult = { ok: false, reason: 'cancelled', message: 'Cancelled.' };
  const broken = (message: string): ScriptResult => ({ ok: false, reason: 'broken', message });
  const internal = (message: string): ScriptResult => ({
    ok: false,
    reason: 'broken',
    message,
    internal: true,
  });
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(cancelled);
      return;
    }
    if (Buffer.byteLength(job.script) > SCRIPT_LIMITS.scriptBytes) {
      resolve({ ok: false, reason: 'failed', message: 'A script can have at most 200 KB.' });
      return;
    }
    let worker: Worker;
    try {
      worker = startWorker(workerFile, job);
    } catch (error) {
      resolve(internal(`The script engine did not start: ${String(error)}`));
      return;
    }
    const send = (answer: CallAnswer): void => {
      if (!ended) {
        worker.postMessage(answer, [answer.json.buffer]);
      }
    };
    const requests = new RequestQueue(send);
    let ended = false;
    const end = (result: ScriptResult): void => {
      if (ended) {
        return;
      }
      ended = true;
      requests.end();
      signal.removeEventListener('abort', onAbort);
      const settle = (): void => {
        resolve(result);
      };
      worker.terminate().then(settle, settle);
    };
    const onAbort = (): void => {
      end(cancelled);
    };
    const receive = (received: unknown): void => {
      if (ended) {
        return;
      }
      const message = readWorkerMessage(received);
      switch (message?.type) {
        case 'call': {
          const { id, call } = message;
          const run = (): Promise<CallAnswer> => answerOf(id, call, host);
          // The other calls have small answers, and must not wait for a slow request.
          if (call.name === 'request') {
            requests.add(run);
          } else {
            void run().then(send);
          }
          break;
        }
        case 'read':
          requests.read(message.id);
          break;
        case 'done':
          end({ ok: true, value: message.value });
          break;
        case 'failed': {
          const { message: text, line } = message;
          end({
            ok: false,
            reason: 'failed',
            message: text,
            ...(line === undefined ? {} : { line }),
          });
          break;
        }
        case 'tooBig':
          end({ ok: false, reason: 'tooBig', message: TOO_BIG });
          break;
        case 'broken':
          // See "stopped" of the outbox.
          end(
            message.message.startsWith(ENGINE_STOPPED)
              ? internal(message.message)
              : broken(message.message),
          );
          break;
        case undefined:
          end(broken('The script engine sent a message that is not valid.'));
          break;
      }
    };
    signal.addEventListener('abort', onAbort);
    worker.on('message', receive);
    worker.on('messageerror', () => {
      receive(undefined);
    });
    worker.on('error', (error: Error & { code?: string }) => {
      end(
        error.code === 'ERR_WORKER_OUT_OF_MEMORY'
          ? broken('The script needs too much memory.')
          : internal(`${ENGINE_STOPPED} ${error.message}`),
      );
    });
    worker.on('exit', () => {
      end(broken('The script engine stopped.'));
    });
  });
}
