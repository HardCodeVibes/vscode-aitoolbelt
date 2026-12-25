// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Starts one Worker (dist/archiveWorker.js) per 7-Zip job and stops it.
// No vscode import: tests use a fake Worker file.

import { Worker } from 'node:worker_threads';

import { type SevenZipJob, type SevenZipResult, hidePasswords } from './core';
import type { WorkerMessage } from './worker';

export interface EngineOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export type Engine = (job: SevenZipJob, options?: EngineOptions) => Promise<SevenZipResult>;

export class CanceledError extends Error {
  constructor() {
    super('Canceled.');
    this.name = 'CanceledError';
  }
}

/** One new Worker per call. Rejects with CanceledError on abort, with Error when the Worker dies. */
export function createEngine(workerFile: string): Engine {
  return (job, options = {}) =>
    new Promise((resolve, reject) => {
      const { signal, onProgress } = options;
      if (signal?.aborted === true) {
        reject(new CanceledError());
        return;
      }
      const worker = new Worker(workerFile, { workerData: job });
      let settled = false;
      // Settles only after the Worker ended: then it holds no file open.
      const finish = (settle: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        void worker.terminate().then(settle);
      };
      const fail = (text: string): void => {
        finish(() => {
          reject(new Error(hidePasswords(text, job.args)));
        });
      };
      const onAbort = (): void => {
        finish(() => {
          reject(new CanceledError());
        });
      };
      signal?.addEventListener('abort', onAbort);
      worker.on('message', (message: WorkerMessage) => {
        if (settled) {
          return;
        }
        if (message.type === 'progress') {
          try {
            onProgress?.(message.percent);
          } catch (error) {
            finish(() => {
              reject(error instanceof Error ? error : new Error(String(error)));
            });
          }
        } else if (message.type === 'done') {
          finish(() => {
            resolve(message.result);
          });
        } else {
          fail(message.message);
        }
      });
      worker.on('error', (error: unknown) => {
        fail(`7-Zip crashed: ${error instanceof Error ? error.message : String(error)}`);
      });
      worker.on('exit', (code) => {
        fail(`7-Zip stopped with exit code ${String(code)}.`);
      });
    });
}
