// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Entry of dist/scriptWorker.mjs. Runs one script (workerData) in an own worker_threads Worker and
// answers nothing after its end. The extension ends the Worker.

// The order is important: see noMain.ts.
import './noMain';
import { parentPort, workerData } from 'node:worker_threads';

import type { CallAnswer, WorkerInput, WorkerMessage } from './protocol';
import { startPython } from './python';
import { startTypeScript } from './typescript';

/** Gives the script the answer to a call. "json" is the value, or the text of the error. */
export type GiveAnswer = (id: number, ok: boolean, json: Uint8Array) => void;

const job = JSON.parse(workerData as string) as WorkerInput;
const start = job.language === 'python' ? startPython : startTypeScript;

void start(job).then(({ answer, outbox }) => {
  parentPort?.on('message', ({ id, failed, json }: CallAnswer) => {
    if (outbox.answered(id)) {
      answer(id, !failed, json);
    }
    const read: WorkerMessage = { type: 'read', id };
    parentPort?.postMessage(read);
  });
});
