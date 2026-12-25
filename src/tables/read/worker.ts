// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Entry of dist/tableWorker.js. Reads one table file in an own worker_threads Worker, keeps the data
// and answers calls about it: reading blocks its thread, and a large file must not fill the memory
// of the extension.

import { parentPort, workerData } from 'node:worker_threads';

import type { TableFormat } from '../formats';
import type { TableSource } from '../types';
import { asReadError, type ReadLimits, type ReadProblem } from './guard';
import { openTable } from './open';

export interface WorkerInput {
  bytes: Uint8Array;
  format: TableFormat;
  limits: ReadLimits;
}

export type TableCall =
  | { id: number; call: 'rows'; args: Parameters<TableSource['rows']> }
  | { id: number; call: 'search'; args: Parameters<TableSource['search']> };

/** The answer to the open has the id 0. */
export type TableAnswer =
  { id: number; result: unknown } | { id: number; error: string; problem: ReadProblem };

function post(message: TableAnswer): void {
  parentPort?.postMessage(message);
}

async function answer(id: number, work: () => Promise<unknown>): Promise<void> {
  try {
    post({ id, result: await work() });
  } catch (error) {
    const { message, problem, cause } = asReadError(error);
    post({ id, error: cause instanceof Error ? cause.message : message, problem });
  }
}

function run(source: TableSource, call: TableCall): Promise<unknown> {
  return call.call === 'rows' ? source.rows(...call.args) : source.search(...call.args);
}

void answer(0, async () => {
  const { bytes, format, limits } = workerData as WorkerInput;
  const source = await openTable(bytes, format, limits);
  // The listener keeps the Worker alive. Without it, a Worker that could not open ends.
  parentPort?.on('message', (call: TableCall) => {
    void answer(call.id, () => run(source, call));
  });
  return source.info;
});
