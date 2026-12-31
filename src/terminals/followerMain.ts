// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Entry point of dist/follower.js. It runs INSIDE the container and sends one recording
 * (see `record.ts`) to the window: `docker compose exec -T dev node -e <this file> <id>`.
 * So it MUST only use Node.js built-in modules, and it MUST stay small.
 *
 * It prints one JSON object per line (`FollowMessage` in `follow.ts`). It ends when the terminal
 * is closed, when its input closes, or when no line came in for 60 seconds: the end of
 * `docker compose exec` alone does not always end a process in the container.
 */

import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import type { FollowMessage } from './follow';
import { isRecordingId, RECORDINGS_FOLDER } from './record';
import { Timing } from './timing';

const PAUSE_MS = 150;
/** 64 KB as Base64. */
const PART_BYTES = 48 * 1024;
const REDRAW_MS = 100;
/** A terminal that was just opened needs a moment to make its folder. */
const START_MS = 2000;

const id = process.argv[1] ?? '';
if (!isRecordingId(id)) {
  process.exit(1);
}
const folder = `${process.env['AITOOLBELT_RECORDINGS'] ?? RECORDINGS_FOLDER}/${id}`;
const timing = new Timing();
const files = new Map<string, number>();
let timeRead = 0;
/** Length of the line of `script` at the start of `out`. */
let firstLine: number | undefined;
/** All places from here on are places in `out`. */
let cut = 0;
/** The next byte to send. Not known before the start is found. */
let place: number | undefined;
let sentSize = '';
let needsRedraw = false;

/** An open file stays readable after the folder is deleted. So the last output is not lost. */
function read(name: string, from: number, length: number): Buffer {
  let file = files.get(name);
  if (file === undefined) {
    try {
      file = fs.openSync(`${folder}/${name}`, 'r');
    } catch {
      return Buffer.alloc(0);
    }
    files.set(name, file);
  }
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, fs.readSync(file, buffer, 0, length, from));
}

/** A number in a small file, or 0. */
function readNumber(name: string): number {
  try {
    return Number(fs.readFileSync(`${folder}/${name}`, 'utf8'));
  } catch {
    return 0;
  }
}

async function send(message: FollowMessage): Promise<void> {
  if (!process.stdout.write(`${JSON.stringify(message)}\n`)) {
    await once(process.stdout, 'drain');
  }
}

/** Also true when the process of the recording was killed and could not delete its folder. */
function isClosed(): boolean {
  if (!fs.existsSync(folder)) {
    return true;
  }
  const pid = readNumber('pid');
  try {
    return pid > 0 && !process.kill(pid, 0);
  } catch {
    return true;
  }
}

async function begin(): Promise<void> {
  place = undefined;
  sentSize = '';
  needsRedraw = cut > 0;
  await send({ kind: 'start', isCut: cut > 0 });
}

function readTiming(): void {
  for (;;) {
    const bytes = read('time', timeRead, PART_BYTES);
    if (bytes.length === 0) {
      return;
    }
    timeRead += bytes.length;
    timing.add(bytes.toString('latin1'));
  }
}

/** The place of the first byte to send. A cut can be in the middle of a character or a code. */
function findStart(first: number): number {
  const from = Math.max(cut, first);
  if (cut === 0) {
    return from;
  }
  const bytes = read('out', from, Math.min(PART_BYTES, Math.max(first + timing.total - from, 0)));
  const newLine = bytes.indexOf('\n');
  // Some programs never write a new line, only codes that move the cursor.
  return from + (newLine < 0 ? Math.max(bytes.indexOf('\x1b'), 0) : newLine + 1);
}

/** Sends all that is new. */
async function sendNew(): Promise<void> {
  readTiming();
  // Without output, the files can still be without their first lines.
  while (timing.total > 0) {
    if (firstLine === undefined) {
      const newLine = read('out', 0, PART_BYTES).indexOf('\n');
      // The line is only sure to be there when there is no cut, also not after the read.
      firstLine = readNumber('cut') > 0 || newLine < 0 ? timing.firstLineLength() : newLine + 1;
    }
    // The recorder can cut at a place that is not in the timing file yet. Look again later.
    if (place === undefined && cut >= firstLine + timing.total) {
      return;
    }
    place ??= findStart(firstLine);
    const offset = place - firstLine;
    const size = timing.sizeAt(offset);
    if (size && JSON.stringify(size) !== sentSize) {
      sentSize = JSON.stringify(size);
      await send({ kind: 'size', ...size });
    }
    // Only bytes that are in the timing file. So "Script done" at the end is never sent.
    const end = Math.min(timing.total, timing.nextSizeAfter(offset), offset + PART_BYTES);
    const bytes = read('out', place, Math.max(end - offset, 0));
    // `cut` is written before the hole is made. So this check after the read finds every hole.
    const newCut = readNumber('cut');
    if (newCut > place) {
      cut = newCut;
      await begin();
      // Sending takes time, so the cut can be after all that was known.
      readTiming();
    } else if (bytes.length === 0) {
      return;
    } else {
      place += bytes.length;
      await send({ kind: 'data', data: bytes.toString('base64') });
    }
  }
}

function childOf(pid: number, name: string): number | undefined {
  return fs
    .readFileSync(`/proc/${String(pid)}/task/${String(pid)}/children`, 'utf8')
    .split(' ')
    .map(Number)
    .find(
      (child) =>
        child > 0 &&
        (name === '' || fs.readFileSync(`/proc/${String(child)}/comm`, 'utf8').trim() === name),
    );
}

function terminalOf(pid: number): string {
  return fs.readlinkSync(`/proc/${String(pid)}/fd/0`);
}

function stty(terminal: string, ...args: string[]): string {
  const { error, stdout } = spawnSync('stty', ['-F', terminal, ...args], { encoding: 'utf8' });
  // There is no text when the program could not start.
  return error ? '' : stdout;
}

/**
 * After a cut, the start of the screen is not there. Programs draw all of it again when the size
 * changes, so the terminal of the program gets one column less for a moment.
 *
 * It waits without giving up control, so the end of the input cannot come in between.
 * The right size is always the one of the terminal around `script`, also when the user or a
 * second follower changes the size at the same time.
 *
 * Known limit: a signal that ends this process in between (SIGTERM, SIGKILL) leaves the terminal
 * one column smaller until its next change of size.
 */
function redraw(): void {
  try {
    const recorder = childOf(readNumber('pid'), 'script');
    const program = recorder && childOf(recorder, '');
    if (!recorder || !program) {
      return;
    }
    const inner = terminalOf(program);
    const outer = terminalOf(recorder);
    const cols = () => Number(stty(outer, 'size').split(' ')[1]);
    const before = cols();
    if (before > 1 && inner !== outer) {
      try {
        stty(inner, 'cols', String(before - 1));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, REDRAW_MS);
      } finally {
        // `cols()` is not a number when `stty` could not run.
        stty(inner, 'cols', String(cols() || before));
      }
    }
  } catch {
    // Without this, the screen is right after the next change of the program.
  }
}

async function main(): Promise<void> {
  for (let waited = 0; waited < START_MS && !fs.existsSync(folder); waited += PAUSE_MS) {
    await sleep(PAUSE_MS);
  }
  cut = readNumber('cut');
  if (fs.existsSync(folder)) {
    await begin();
  }
  for (;;) {
    // First this check, then the read: all output is in the files before they are deleted.
    const isLast = isClosed();
    await sendNew();
    if (isLast) {
      break;
    }
    if (needsRedraw && place !== undefined) {
      needsRedraw = false;
      redraw();
    }
    await sleep(PAUSE_MS);
  }
  process.stdout.write(`${JSON.stringify({ kind: 'end' })}\n`, () => process.exit());
}

const exit = () => process.exit();
// Tests change the time.
const silence = setTimeout(exit, Number(process.env['AITOOLBELT_SILENCE'] ?? 60) * 1000);
process.stdin
  .on('data', () => silence.refresh())
  .on('end', exit)
  .on('error', exit);
process.stdout.on('error', exit);
main().catch(() => process.exit(1));
