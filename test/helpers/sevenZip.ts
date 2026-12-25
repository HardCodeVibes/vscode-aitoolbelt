// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Test helpers for code that runs 7-Zip.

import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { onTestFinished } from 'vitest';

import { CanceledError, type Engine } from '../../src/archives/engine/client';
import { type SevenZipFactory, runJob } from '../../src/archives/engine/core';

const factory = createRequire(__filename)('sevenzip-wasm') as SevenZipFactory;

/**
 * The engine without a Worker. A job cannot be stopped here: after an abort signal it still
 * ends, and then the call fails with CanceledError.
 */
export const testEngine: Engine = async (job, options = {}) => {
  // A function, because the signal can change while the job runs (for example in onProgress).
  const checkAbort = (): void => {
    if (options.signal?.aborted === true) {
      throw new CanceledError();
    }
  };
  checkAbort();
  const result = await runJob(factory, job, options.onProgress);
  checkAbort();
  return result;
};

/** A new folder that is removed after the running test. On macOS, tmpdir() is behind a link. */
export async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'aitoolbelt-archive-')));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export interface TarEntry {
  name: string;
  text?: string;
  link?: string;
  hardLink?: string;
  folder?: boolean;
  /** A global PAX header. Its text holds the records. */
  global?: boolean;
  mode?: number;
}

const BLOCK = 512;

function tarType(entry: TarEntry): string {
  if (entry.global === true) {
    return 'g';
  }
  if (entry.hardLink !== undefined) {
    return '1';
  }
  if (entry.link !== undefined) {
    return '2';
  }
  return entry.folder === true ? '5' : '0';
}

function tarHeader(entry: TarEntry, size: number): Uint8Array {
  const header = Buffer.alloc(BLOCK);
  const text = (value: string, offset: number, length: number): void => {
    if (Buffer.byteLength(value) > length) {
      throw new Error(`Too long for a tar header: ${value}`);
    }
    header.write(value, offset, 'utf8');
  };
  const octal = (value: number, offset: number, length: number): void => {
    text(value.toString(8).padStart(length - 1, '0'), offset, length);
  };
  text(entry.name, 0, 100);
  octal(entry.mode ?? (entry.folder === true ? 0o755 : 0o644), 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(1_700_000_000, 136, 12);
  text(tarType(entry), 156, 1);
  text(entry.hardLink ?? entry.link ?? '', 157, 100);
  text('ustar', 257, 6);
  text('00', 263, 2);
  // The checksum counts its own field as spaces.
  header.fill(' ', 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  text(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return header;
}

/** One record of a PAX header. The length at the start counts itself. */
export function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  const size = Buffer.byteLength(rest);
  const guess = size + String(size).length;
  return String(size + String(guess).length) + rest;
}

/** A tar file with ustar headers. Names are used as given (also './a' and '../a'). */
export function buildTar(entries: TarEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const data = Buffer.from('0g'.includes(tarType(entry)) ? (entry.text ?? '') : '', 'utf8');
    const padded = Buffer.alloc(Math.ceil(data.length / BLOCK) * BLOCK);
    data.copy(padded);
    parts.push(tarHeader(entry, data.length), padded);
  }
  // Two empty blocks end the archive.
  parts.push(Buffer.alloc(2 * BLOCK));
  return Buffer.concat(parts);
}

/** Each one holds the file "s" with the time 2020-09-13 14:26:40, without a time zone (Base64). */
export const CLOCK_TIME_ARCHIVES: [type: string, data: string][] = [
  [
    'zip',
    'UEsDBBQAAAAAAFRzLVGDFtyMAQAAAAEAAAABAAAAc3hQSwECFAAUAAAAAABUcy1RgxbcjAEAAAABAAAAAQAAAAAAAAAAAAAAAAAAAAAAc1BLBQYAAAAAAQABAC8AAAAgAAAAAAA=',
  ],
  ['rar', 'UmFyIRoHAM+QcwAADQAAAAAAAABHTXQAgCEAAQAAAAEAAAACgxbcjFRzLVEUMAEAIAAAAHN4xD17AEAHAA=='],
  [
    'cab',
    'TVNDRgAAAABHAAAAAAAAACwAAAAAAAAAAwEBAAEAAAAAAAAAPgAAAAEAAAABAAAAAAAAAAAALVFUcyAAcwAAAAAAAQABAHg=',
  ],
];
