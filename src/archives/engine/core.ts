// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Runs one 7-Zip job in one new 7-Zip instance.
// No node or vscode import: the types of this file can also reach a WebView.

import type { SevenZipModule, SevenZipOutput } from './sevenzip-wasm';

export interface SevenZipJob {
  args: string[];
  cwd?: string;
  mounts: { host: string; guest: string }[]; // NODEFS
  folders?: string[]; // memory file system, created in this order
  files?: { guest: string; text: string }[]; // memory file system, for list files
  links?: { guest: string; target: string }[]; // memory file system
  /**
   * After the job, the files below "from" (memory file system) are written into the folder "to".
   * Their names there are only numbers, because the disk may not allow the real ones.
   */
  copyOut?: { from: string; to: string };
}

export interface SevenZipResult {
  code: number | 'aborted';
  stdout: string;
  stderr: string;
}

export type SevenZipFactory = (options: object) => Promise<SevenZipModule>;

/**
 * Removes password arguments (-p...) from the text of an error. Do not use it on the output of
 * 7-Zip: it would also change entry names.
 */
export function hidePasswords(text: string, args: readonly string[]): string {
  return args
    .filter((arg) => arg.startsWith('-p') && arg.length > 2)
    .reduce((result, arg) => result.replaceAll(arg, '-p***'), text);
}

/**
 * A readable text for a thrown value. File system errors of Emscripten are no Error: they only
 * have an errno. path: what was used when it happened.
 */
export function errorText(error: unknown, path?: string): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'errno' in error) {
    const where = path === undefined ? '.' : `: ${path}`;
    return `7-Zip could not use the files (errno ${String(error.errno)})${where}`;
  }
  return String(error);
}

/** Calls onProgress for each new and higher percent value in the output. */
function progressReader(onProgress: (percent: number) => void): (byte: number) => void {
  let segment = '';
  // A segment that was cut can look like a percent value: it must not count.
  let tooLong = false;
  let last = -1;
  return (byte) => {
    const char = String.fromCharCode(byte);
    // 7-Zip writes a new value after backspaces or at the start of a line.
    if (char === '\b' || char === '\r' || char === '\n') {
      segment = '';
      tooLong = false;
      return;
    }
    if (char === '%') {
      const match = tooLong ? null : /^ *(\d{1,3})$/.exec(segment);
      const percent = Number(match?.[1] ?? -1);
      if (percent > last && percent <= 100) {
        last = percent;
        onProgress(percent);
      }
    }
    // Only a short start of a segment can be a percent value.
    if (segment.length <= 4) {
      segment += char;
    } else {
      tooLong = true;
    }
  };
}

function prepare(module: SevenZipModule, job: SevenZipJob): void {
  const { FS, NODEFS } = module;
  let current = '';
  try {
    for (const folder of job.folders ?? []) {
      current = folder;
      FS.mkdirTree(folder);
    }
    for (const { host, guest } of job.mounts) {
      current = host;
      FS.mkdirTree(guest);
      FS.mount(NODEFS, { root: host }, guest);
    }
    for (const { guest, text } of job.files ?? []) {
      current = guest;
      FS.writeFile(guest, text);
    }
    for (const { guest, target } of job.links ?? []) {
      current = guest;
      FS.symlink(target, guest);
    }
    if (job.cwd !== undefined) {
      current = job.cwd;
      FS.chdir(job.cwd);
    }
  } catch (error) {
    throw new Error(errorText(error, current), { cause: error });
  }
}

function copyOut({ FS }: SevenZipModule, { from, to }: { from: string; to: string }): void {
  let count = 0;
  const visit = (folder: string): void => {
    for (const name of FS.readdir(folder).filter((item) => item !== '.' && item !== '..')) {
      const file = folder + '/' + name;
      const { mode } = FS.lstat(file);
      if (FS.isDir(mode)) {
        visit(file);
      } else if (FS.isFile(mode)) {
        FS.writeFile(to + '/' + String(count), FS.readFile(file));
        count += 1;
      }
    }
  };
  try {
    visit(from);
  } catch (error) {
    throw new Error(errorText(error, from), { cause: error });
  }
}

/** 7-Zip can leave files open, always after an abort. Windows cannot rename or remove them then. */
function closeFiles({ FS }: SevenZipModule): void {
  for (const stream of [...FS.streams]) {
    if (stream?.nfd !== undefined) {
      try {
        FS.close(stream);
      } catch {
        // The result of the job is more important.
      }
    }
  }
}

/** 7-Zip sets the exit code of the Node.js process. That must not stay. */
function keepExitCode<T>(run: () => T): T {
  const { process } = globalThis as { process?: { exitCode?: unknown } };
  const before = process?.exitCode;
  try {
    return run();
  } finally {
    if (process !== undefined) {
      process.exitCode = before;
    }
  }
}

async function run(
  factory: SevenZipFactory,
  job: SevenZipJob,
  onProgress: (percent: number) => void,
): Promise<SevenZipResult> {
  const stdout: number[] = [];
  const stderr: number[] = [];
  const readProgress = progressReader(onProgress);
  const writeOut: SevenZipOutput = (byte) => {
    if (byte !== null) {
      // The bytes can be signed.
      stdout.push(byte & 0xff);
      readProgress(byte & 0xff);
    }
  };
  const writeError: SevenZipOutput = (byte) => {
    if (byte !== null) {
      stderr.push(byte & 0xff);
    }
  };
  const writeLine = (target: number[]) => (line: string) => {
    target.push(...new TextEncoder().encode(`${line}\n`));
  };
  const module = await factory({
    // FS.init with byte callbacks: "print" gets text only at a line end.
    preRun: [
      (m: SevenZipModule) => {
        m.FS.init(() => null, writeOut, writeError);
      },
    ],
    // Messages of the module itself, for example of an abort.
    print: writeLine(stdout),
    printErr: writeLine(stderr),
  });
  prepare(module, job);
  let code: SevenZipResult['code'];
  try {
    code = keepExitCode(() => module.callMain([...job.args]));
  } catch {
    // The instance is dead now. The output so far is still useful.
    code = 'aborted';
  }
  closeFiles(module);
  if (code !== 'aborted' && job.copyOut !== undefined) {
    copyOut(module, job.copyOut);
  }
  // The output stays as it is: later code reads entry names from it.
  const text = (bytes: number[]): string => new TextDecoder().decode(Uint8Array.from(bytes));
  return { code, stdout: text(stdout), stderr: text(stderr) };
}

export function runJob(
  factory: SevenZipFactory,
  job: SevenZipJob,
  onProgress: (percent: number) => void = () => undefined, // each value once, rising
): Promise<SevenZipResult> {
  return run(factory, job, onProgress).catch((error: unknown) => {
    // A new error without cause: the original one can contain the password.
    throw new Error(hidePasswords(errorText(error), job.args));
  });
}
