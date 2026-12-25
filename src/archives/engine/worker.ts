// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Entry of dist/archiveWorker.js. Runs one 7-Zip job (workerData) in an own worker_threads
// Worker: 7-Zip blocks its thread, and Cancel stops the Worker.

import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

import { type SevenZipFactory, type SevenZipJob, errorText, runJob } from './core';

export type WorkerMessage =
  | { type: 'progress'; percent: number }
  | { type: 'done'; result: Awaited<ReturnType<typeof runJob>> }
  | { type: 'error'; message: string };

function post(message: WorkerMessage): void {
  parentPort?.postMessage(message);
}

async function main(job: SevenZipJob): Promise<void> {
  try {
    // Loaded at run time from dist/sevenzip/, so esbuild does not bundle it (LGPL).
    const load = createRequire(__filename);
    const factory = load('./sevenzip/sevenzip-wasm.js') as SevenZipFactory;
    const result = await runJob(factory, job, (percent) => {
      post({ type: 'progress', percent });
    });
    post({ type: 'done', result });
  } catch (error) {
    post({ type: 'error', message: errorText(error) });
  }
}

void main(workerData as SevenZipJob);
