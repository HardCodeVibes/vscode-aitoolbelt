// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { execFile } from 'node:child_process';

export interface ExecResult {
  /** Exit code, or undefined if the program could not start or was stopped (timeout). */
  exitCode: number | undefined;
  stdout: string;
  stderr: string;
  /** True if the program was not found. */
  notFound: boolean;
}

/**
 * Runs a program without a shell and returns its output. Never throws.
 * Use it for short commands whose output the user does not need to see.
 * `input` is written to stdin.
 */
export function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    timeoutMs?: number;
    input?: string;
    /** Full environment of the program (replaces the one of the extension host). */
    env?: NodeJS.ProcessEnv;
    /** Stops the program when aborted. */
    signal?: AbortSignal;
  } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        timeout: options.timeoutMs ?? 30_000,
        windowsHide: true,
        maxBuffer: 20 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ exitCode: 0, stdout, stderr, notFound: false });
          return;
        }
        const code = (error as NodeJS.ErrnoException).code;
        resolve({
          exitCode: typeof error.code === 'number' ? error.code : undefined,
          stdout,
          stderr,
          notFound: code === 'ENOENT',
        });
      },
    );
    // Send the input (or nothing) and close stdin, so the program does not wait for it.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input ?? '');
  });
}

/** Like `runCommand`, for output that is not text. Longer output than `maxBytes` stops the program. */
export function runForBytes(
  command: string,
  args: string[],
  { timeoutMs, maxBytes }: { timeoutMs: number; maxBytes: number },
): Promise<{
  exitCode: number | undefined;
  stdout: Buffer;
  notFound: boolean;
  isTooLong: boolean;
}> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      { encoding: 'buffer', timeout: timeoutMs, windowsHide: true, maxBuffer: maxBytes },
      (error, stdout) => {
        const code = error?.code as unknown;
        resolve({
          exitCode: !error ? 0 : typeof code === 'number' ? code : undefined,
          stdout,
          notFound: code === 'ENOENT',
          isTooLong: code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        });
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end();
  });
}
