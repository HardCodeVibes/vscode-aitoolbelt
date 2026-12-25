// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Starts one Worker (dist/tableWorker.js) per open table and asks it for rows.
// No vscode import: tests use a fake Worker file.

import { Worker } from 'node:worker_threads';

import { CanceledError } from '../../archives/engine/client';
import { isAborted } from '../../utils/abort';
import type { TableFormat } from '../formats';
import type { Cell, TableInfo, TableSource } from '../types';
import { ReadError, type ReadLimits } from './guard';
import type { TableAnswer, TableCall, WorkerInput } from './worker';

export interface OpenOptions {
  workerFile: string;
  /** A whole ArrayBuffer is moved to the Worker: the caller cannot use these bytes again. */
  bytes: Uint8Array;
  format: TableFormat;
  limits: ReadLimits;
  signal?: AbortSignal;
  memoryMb?: number; // default 2048
}

const DEFAULT_MEMORY_MB = 2048;

interface Waiting {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

/** The calls to one Worker. After the Worker ended, all calls reject with the reason. */
class TableWorker {
  private readonly waiting = new Map<number, Waiting>();
  private ended: Error | undefined;
  private lastId = 0;
  private readonly worker: Worker;

  constructor(worker: Worker) {
    this.worker = worker;
    worker.on('message', (answer: TableAnswer) => {
      this.receive(answer);
    });
    worker.on('error', (error: Error & { code?: string }) => {
      const problem = error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'tooLarge' : 'damaged';
      void this.end(new ReadError(problem, { cause: error }));
    });
    worker.on('exit', (code) => {
      const cause = new Error(`The table Worker stopped with exit code ${String(code)}.`);
      void this.end(new ReadError('damaged', { cause }));
    });
  }

  /** The answer to the open, which the Worker sends on its own. */
  opened(): Promise<unknown> {
    return this.answerTo(0);
  }

  call<T>(call: TableCall['call'], args: TableCall['args']): Promise<T> {
    if (this.ended !== undefined) {
      return Promise.reject(this.ended);
    }
    const id = ++this.lastId;
    const result = this.answerTo(id);
    this.worker.postMessage({ id, call, args });
    return result as Promise<T>;
  }

  /** Rejects the calls only after the Worker ended. The first reason counts. */
  async end(reason: Error): Promise<void> {
    if (this.ended !== undefined) {
      return;
    }
    this.ended = reason;
    await this.worker.terminate();
    for (const { reject } of this.waiting.values()) {
      reject(reason);
    }
    this.waiting.clear();
  }

  /** Later calls reject with CanceledError, also after a crash. */
  dispose(): void {
    const reason = new CanceledError();
    void this.end(reason);
    this.ended = reason;
  }

  private answerTo(id: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
    });
  }

  private receive(answer: TableAnswer): void {
    const waiting = this.waiting.get(answer.id);
    if (waiting === undefined || this.ended !== undefined) {
      return;
    }
    this.waiting.delete(answer.id);
    if ('problem' in answer) {
      waiting.reject(new ReadError(answer.problem, { cause: new Error(answer.error) }));
    } else {
      waiting.resolve(answer.result);
    }
  }
}

/** Moving a view into a larger buffer (for example a Buffer of the pool) would break other data. */
function movable(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const { buffer } = bytes;
  return buffer instanceof ArrayBuffer && bytes.byteLength === buffer.byteLength
    ? new Uint8Array(buffer)
    : new Uint8Array(bytes);
}

/**
 * Rejects with ReadError, or with CanceledError of src/archives/engine/client.ts. Programming errors
 * (a relative worker file, bytes that were moved before) come as raw errors.
 */
export async function openInWorker(options: OpenOptions): Promise<TableSource> {
  const { workerFile, format, limits, signal, memoryMb = DEFAULT_MEMORY_MB } = options;
  if (isAborted(signal)) {
    throw new CanceledError();
  }
  const bytes = movable(options.bytes);
  const workerData: WorkerInput = { bytes, format, limits };
  const worker = new TableWorker(
    new Worker(workerFile, {
      workerData,
      transferList: [bytes.buffer],
      // Covers only the JavaScript heap. The limits in guard.ts protect the rest.
      resourceLimits: { maxOldGenerationSizeMb: memoryMb },
    }),
  );
  const onAbort = (): void => {
    void worker.end(new CanceledError());
  };
  signal?.addEventListener('abort', onAbort);
  let info: TableInfo;
  try {
    info = (await worker.opened()) as TableInfo;
  } catch (error) {
    await worker.end(new CanceledError());
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  // An abort after the answer to the open has already ended the Worker.
  if (isAborted(signal)) {
    await worker.end(new CanceledError());
    throw new CanceledError();
  }
  return {
    info,
    rows: (sheet, rows) => worker.call<Cell[][]>('rows', [sheet, rows]),
    search: (sheet, text, hasHeader) => worker.call<number[]>('search', [sheet, text, hasHeader]),
    dispose: () => {
      worker.dispose();
    },
  };
}
