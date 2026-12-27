// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Builds the Worker of scripts once per test file, into a folder without node_modules.

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import * as esbuild from 'esbuild';
import { afterAll, beforeAll } from 'vitest';

import { copyEngines, scriptWorkerOptions } from '../../scripts/build/scriptWorker';
import {
  runScript,
  type ScriptCall,
  type ScriptHost,
  type ScriptResult,
} from '../../src/workflows/engine/client';
import type { Json, ScriptLanguage } from '../../src/workflows/types';

export const ROOT = path.join(__dirname, '..', '..');

export interface RunOptions {
  steps?: Record<string, Json>;
  values?: Record<string, string>;
  secrets?: Record<string, string>;
  /** Answers all calls. Without it, the answer is null. */
  call?: (call: ScriptCall) => Json | Promise<Json>;
  signal?: AbortSignal;
}

export interface ProcessOptions {
  /** Cancels the script after this time. Without it, the script must end alone. */
  abortAfter?: number;
  /** Each request gets a text with this many characters. */
  answerLength?: number;
}

export interface ProcessRun {
  /** undefined when the process died, which is what these tests look for. */
  result: ScriptResult | undefined;
  /** The most memory of the process, in MB. */
  rss: number;
  /** The longest time in which the process could not do anything else, in milliseconds. */
  blocked: number;
  errors: string;
}

/** Runs one job, writes the result as JSON, and stops itself before it needs the whole memory. */
const RUNNER = `import { readFileSync } from 'node:fs';
import { runScript } from './client.mjs';
const { file, job, abortAfter, answerLength } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
let rss = 0, blocked = 0, last = performance.now();
const look = () => {
  const now = performance.now();
  blocked = Math.max(blocked, now - last - 10);
  last = now;
  rss = Math.max(rss, process.memoryUsage().rss / 1024 / 1024);
  if (rss > 1800) { console.error('too much memory'); process.exit(9); }
};
const timer = setInterval(look, 10);
const signal = abortAfter === undefined ? new AbortController().signal : AbortSignal.timeout(abortAfter);
const call = async ({ name }) => (name === 'request' ? 'x'.repeat(answerLength ?? 1) : null);
const result = await runScript(file, job, { call }, signal);
look();
clearInterval(timer);
console.log(JSON.stringify({ result, rss, blocked }));
`;

export interface BuiltWorker {
  /** The same as run, in an own process: a script that ends the process must not end Vitest. */
  runInProcess(
    language: ScriptLanguage,
    script: string,
    options?: ProcessOptions,
  ): Promise<ProcessRun>;
  /** Known when the tests run. */
  readonly folder: string;
  readonly file: string;
  run(language: ScriptLanguage, script: string, options?: RunOptions): Promise<ScriptResult>;
}

export function useScriptWorker(): BuiltWorker {
  let folder = '';
  let runs = 0;
  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'script-worker-'));
    await esbuild.build({
      ...scriptWorkerOptions(ROOT),
      outfile: path.join(folder, 'scriptWorker.mjs'),
      logLevel: 'error',
    });
    copyEngines(ROOT, folder);
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'src/workflows/engine/client.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      outfile: path.join(folder, 'client.mjs'),
      logLevel: 'error',
    });
    await writeFile(path.join(folder, 'runner.mjs'), RUNNER);
  }, 60_000);
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });
  return {
    get folder() {
      return folder;
    },
    get file() {
      return path.join(folder, 'scriptWorker.mjs');
    },
    async runInProcess(language, script, options = {}) {
      const job = { language, script, input: { steps: {}, values: {}, secrets: {} } };
      const input = path.join(folder, `run${String(++runs)}.json`);
      await writeFile(input, JSON.stringify({ file: this.file, job, ...options }));
      return new Promise((resolve) => {
        const args = [path.join(folder, 'runner.mjs'), input];
        const limits = { timeout: 25_000, maxBuffer: 8 * 1024 * 1024 };
        execFile(process.execPath, args, limits, (error, stdout, stderr) => {
          const dead: ProcessRun = { result: undefined, rss: 0, blocked: 0, errors: stderr };
          resolve(error === null ? { ...(JSON.parse(stdout) as ProcessRun), errors: '' } : dead);
        });
      });
    },
    run(language, script, options = {}) {
      const { steps = {}, values = {}, secrets = {}, call } = options;
      const { signal = new AbortController().signal } = options;
      const host: ScriptHost = {
        call: async (message) => (call === undefined ? null : await call(message)),
      };
      const input = { steps, values, secrets };
      return runScript(this.file, { language, script, input }, host, signal);
    },
  };
}

/** A TypeScript script with this body of execute. */
export const typescript = (body: string): string =>
  `export async function execute(ctx: any) {\n${body}\n}`;

/** A Python script with this body of execute. */
export const python = (body: string): string =>
  `async def execute(ctx):\n${body
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n')}`;
