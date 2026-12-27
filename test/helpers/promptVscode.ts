// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fake VS Code of the prompt form and its fields: real files, dialogs, and cancel tokens.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { fakeVscode as uiVscode } from './boardUiVscode';
import { FakeEmitter } from './progressVscode';

class FakeCancellationTokenSource {
  private readonly emitter = new FakeEmitter();
  readonly token = {
    isCancellationRequested: false,
    onCancellationRequested: this.emitter.event,
  };

  cancel(): void {
    if (!this.token.isCancellationRequested) {
      this.token.isCancellationRequested = true;
      this.emitter.fire();
    }
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

export function fakeVscode(): Record<string, unknown> {
  return { ...uiVscode(), CancellationTokenSource: FakeCancellationTokenSource };
}

/** A workspaceState that keeps copies, like VS Code. */
export class MemoryState {
  readonly data = new Map<string, unknown>();
  get(key: string): unknown {
    return this.data.get(key);
  }
  update(key: string, value: unknown): Promise<void> {
    this.data.set(key, JSON.parse(JSON.stringify(value)));
    return Promise.resolve();
  }
}

export interface PromptFolders {
  root: string;
  /** The coding environment. */
  env: string;
  /** <env>/workspace/prompts */
  prompts: string;
  outside: string;
}

export function makeFolders(): PromptFolders {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'aitoolbelt-prompt-')));
  const env = path.join(root, 'env');
  const prompts = path.join(env, 'workspace', 'prompts');
  const outside = path.join(root, 'outside');
  mkdirSync(prompts, { recursive: true });
  mkdirSync(path.join(env, 'workspace', '.aitools'));
  mkdirSync(outside);
  writeFileSync(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
  return { root, env, prompts, outside };
}

/**
 * Writes a script that counts its runs in "<file>.runs". Run number n waits for the file
 * "<file>.go<n>" when `waits` is true. Its result is "run <n>".
 */
export function writeScript(file: string, waits = false): void {
  writeFileSync(
    file,
    [
      "import { appendFileSync, existsSync, readFileSync } from 'node:fs';",
      `const file = ${JSON.stringify(file)};`,
      'export async function execute() {',
      "  appendFileSync(file + '.runs', 'x');",
      "  const run = readFileSync(file + '.runs', 'utf8').length;",
      `  while (${String(waits)} && !existsSync(file + '.go' + run)) {`,
      '    await new Promise((resolve) => setTimeout(resolve, 5));',
      '  }',
      "  appendFileSync(file + '.ended', 'x');",
      "  return 'run ' + run;",
      '}',
    ].join('\n'),
  );
}

export const letRunEnd = (file: string, run: number): void => {
  writeFileSync(`${file}.go${String(run)}`, '');
};

export const wasRun = (file: string): boolean => existsSync(`${file}.runs`);
