// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import * as esbuild from 'esbuild';
import { Workbook } from 'exceljs';
import { strToU8, zipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CanceledError } from '../src/archives/engine/client';
import type { TableFormat } from '../src/tables/formats';
import { READ_LIMITS } from '../src/tables/limits';
import { openInWorker, type OpenOptions } from '../src/tables/read/client';
import { ReadError } from '../src/tables/read/guard';
import type { TableSource } from '../src/tables/types';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/** A folder without node_modules: the built Worker must not need them. */
let dir: string;
let workerFile: string;
let externals: string[];
const opened: TableSource[] = [];

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'table-worker-'));
  workerFile = path.join(dir, 'tableWorker.js');
  const result = await esbuild.build({
    entryPoints: [path.join(__dirname, '..', 'src', 'tables', 'read', 'worker.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outfile: workerFile,
    external: ['@aws-sdk/client-s3'], // like in esbuild.mjs
    metafile: true,
    logLevel: 'error',
  });
  externals = Object.values(result.metafile.outputs)
    .flatMap(({ imports }) => imports)
    .filter(({ external }) => external === true)
    .map(({ path: name }) => name);
});

afterEach(() => {
  opened.splice(0).forEach((source) => {
    source.dispose();
  });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function open(
  bytes: Uint8Array,
  format: TableFormat = 'xlsx',
  options: Partial<OpenOptions> = {},
): Promise<TableSource> {
  const source = await openInWorker({
    workerFile,
    bytes,
    format,
    limits: READ_LIMITS,
    ...options,
  });
  opened.push(source);
  return source;
}

/** 'opened', or the problem of the ReadError. */
async function problem(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
    return 'opened';
  } catch (error) {
    return error instanceof ReadError ? error.problem : error;
  }
}

async function xlsx(rows: number, columns: number): Promise<Uint8Array> {
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('Data');
  for (let row = 0; row < rows; row++) {
    sheet.addRow(Array.from({ length: columns }, (_, column) => `r${row}c${column}`));
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(__dirname, 'fixtures', 'tables', name)));
}

function ods(): Uint8Array {
  const xml = `<office:document-content><office:body><office:spreadsheet><table:table table:name="One"><table:table-row><table:table-cell office:value-type="string"><text:p>a</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>b</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const zip = zipSync({
    mimetype: strToU8('application/vnd.oasis.opendocument.spreadsheet'),
    'content.xml': strToU8(xml),
  });
  // A copy: these bytes are a whole ArrayBuffer.
  return new Uint8Array(zip);
}

async function parquet(): Promise<Uint8Array> {
  const { parquetWriteBuffer } = await import('hyparquet-writer');
  return new Uint8Array(
    parquetWriteBuffer({ columnData: [{ name: 'n', data: [1, 2, 3], type: 'INT32' }] }),
  );
}

/** A Worker that opens at once and runs `onCall` for each call. */
async function fakeWorker(name: string, onCall: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(
    file,
    `const { parentPort } = require('node:worker_threads');
parentPort.postMessage({ id: 0, result: { sheets: [], hiddenSheets: 0, fixedHeader: false } });
parentPort.on('message', () => { ${onCall} });`,
  );
  return file;
}

describe('openInWorker', () => {
  it('opens an XLSX file and answers calls that run at the same time', async () => {
    const source = await open(await xlsx(3, 2));
    expect(source.info.sheets).toEqual([{ name: 'Data', rows: 3, columns: 2 }]);
    const [last, first, found] = await Promise.all([
      source.rows(0, [2]),
      source.rows(0, [0]),
      source.search(0, 'R1C', true),
    ]);
    expect(last[0]?.map(({ text }) => text)).toEqual(['r2c0', 'r2c1']);
    expect(first[0]?.map(({ text }) => text)).toEqual(['r0c0', 'r0c1']);
    expect(found).toEqual([1]);
  });

  it('needs no node_modules for any format', async () => {
    // unzipper loads this one only in its S3 function. We never call it.
    expect(externals.filter((name) => !isBuiltin(name))).toEqual(['@aws-sdk/client-s3']);
    const files: [Uint8Array, TableFormat][] = [
      [fixture('SampleSS.xls'), 'xls'],
      [fixture('sample.xlsb'), 'xlsb'],
      [ods(), 'ods'],
      [await parquet(), 'parquet'],
    ];
    for (const [bytes, format] of files) {
      const source = await open(bytes, format);
      const rows = await source.rows(0, [0, 1]);
      expect(rows[1]?.length, format).toBeGreaterThan(0);
    }
  });

  it('keeps the problem of a ReadError', async () => {
    expect(await problem(open(new Uint8Array()))).toBe('empty');
    expect(await problem(open(new TextEncoder().encode('no table')))).toBe('damaged');
  });

  it('keeps the problem of an error of a later call', async () => {
    const source = await open(await parquet(), 'parquet', {
      limits: { ...READ_LIMITS, unpackedBytes: 1 },
    });
    expect(await problem(source.rows(0, [1]))).toBe('tooLarge');
    // The Worker still runs.
    expect((await source.rows(0, [0]))[0]?.map(({ text }) => text)).toEqual(['n']);
  });

  it('is too large when the memory of the Worker is full', async () => {
    const bytes = await xlsx(30_000, 10);
    expect(await problem(open(bytes, 'xlsx', { memoryMb: 32 }))).toBe('tooLarge');
  });
});

describe('the bytes of openInWorker', () => {
  it('moves them when they are a whole ArrayBuffer', async () => {
    const bytes = ods();
    await open(bytes, 'ods');
    expect(bytes.byteLength).toBe(0);
  });

  it('copies a view into a larger buffer and leaves the buffer as it is', async () => {
    const file = ods();
    const buffer = new Uint8Array(file.length + 20).fill(7);
    buffer.set(file, 10);
    const source = await open(buffer.subarray(10, 10 + file.length), 'ods');
    expect(source.info.sheets.length).toBeGreaterThan(0);
    expect(buffer.length).toBe(file.length + 20);
    expect(buffer.subarray(10, 10 + file.length)).toEqual(file);
  });

  it('copies a Buffer from the pool', async () => {
    const other = Buffer.from('other data');
    const bytes = Buffer.from('a,b');
    expect(bytes.buffer.byteLength).toBeGreaterThan(bytes.length);
    expect(await problem(open(bytes))).toBe('damaged');
    expect(bytes.toString()).toBe('a,b');
    expect(other.toString()).toBe('other data');
  });
});

describe('the end of a Worker of openInWorker', () => {
  it('rejects with CanceledError and ends the Worker on abort', async () => {
    const file = path.join(dir, 'busy.js');
    const beat = path.join(dir, 'busy.beat');
    await writeFile(
      file,
      `const { appendFileSync } = require('node:fs');
setInterval(() => appendFileSync(${JSON.stringify(beat)}, '.'), 5);`,
    );
    const abort = new AbortController();
    const result = open(new Uint8Array(1), 'xlsx', { workerFile: file, signal: abort.signal });
    await vi.waitFor(() => {
      expect(existsSync(beat)).toBe(true);
    });
    abort.abort();
    await expect(result).rejects.toBeInstanceOf(CanceledError);
    const size = statSync(beat).size;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(statSync(beat).size).toBe(size);
  });

  it('does not start and keeps the bytes when the signal is already aborted', async () => {
    const bytes = ods();
    const result = open(bytes, 'ods', { signal: AbortSignal.abort() });
    await expect(result).rejects.toBeInstanceOf(CanceledError);
    expect(bytes.byteLength).toBeGreaterThan(0);
  });

  it('rejects open and new calls after dispose()', async () => {
    const file = await fakeWorker('silent.js', '');
    const source = await open(new Uint8Array(1), 'xlsx', { workerFile: file });
    const waiting = expect(source.rows(0, [0])).rejects.toBeInstanceOf(CanceledError);
    source.dispose();
    source.dispose();
    await waiting;
    await expect(source.search(0, 'a', false)).rejects.toBeInstanceOf(CanceledError);
  });

  it('rejects new calls with CanceledError after a crash and dispose()', async () => {
    const file = await fakeWorker('crash.js', 'process.exit(0)');
    const source = await open(new Uint8Array(1), 'xlsx', { workerFile: file });
    expect(await problem(source.rows(0, [0]))).toBe('damaged');
    source.dispose();
    await expect(source.rows(0, [0])).rejects.toBeInstanceOf(CanceledError);
  });

  it('rejects with CanceledError on an abort right after the open answer', async () => {
    const abort = new AbortController();
    const { signal } = abort;
    // openInWorker removes its listener after the answer, just before it returns.
    const remove = signal.removeEventListener.bind(signal);
    vi.spyOn(signal, 'removeEventListener').mockImplementation((...args) => {
      remove(...args);
      abort.abort();
    });
    await expect(open(ods(), 'ods', { signal })).rejects.toBeInstanceOf(CanceledError);
  });

  it('ignores an abort after the open', async () => {
    const abort = new AbortController();
    const source = await open(ods(), 'ods', { signal: abort.signal });
    abort.abort();
    expect((await source.rows(0, [0]))[0]?.map(({ text }) => text)).toEqual(['a']);
  });

  it.each([
    ['throws', "throw new Error('broken')", 'damaged'],
    ['exits', 'process.exit(0)', 'damaged'],
    [
      'is out of memory',
      'const all = []; for (;;) all.push(new Array(10_000).fill(1.5));',
      'tooLarge',
    ],
  ])('rejects open and new calls after a Worker that %s', async (_, onCall, expected) => {
    const file = await fakeWorker(`${expected}-${onCall.length}.js`, onCall);
    const source = await open(new Uint8Array(1), 'xlsx', { workerFile: file, memoryMb: 32 });
    const answers = await Promise.all([
      problem(source.rows(0, [0])),
      problem(source.search(0, 'a', false)),
    ]);
    expect(answers).toEqual([expected, expected]);
    expect(await problem(source.rows(0, [0]))).toBe(expected);
  });

  it('rejects the open when the Worker file cannot run', async () => {
    const missing = path.join(dir, 'missing.js');
    const result = open(new Uint8Array(1), 'xlsx', { workerFile: missing });
    expect(await problem(result)).toBe('damaged');
  });
});
