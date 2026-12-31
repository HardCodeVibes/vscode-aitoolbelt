// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it, vi } from 'vitest';

import { readClipboardImage, type RunProgram } from '../src/images/clipboard';
import { MAX_CLIPBOARD_IMAGE_BYTES } from '../src/images/format';
import { runForBytes } from '../src/utils/exec';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
const NOTHING = Buffer.alloc(0);

type Output = Awaited<ReturnType<RunProgram>>;
const output = (stdout: Buffer, exitCode: number | undefined = 0): Output => ({
  exitCode,
  stdout,
  notFound: false,
  isTooLong: false,
});
const MISSING: Output = { ...output(NOTHING), exitCode: undefined, notFound: true };
const STOPPED: Output = { ...output(NOTHING), exitCode: undefined };
const TOO_LONG: Output = { ...STOPPED, isTooLong: true };
const run = (...outputs: Output[]) => {
  const program = vi.fn<RunProgram>();
  outputs.forEach((value) => program.mockResolvedValueOnce(value));
  return program;
};

describe('macOS', () => {
  const sample = (data: Buffer): Buffer =>
    Buffer.from(`«data PNGf${data.toString('hex').toUpperCase()}»\n`);

  it('reads the hex text of osascript', async () => {
    const program = run(output(sample(PNG)));
    expect(await readClipboardImage('darwin', {}, program)).toEqual({ kind: 'image', data: PNG });
    expect(program.mock.calls[0]?.slice(0, 2)).toEqual([
      '/usr/bin/osascript',
      ['-e', 'the clipboard as «class PNGf»'],
    ]);
  });

  it('does not need the signs around the hex text', async () => {
    const other = Buffer.from(`\xc7data PNGf${PNG.toString('hex')}\xc8\n`, 'latin1');
    expect(await readClipboardImage('darwin', {}, run(output(other)))).toEqual({
      kind: 'image',
      data: PNG,
    });
  });

  it('knows the other results', async () => {
    // "Can’t make some data into the expected type. (-1700)"
    expect(await readClipboardImage('darwin', {}, run(output(NOTHING, 1)))).toEqual({
      kind: 'none',
    });
    expect(await readClipboardImage('darwin', {}, run(STOPPED))).toEqual({ kind: 'failed' });
    expect(await readClipboardImage('darwin', {}, run(TOO_LONG))).toEqual({ kind: 'too-big' });
    expect(await readClipboardImage('darwin', {}, run(output(Buffer.from('text\n'))))).toEqual({
      kind: 'none',
    });
  });

  it('checks the size', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_CLIPBOARD_IMAGE_BYTES)]);
    expect(await readClipboardImage('darwin', {}, run(output(sample(big))))).toEqual({
      kind: 'too-big',
    });
  });
});

describe('Windows', () => {
  it('reads the Base64 of PowerShell', async () => {
    const program = run(output(Buffer.from(`${PNG.toString('base64')}\r\n`)));
    expect(await readClipboardImage('win32', { SystemRoot: 'D:\\Win' }, program)).toEqual({
      kind: 'image',
      data: PNG,
    });
    const [command, args] = program.mock.calls[0] ?? expect.fail();
    expect(command).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(args.slice(0, -1)).toEqual(['-NoProfile', '-NonInteractive', '-STA', '-Command']);
    // Quotes and line breaks would need quoting for Windows.
    expect(args.at(-1)).not.toMatch(/["\n]/);
  });

  it('knows the other results', async () => {
    expect(await readClipboardImage('win32', {}, run(output(NOTHING, 3)))).toEqual({
      kind: 'none',
    });
    // For example: another program uses the clipboard.
    expect(await readClipboardImage('win32', {}, run(output(NOTHING, 1)))).toEqual({
      kind: 'failed',
    });
    expect(await readClipboardImage('win32', {}, run(MISSING))).toEqual({ kind: 'no-program' });
  });
});

describe('Linux', () => {
  const WAYLAND = { WAYLAND_DISPLAY: 'wayland-0' };

  it('reads the bytes of wl-paste', async () => {
    const program = run(output(PNG));
    expect(await readClipboardImage('linux', WAYLAND, program)).toEqual({
      kind: 'image',
      data: PNG,
    });
    expect(program.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['wl-paste', ['--type', 'image/png']],
    ]);
  });

  it('then tries xclip, and without Wayland only that', async () => {
    const xclip = ['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']];
    for (const first of [MISSING, output(NOTHING, 1)]) {
      const both = run(first, output(PNG));
      expect(await readClipboardImage('linux', WAYLAND, both)).toMatchObject({ kind: 'image' });
      expect(both.mock.calls[1]?.slice(0, 2)).toEqual(xclip);
    }
    const one = run(output(PNG));
    expect(await readClipboardImage('linux', {}, one)).toMatchObject({ kind: 'image' });
    expect(one.mock.calls.map((call) => call.slice(0, 2))).toEqual([xclip]);
  });

  it('tells a missing program from a clipboard without a picture', async () => {
    const read = (...outputs: Output[]) => readClipboardImage('linux', WAYLAND, run(...outputs));
    expect(await read(MISSING, MISSING)).toEqual({ kind: 'no-program' });
    expect(await read(output(NOTHING, 1), MISSING)).toEqual({ kind: 'none' });
    expect(await read(MISSING, output(NOTHING, 1))).toEqual({ kind: 'none' });
    expect(await read(TOO_LONG)).toEqual({ kind: 'too-big' });
    expect(await read(STOPPED, MISSING)).toEqual({ kind: 'failed' });
    expect(await read(output(Buffer.from('no picture')), MISSING)).toEqual({ kind: 'none' });
  });
});

describe('runForBytes', () => {
  const node = (script: string, options = { timeoutMs: 20_000, maxBytes: 1000 }) =>
    runForBytes(process.execPath, ['-e', script], options);

  it('does not change the bytes', async () => {
    const result = await node(`process.stdout.write(Buffer.from('${PNG.toString('hex')}', 'hex'))`);
    expect(result).toEqual(output(PNG));
  });

  it('tells about exit codes, long output, a stop and a missing program', async () => {
    expect(await node('process.exit(3)')).toMatchObject({ exitCode: 3, isTooLong: false });
    expect(await node(`process.stdout.write('x'.repeat(5000))`)).toMatchObject({
      exitCode: undefined,
      isTooLong: true,
    });
    expect(
      await node('setTimeout(() => {}, 60000)', { timeoutMs: 300, maxBytes: 10 }),
    ).toMatchObject({ exitCode: undefined, isTooLong: false, notFound: false });
    const missing = await runForBytes('aitoolbelt-no-such-program', [], {
      timeoutMs: 1000,
      maxBytes: 10,
    });
    expect(missing).toMatchObject({ exitCode: undefined, notFound: true });
  });
});
