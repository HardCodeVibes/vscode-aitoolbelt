// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Bundles view.tsx of an app with the esbuild-wasm API that is given in.
// The Worker (worker.ts) gives the browser build and node:fs; tests give an in-memory fs.

import type * as path from 'node:path';
import type * as esbuild from 'esbuild-wasm';

import {
  ENTRY_ID,
  NAMESPACE_APP,
  NAMESPACE_SHARED,
  NAMESPACE_VIRTUAL,
  createAppPlugin,
} from './plugin';
import type { BundleFs, BundleRoots } from './resolve';

export interface BundleOk {
  ok: true;
  js: string;
  css: string;
}

export interface BundleError {
  /** Real path of the file (no namespace). */
  file?: string;
  /** 1-based. */
  line?: number;
  /** 1-based. */
  column?: number;
  text: string;
}

export interface BundleFail {
  ok: false;
  errors: BundleError[];
}

/** A message from the extension to the bundler Worker. */
export interface BundleRequest {
  id: number;
  appRoot: string;
  nodeModules: readonly string[];
}

/** The answer of the bundler Worker. */
export interface BundleResponse {
  id: number;
  result: BundleOk | BundleFail;
}

interface WasmGlobal {
  WebAssembly: { Module: new (bytes: Uint8Array) => WebAssembly.Module };
}

/**
 * Compiles esbuild.wasm for initialize({ wasmModule }). Node.js has WebAssembly, but the
 * TypeScript lib of this project has no DOM types, so the value comes from globalThis.
 */
export function compileWasm(bytes: Uint8Array): WebAssembly.Module {
  return new (globalThis as unknown as WasmGlobal).WebAssembly.Module(bytes);
}

/** The part of the esbuild API that the bundler needs. */
export type EsbuildApi = Pick<typeof esbuild, 'build'>;

const NAMESPACE_PREFIX = `${NAMESPACE_APP}:`;
const OTHER_PREFIXES = [`${NAMESPACE_SHARED}:`, `${NAMESPACE_VIRTUAL}:`];

/** Maps an esbuild message to a BundleError with the real file path. */
export function toBundleError(message: esbuild.PartialMessage): BundleError {
  const error: BundleError = { text: message.text ?? 'Unknown error.' };
  const location = message.location;
  if (location === null || location === undefined) {
    return error;
  }
  // esbuild writes files of a plugin namespace as "<namespace>:<path>".
  let file = location.file;
  if (file?.startsWith(NAMESPACE_PREFIX)) {
    file = file.slice(NAMESPACE_PREFIX.length);
  } else if (OTHER_PREFIXES.some((prefix) => file?.startsWith(prefix))) {
    file = undefined;
  }
  if (file !== undefined && file !== '') {
    error.file = file;
  }
  if (location.line !== undefined) {
    error.line = location.line;
  }
  if (location.column !== undefined) {
    error.column = location.column + 1;
  }
  return error;
}

function hasErrors(value: unknown): value is { errors: esbuild.Message[] } {
  return (
    typeof value === 'object' && value !== null && 'errors' in value && Array.isArray(value.errors)
  );
}

/** Bundles <appRoot>/view.tsx into one IIFE JS and one CSS text. */
export async function runBundle(
  api: EsbuildApi,
  options: BundleRoots,
  fs: BundleFs,
  pathApi: typeof path,
): Promise<BundleOk | BundleFail> {
  try {
    const result = await api.build({
      entryPoints: [ENTRY_ID],
      bundle: true,
      write: false,
      format: 'iife',
      jsx: 'automatic',
      target: 'chrome120',
      define: { 'process.env.NODE_ENV': '"production"' },
      // Virtual output paths: the files stay in memory.
      outfile: 'app.js',
      logLevel: 'silent',
      plugins: [createAppPlugin(options, fs, pathApi)],
    });
    if (result.errors.length > 0) {
      return { ok: false, errors: result.errors.map(toBundleError) };
    }
    const js = result.outputFiles.find((out) => out.path.endsWith('.js'))?.text ?? '';
    const css = result.outputFiles.find((out) => out.path.endsWith('.css'))?.text ?? '';
    return { ok: true, js, css };
  } catch (error) {
    if (hasErrors(error) && error.errors.length > 0) {
      return { ok: false, errors: error.errors.map(toBundleError) };
    }
    return {
      ok: false,
      errors: [{ text: error instanceof Error ? error.message : String(error) }],
    };
  }
}
