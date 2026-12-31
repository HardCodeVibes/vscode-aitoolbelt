// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Follows the recording of one terminal in the container. It has no `vscode` import.
 *
 * The output of a terminal can have secrets, so nothing of it is in an error or a log.
 * The container is not trusted: each line of the program is checked.
 */

import { spawn as nodeSpawn } from 'node:child_process';

import { SERVICE_NAME } from '../environment/compose';
import { isRecordingId } from './record';
import { isSize } from './timing';

/** Characters of one line. The program sends about 64 KB. */
const MAX_LINE = 200_000;
/** The program in the container gets this time to see the end of its input. */
const KILL_AFTER_MS = 1000;

/**
 * - `start`: the first message. It can come again, when the reader was too slow and the recording
 *   was cut in the meantime. Each `start` means: begin with a new, empty screen.
 *   `isCut` says that the start of the output is gone.
 * - `size`: holds for all data after it. It is not there when the terminal has no size yet.
 * - `data`: bytes as Base64. A character or a code can go on in the next message.
 * - `end`: the terminal is closed. All of its output came before.
 */
export type FollowMessage =
  | { kind: 'start'; isCut: boolean }
  | { kind: 'size'; cols: number; rows: number }
  | { kind: 'data'; data: string }
  | { kind: 'end' };

export interface FollowOptions {
  /** Id of the recording. */
  id: string;
  /** Folder of the coding environment. */
  cwd: string;
  /** Text of dist/follower.js. */
  script: string;
  on(message: FollowMessage): void;
  /**
   * Comes at most once, and never after `stop()`. `closed`: the terminal is closed.
   * `failed`: all else, for example no Docker, a stopped container, or 60 s without `keep()`.
   */
  onEnd(reason: 'closed' | 'failed'): void;
  spawn?: typeof nodeSpawn;
}

export interface Follower {
  /** A sign of life. Without it, the program in the container ends after 60 s. */
  keep(): void;
  stop(): void;
}

/** A new object with only the known values, or `undefined` when something is wrong. */
function parseMessage(line: string): FollowMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { kind, isCut, cols, rows, data } = value as Record<string, unknown>;
  if (kind === 'start' && typeof isCut === 'boolean') {
    return { kind, isCut };
  }
  if (kind === 'size' && isSize(cols, rows)) {
    return { kind, cols: Number(cols), rows: Number(rows) };
  }
  if (kind === 'data' && typeof data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    return { kind, data };
  }
  return kind === 'end' ? { kind } : undefined;
}

export function follow(options: FollowOptions): Follower {
  if (!isRecordingId(options.id)) {
    throw new Error('This is not the id of a recording.');
  }
  const child = (options.spawn ?? nodeSpawn)(
    'docker',
    ['compose', 'exec', '-T', SERVICE_NAME, 'node', '-e', options.script, options.id],
    // Nobody reads stderr: it could have output of the terminal.
    { cwd: options.cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  let rest = '';
  let hasStarted = false;
  let isOver = false;
  let killTimer: NodeJS.Timeout | undefined;

  const stop = () => {
    if (isOver) {
      return;
    }
    isOver = true;
    rest = '';
    // The end of the input ends the program in the container. A kill at once could come before it.
    child.stdin.end();
    killTimer = setTimeout(() => child.kill(), KILL_AFTER_MS);
  };
  const end = (reason: 'closed' | 'failed') => {
    if (!isOver) {
      stop();
      options.onEnd(reason);
    }
  };
  const take = (line: string) => {
    const message = line.length > MAX_LINE ? undefined : parseMessage(line);
    // A terminal that is closed already has only `end`.
    if (!message || (!hasStarted && message.kind !== 'start' && message.kind !== 'end')) {
      end('failed');
      return;
    }
    hasStarted = true;
    options.on(message);
    if (message.kind === 'end') {
      end('closed');
    }
  };

  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    // After the end, the data is still read, so that the program does not wait for us.
    const lines = isOver ? [] : (rest + text).split('\n');
    const last = lines.pop() ?? '';
    for (const line of lines) {
      if (isOver) {
        return;
      }
      take(line);
    }
    // `isOver` can change in `take`.
    if (!isOver) {
      rest = last;
      if (rest.length > MAX_LINE) {
        end('failed');
      }
    }
  });
  // Writing to a program that is gone. `close` tells it.
  child.stdin.on('error', () => undefined);
  child.on('error', () => {
    end('failed');
  });
  child.on('close', () => {
    end('failed');
    clearTimeout(killTimer);
  });

  return {
    keep: () => {
      if (!isOver) {
        child.stdin.write('\n');
      }
    },
    stop,
  };
}
