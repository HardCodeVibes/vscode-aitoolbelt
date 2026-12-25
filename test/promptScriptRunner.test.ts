// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resultToText, runPromptScript, ScriptError } from '../src/prompts/scriptRunner';

const dir = mkdtempSync(join(tmpdir(), 'aitoolbelt-script-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const host = {
  readText: (f: string) => readFile(f, 'utf8'),
  vscode: { version: 'test' },
};

function script(name: string, code: string): string {
  const file = join(dir, name);
  writeFileSync(file, code);
  return file;
}

function never(): {
  isCancellationRequested: boolean;
  onCancellationRequested(cb: () => void): unknown;
} {
  return { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
}

/**
 * Runs a script and waits until it can be cancelled. The runner registers the callback only when the
 * script runs, so no fixed waiting time is needed.
 */
async function startCancellable(
  file: string,
  ctx: unknown,
): Promise<{ result: Promise<unknown>; cancel: () => void }> {
  let result: Promise<unknown> = Promise.resolve();
  const cancel = await new Promise<() => void>((started) => {
    const token = {
      isCancellationRequested: false,
      onCancellationRequested(cb: () => void) {
        started(cb);
        return { dispose() {} };
      },
    };
    result = runPromptScript(file, ctx, host, token).catch((e: unknown) => e);
  });
  return { result, cancel };
}

describe('runPromptScript', () => {
  it('runs a TypeScript script with imports and types', async () => {
    const file = script(
      'a.ts',
      `import os from 'node:os';
import vscode from 'vscode';
export async function execute(ctx: unknown): Promise<string> {
  const n: number = 1;
  return vscode.version + typeof os.cpus + (n > 5 ? 'x' : '');
}`,
    );
    expect(await runPromptScript(file, {}, host)).toBe('testfunction');
  });

  it('gives host.vscode for default and namespace imports', async () => {
    const file = script(
      'ns.ts',
      `import * as ns from 'vscode';
import d from 'vscode';
export function execute() { return ns.version + d.version; }`,
    );
    expect(await runPromptScript(file, {}, host)).toBe('testtest');
  });

  it('runs a JavaScript script with CommonJS exports', async () => {
    const file = script('c.js', "module.exports = { execute: () => 'cjs' };");
    expect(await runPromptScript(file, {}, host)).toBe('cjs');
  });

  it('loads relative imports and does not cache between runs', async () => {
    const helper = script('helper.ts', "export const v: string = 'one';");
    const file = script(
      'b.ts',
      "import { v } from './helper';\nexport function execute() { return v; }",
    );
    expect(await runPromptScript(file, {}, host)).toBe('one');
    writeFileSync(helper, "export const v: string = 'two';");
    expect(await runPromptScript(file, {}, host)).toBe('two');
  });

  it('passes ctx unchanged', async () => {
    const file = script('ctx.ts', 'export function execute(ctx: unknown) { return ctx; }');
    const ctx = { a: 1 };
    expect(await runPromptScript(file, ctx, host)).toBe(JSON.stringify(ctx, null, 2));
  });

  it('fails when execute is missing or not a function', async () => {
    const none = script('none.ts', 'export const x = 1;');
    await expect(runPromptScript(none, {}, host)).rejects.toThrow(
      'The script has no exported function execute(ctx).',
    );
    const error = await runPromptScript(none, {}, host).catch((e: unknown) => e);
    // The id lets the extension translate the text.
    expect((error as ScriptError).messageId).toBe('noExecute');
    const notFn = script('notfn.ts', 'export const execute = 5;');
    await expect(runPromptScript(notFn, {}, host)).rejects.toThrow(
      'The script has no exported function execute(ctx).',
    );
  });

  it('reports a syntax error with the line', async () => {
    const file = script('bad.ts', 'export function execute() {\n  return (1 +;\n}');
    const error = await runPromptScript(file, {}, host).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).line).toBe(2);
    expect((error as ScriptError).file).toBe(file);
  });

  it('keeps the message of a thrown Error and the cause', async () => {
    const file = script('err.ts', "export function execute() { throw new Error('boom'); }");
    const error = await runPromptScript(file, {}, host).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).message).toBe('boom');
    expect((error as ScriptError).cause).toBeInstanceOf(Error);
  });

  it('uses the text of a thrown non-Error value', async () => {
    const file = script('thr.ts', "export function execute() { throw 'x'; }");
    const error = await runPromptScript(file, {}, host).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).message).toBe('x');
  });

  it('ends the waiting when the token is cancelled', async () => {
    const file = script('hang.ts', 'export function execute() { return new Promise(() => {}); }');
    const { result, cancel } = await startCancellable(file, {});
    cancel();
    const error = await result;
    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).message).toBe('The script was cancelled.');
  });

  it('does not run the script when the token is already cancelled', async () => {
    const marker = join(dir, 'ran.txt');
    const file = script(
      'pre.ts',
      `import { writeFileSync } from 'node:fs';
export function execute() { writeFileSync(${JSON.stringify(marker)}, 'x'); return 'x'; }`,
    );
    const token = { isCancellationRequested: true, onCancellationRequested: () => ({}) };
    await expect(runPromptScript(file, {}, host, token)).rejects.toThrow(
      'The script was cancelled.',
    );
    expect(existsSync(marker)).toBe(false);
  });

  it('has no unhandled rejection when a late script fails after cancel', async () => {
    const file = script(
      'late.ts',
      'export function execute(ctx: { late: Promise<string> }) { return ctx.late; }',
    );
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    try {
      let failLate: (error: Error) => void = () => {};
      const late = new Promise<string>((_resolve, reject) => {
        failLate = reject;
      });
      const { result, cancel } = await startCancellable(file, { late });
      cancel();
      expect(((await result) as Error).message).toBe('The script was cancelled.');
      failLate(new Error('late'));
      // Node.js reports unhandled rejections before the next setImmediate.
      await new Promise((r) => setImmediate(r));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('ignores require text in comments and strings', async () => {
    const file = script(
      'look.ts',
      `// old: require('./gone')
const s = "require('./gone')";
export function execute() { if (false) { import('./gone'); } return s.length > 0 ? 'ok' : ''; }`,
    );
    expect(await runPromptScript(file, {}, host)).toBe('ok');
  });

  it('gives a clear error for a missing import that runs', async () => {
    const file = script(
      'miss.ts',
      "import { x } from './gone';\nexport function execute() { return String(x); }",
    );
    await expect(runPromptScript(file, {}, host)).rejects.toThrow(
      "Cannot find the module './gone'.",
    );
  });

  it('works with a token that is never cancelled', async () => {
    const file = script('ok.ts', "export function execute() { return 'ok'; }");
    expect(await runPromptScript(file, {}, host, never())).toBe('ok');
  });

  it('awaits a Promise of an object and returns JSON', async () => {
    const file = script('obj.ts', 'export async function execute() { return { a: 1 }; }');
    expect(await runPromptScript(file, {}, host)).toBe('{\n  "a": 1\n}');
  });

  it('reports a missing script file', async () => {
    await expect(runPromptScript(join(dir, 'missing.ts'), {}, host)).rejects.toBeInstanceOf(
      ScriptError,
    );
  });
});

describe('resultToText', () => {
  it('converts values to text', () => {
    expect(resultToText('s')).toBe('s');
    expect(resultToText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(resultToText([1])).toBe('[\n  1\n]');
    expect(resultToText(null)).toBe('');
    expect(resultToText(undefined)).toBe('');
    expect(resultToText(42)).toBe('42');
    expect(resultToText(new TextEncoder().encode('ä'))).toBe('ä');
  });

  it('always returns a string, also when JSON.stringify gives undefined', () => {
    expect(resultToText({ toJSON: () => undefined })).toBe('');
    const list = Object.assign([1], { toJSON: () => undefined });
    expect(resultToText(list)).toBe('');
  });
});
