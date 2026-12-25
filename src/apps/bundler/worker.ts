// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Entry of dist/appBundler.js. Runs in an own worker_threads Worker, never in the
// extension host: the esbuild-wasm browser build needs a global self, and a build
// must not block the extension host.
// node:fs is allowed here (CLAUDE.md section 9): the extension runs where the files are.

import { readFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { parentPort } from 'node:worker_threads';
import type * as esbuild from 'esbuild-wasm';

import {
  type BundleRequest,
  type BundleResponse,
  type EsbuildApi,
  compileWasm,
  runBundle,
} from './core';
import type { BundleFs } from './resolve';

const nodeFs: BundleFs = {
  async readFile(p) {
    try {
      return await readFile(p);
    } catch {
      return undefined;
    }
  },
  async isFile(p) {
    try {
      return (await stat(p)).isFile();
    } catch {
      return false;
    }
  },
  async realpath(p) {
    try {
      return await realpath(p);
    } catch {
      return p;
    }
  },
};

let ready: Promise<EsbuildApi> | undefined;

async function loadEsbuild(): Promise<EsbuildApi> {
  // The browser build looks for self when it loads. This is the Worker, not the extension host.
  (globalThis as { self?: unknown }).self = globalThis;
  const browser = (await import('esbuild-wasm/lib/browser.js')) as unknown as typeof esbuild;
  const wasm = readFileSync(path.join(__dirname, 'esbuild.wasm'));
  await browser.initialize({ wasmModule: compileWasm(wasm), worker: false });
  return browser;
}

function isRequest(value: unknown): value is BundleRequest {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { id, appRoot, nodeModules } = value as Record<string, unknown>;
  return (
    typeof id === 'number' &&
    typeof appRoot === 'string' &&
    Array.isArray(nodeModules) &&
    nodeModules.every((dir) => typeof dir === 'string')
  );
}

async function handle(request: BundleRequest): Promise<BundleResponse> {
  try {
    ready ??= loadEsbuild();
    const api = await ready;
    const result = await runBundle(
      api,
      { appRoot: request.appRoot, nodeModules: request.nodeModules },
      nodeFs,
      path,
    );
    return { id: request.id, result };
  } catch (error) {
    // Init failed: try again with the next request.
    ready = undefined;
    const text = error instanceof Error ? error.message : String(error);
    return { id: request.id, result: { ok: false, errors: [{ text }] } };
  }
}

parentPort?.on('message', (message: unknown) => {
  if (!isRequest(message)) {
    return;
  }
  void handle(message).then((response) => parentPort?.postMessage(response));
});
