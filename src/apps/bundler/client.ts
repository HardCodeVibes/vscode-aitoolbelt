// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Talks to the bundler Worker (dist/appBundler.js). One long-lived Worker for all builds:
// esbuild-wasm starts once. A crashed or stuck Worker is replaced on the next call.
// No vscode import: tests use a fake Worker file.

import * as path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { BundleFail, BundleOk, BundleRequest, BundleResponse } from './core';

export type { BundleError, BundleFail, BundleOk } from './core';

/** A build that takes longer than this fails, and the Worker is stopped. */
export const BUNDLE_TIMEOUT_MS = 60_000;

interface Pending {
  resolve(result: BundleOk | BundleFail): void;
  timer: ReturnType<typeof setTimeout>;
}

function fail(text: string): BundleFail {
  return { ok: false, errors: [{ text }] };
}

function isResponse(value: unknown): value is BundleResponse {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { id, result } = value as Record<string, unknown>;
  return typeof id === 'number' && typeof result === 'object' && result !== null;
}

export class BundlerClient {
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(
    private readonly workerFile: string,
    private readonly timeoutMs: number = BUNDLE_TIMEOUT_MS,
  ) {}

  /** Bundles <appRoot>/view.tsx. Never throws: problems come back as BundleFail. */
  bundle(appRoot: string, nodeModules: readonly string[]): Promise<BundleOk | BundleFail> {
    let worker: Worker;
    try {
      worker = this.getWorker();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return Promise.resolve(fail(`Could not start the bundler: ${text}`));
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(fail(`Bundling took longer than ${String(this.timeoutMs / 1000)} seconds.`));
        // The Worker may hang: stop it. The next call starts a new one.
        this.stopWorker('The bundler was restarted.');
      }, this.timeoutMs);
      this.pending.set(id, { resolve, timer });
      const request: BundleRequest = { id, appRoot, nodeModules: [...nodeModules] };
      worker.postMessage(request);
    });
  }

  /** Stops the Worker. Open builds fail. */
  dispose(): void {
    this.stopWorker('The bundler was stopped.');
  }

  private getWorker(): Worker {
    if (this.worker !== undefined) {
      return this.worker;
    }
    const worker = new Worker(this.workerFile);
    // The Worker must not keep the process alive on its own.
    worker.unref();
    worker.on('message', (message: unknown) => {
      if (!isResponse(message)) {
        return;
      }
      const entry = this.pending.get(message.id);
      if (entry === undefined) {
        return;
      }
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      entry.resolve(message.result);
    });
    worker.on('error', (error: unknown) => {
      const text = error instanceof Error ? error.message : String(error);
      this.onWorkerGone(worker, `The bundler crashed: ${text}`);
    });
    worker.on('exit', (code) => {
      this.onWorkerGone(worker, `The bundler stopped with exit code ${String(code)}.`);
    });
    this.worker = worker;
    return worker;
  }

  private onWorkerGone(worker: Worker, text: string): void {
    if (this.worker !== worker) {
      return;
    }
    this.worker = undefined;
    this.failAll(text);
  }

  private stopWorker(text: string): void {
    const worker = this.worker;
    this.worker = undefined;
    this.failAll(text);
    if (worker !== undefined) {
      void worker.terminate();
    }
  }

  private failAll(text: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve(fail(text));
      this.pending.delete(id);
    }
  }
}

let shared: BundlerClient | undefined;

/**
 * Bundles view.tsx of an app in the shared bundler Worker.
 * workerFile: dist/appBundler.js; by default next to this file (dist/extension.js).
 */
export function bundleView(
  appRoot: string,
  nodeModules: readonly string[],
  workerFile?: string,
): Promise<BundleOk | BundleFail> {
  shared ??= new BundlerClient(workerFile ?? path.join(__dirname, 'appBundler.js'));
  return shared.bundle(appRoot, nodeModules);
}

/** Stops the shared bundler Worker (on deactivate). */
export function disposeBundler(): void {
  shared?.dispose();
  shared = undefined;
}
