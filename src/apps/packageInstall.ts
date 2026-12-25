// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { runCommand } from '../utils/exec';
import {
  LOCK_FILES,
  candidateFiles,
  installArgs,
  installEnv,
  isYarnBerry,
  managerOrder,
  parseCmdShim,
  resolveShimScript,
  type PmId,
  type SearchEnvironment,
} from './packageManager';

export interface InstallResult {
  pm: PmId;
  version: string;
  frozen: boolean;
}

export class NoPackageManagerError extends Error {
  constructor() {
    super('Install Node.js (with npm), or pnpm, yarn or bun, then try again.');
    this.name = 'NoPackageManagerError';
  }
}

export class InstallFailedError extends Error {
  constructor(
    readonly pm: PmId,
    message: string,
  ) {
    super(message);
    this.name = 'InstallFailedError';
  }
}

/** Where to look for programs. Tests can replace it. */
export interface InstallOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/** A program plus the arguments that come before the real ones (for example a script of node). */
interface Launcher {
  command: string;
  prefix: string[];
}

const INSTALL_TIMEOUT_MS = 15 * 60_000;

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findNode(search: SearchEnvironment): Promise<string | undefined> {
  for (const file of candidateFiles('node', search)) {
    // Windows: only node.exe. A node.cmd shim cannot run a script without a shell.
    if (search.platform === 'win32' && !file.toLowerCase().endsWith('.exe')) {
      continue;
    }
    if ((await isFile(file)) && (search.platform === 'win32' || (await isExecutable(file)))) {
      return file;
    }
  }
  return undefined;
}

/** Turns one file found in PATH into something that `execFile` can start without a shell. */
async function toLauncher(file: string, search: SearchEnvironment): Promise<Launcher | undefined> {
  if (!file.toLowerCase().endsWith('.cmd')) {
    return { command: file, prefix: [] };
  }
  const script = parseCmdShim(await readFile(file, 'utf8'));
  const node = await findNode(search);
  if (script === undefined || node === undefined) {
    return undefined;
  }
  return { command: node, prefix: [resolveShimScript(path.win32.dirname(file), script)] };
}

async function findLauncher(pm: PmId, search: SearchEnvironment): Promise<Launcher | undefined> {
  for (const file of candidateFiles(pm, search)) {
    if (!(await isFile(file))) {
      continue;
    }
    if (search.platform !== 'win32' && !(await isExecutable(file))) {
      continue;
    }
    const launcher = await toLauncher(file, search);
    if (launcher) {
      return launcher;
    }
  }
  if (pm === 'npm') {
    // The npm that comes with Node.js, when there is no npm shim in PATH.
    const node = await findNode(search);
    if (node) {
      const dir = search.platform === 'win32' ? path.win32 : path.posix;
      const cli = dir.join(dir.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (await isFile(cli)) {
        return { command: node, prefix: [cli] };
      }
    }
  }
  return undefined;
}

function tail(text: string, lines = 20): string {
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

function logOutput(text: string, log: (line: string) => void): void {
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() !== '') {
      log(line);
    }
  }
}

/**
 * Installs the packages of the app in `dir` with the first package manager that works.
 * Scripts of packages never run. Throws NoPackageManagerError when none is found.
 * Repo-local config (for example .pnpmfile.cjs or yarnPath in .yarnrc.yml) can run code during
 * the install. This is accepted: these files are part of the approved content hash, and
 * editor.ts runs with the same rights anyway.
 *
 * Cancel: abort stops only the direct child process (execFile). Helpers that the manager
 * started (bun, corepack, pnpm) may survive a cancel. This is acceptable because install
 * scripts are off; there is no tree kill.
 */
export async function installPackages(
  dir: string,
  lockFiles: readonly string[],
  log: (line: string) => void,
  signal: AbortSignal,
  options: InstallOptions = {},
): Promise<InstallResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const search: SearchEnvironment = {
    pathEnv: env['PATH'] ?? env['Path'],
    pathExt: env['PATHEXT'],
    platform,
  };

  for (const pm of managerOrder(lockFiles)) {
    signal.throwIfAborted();
    const launcher = await findLauncher(pm, search);
    if (!launcher) {
      continue;
    }
    const versionRun = await runCommand(launcher.command, [...launcher.prefix, '--version'], {
      cwd: dir,
      env: { ...env },
      timeoutMs: 30_000,
      signal,
    });
    signal.throwIfAborted();
    const version = versionRun.stdout.trim().split(/\r?\n/)[0] ?? '';
    if (versionRun.exitCode !== 0 || version === '') {
      log(`${pm} was found but does not start. Trying the next package manager.`);
      continue;
    }

    const frozen = lockFiles.includes(LOCK_FILES[pm]);
    const yarnBerry = pm === 'yarn' && isYarnBerry(version);
    log(`Package manager: ${pm} ${version}`);
    if (!frozen) {
      log(`Warning: ${LOCK_FILES[pm]} is missing. The versions can differ from the reviewed ones.`);
    }
    const run = await runCommand(
      launcher.command,
      [...launcher.prefix, ...installArgs(pm, { frozen, yarnBerry })],
      {
        cwd: dir,
        env: { ...env, ...installEnv(pm, yarnBerry) },
        timeoutMs: INSTALL_TIMEOUT_MS,
        signal,
      },
    );
    logOutput(run.stdout, log);
    logOutput(run.stderr, log);
    signal.throwIfAborted();
    if (run.exitCode !== 0) {
      throw new InstallFailedError(
        pm,
        `${pm} could not install the packages${
          run.exitCode === undefined ? ' (timed out or stopped)' : ''
        }.\n${tail(run.stderr || run.stdout)}`,
      );
    }
    return { pm, version, frozen };
  }
  throw new NoPackageManagerError();
}
