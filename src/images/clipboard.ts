// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Reads the picture of the clipboard with programs of the system: VS Code gives extensions only its
 * text. No vscode. Known limit: a clipboard with a picture only in another format than PNG can look
 * empty on Linux.
 */

import * as path from 'node:path';

import { runForBytes } from '../utils/exec';
import { base64Length } from './base64';
import { imageTypeOf, MAX_CLIPBOARD_IMAGE_BYTES } from './format';

export type ClipboardImage =
  | { kind: 'image'; data: Buffer }
  | { kind: 'none' }
  | { kind: 'too-big' }
  /** The program that reads the clipboard is not there. */
  | { kind: 'no-program' }
  | { kind: 'failed' };

export type RunProgram = typeof runForBytes;

/** PowerShell can need some seconds for its start. */
const TIMEOUT_MS = 20_000;
/** Of the script for PowerShell. */
const NO_PICTURE = 3;

/** Without double quotes and line breaks: they would need quoting on Windows. */
const POWERSHELL_SCRIPT = [
  `$ErrorActionPreference = 'Stop'`,
  'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
  '$image = [System.Windows.Forms.Clipboard]::GetImage()',
  `if ($null -eq $image) { exit ${NO_PICTURE} }`,
  '$stream = New-Object System.IO.MemoryStream',
  '$image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)',
  '[Console]::Out.Write([Convert]::ToBase64String($stream.ToArray()))',
].join('; ');

function checked(data: Buffer): ClipboardImage {
  if (data.length > MAX_CLIPBOARD_IMAGE_BYTES) {
    return { kind: 'too-big' };
  }
  return imageTypeOf(data) === 'png' ? { kind: 'image', data } : { kind: 'none' };
}

interface Program {
  command: string;
  args: string[];
  /** Bytes of the output of the largest picture. */
  maxBytes: number;
  decode: (stdout: Buffer) => Buffer;
  /** Does this exit code say that there is no picture? */
  isEmpty: (exitCode: number) => boolean;
}

async function read(program: Program, run: RunProgram): Promise<ClipboardImage> {
  const { command, args, maxBytes, decode, isEmpty } = program;
  const result = await run(command, args, { timeoutMs: TIMEOUT_MS, maxBytes });
  if (result.notFound) {
    return { kind: 'no-program' };
  }
  if (result.isTooLong) {
    return { kind: 'too-big' };
  }
  if (result.exitCode === 0) {
    return checked(decode(result.stdout));
  }
  const isNone = result.exitCode !== undefined && isEmpty(result.exitCode);
  return { kind: isNone ? 'none' : 'failed' };
}

/**
 * `«data PNGf89504E47...»`. The signs around it can come in another encoding, so they are not
 * checked. The hex text ends at the first other character.
 */
function decodeAppleScript(stdout: Buffer): Buffer {
  const mark = 'data PNGf';
  const start = stdout.indexOf(mark);
  return start < 0
    ? Buffer.alloc(0)
    : Buffer.from(stdout.toString('latin1', start + mark.length), 'hex');
}

const bytesOf = (stdout: Buffer): Buffer => stdout;

/** `env`: the environment variables of this process. */
export async function readClipboardImage(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  run: RunProgram = runForBytes,
): Promise<ClipboardImage> {
  const max = MAX_CLIPBOARD_IMAGE_BYTES;
  if (platform === 'darwin') {
    const program: Program = {
      command: '/usr/bin/osascript',
      args: ['-e', 'the clipboard as «class PNGf»'],
      maxBytes: max * 2 + 100,
      decode: decodeAppleScript,
      isEmpty: () => true,
    };
    return read(program, run);
  }
  if (platform === 'win32') {
    // The full path: Windows also looks for programs in the current folder.
    const system = path.win32.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32');
    const program: Program = {
      command: path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-STA', '-Command', POWERSHELL_SCRIPT],
      maxBytes: base64Length(max) + 100,
      decode: (stdout) => Buffer.from(stdout.toString('latin1'), 'base64'),
      isEmpty: (exitCode) => exitCode === NO_PICTURE,
    };
    return read(program, run);
  }
  const linux = { maxBytes: max, decode: bytesOf, isEmpty: () => true };
  const xclip: Program = {
    ...linux,
    command: 'xclip',
    args: ['-selection', 'clipboard', '-t', 'image/png', '-o'],
  };
  if (!env['WAYLAND_DISPLAY']) {
    return read(xclip, run);
  }
  const first = await read({ ...linux, command: 'wl-paste', args: ['--type', 'image/png'] }, run);
  if (first.kind === 'image' || first.kind === 'too-big') {
    return first;
  }
  const second = await read(xclip, run);
  return second.kind === 'no-program' ? first : second;
}
