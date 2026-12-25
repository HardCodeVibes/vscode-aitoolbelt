// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  InstallFailedError,
  NoPackageManagerError,
  installPackages,
} from '../src/apps/packageInstall';
import {
  candidateFiles,
  installArgs,
  installEnv,
  isYarnBerry,
  managerOrder,
  needsInstall,
  parseCmdShim,
  resolveShimScript,
} from '../src/apps/packageManager';

const NPM_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\pnpm\\bin\\pnpm.cjs" %*',
].join('\r\n');

const COREPACK_SHIM = [
  '@echo off',
  'setlocal',
  'if exist "%~dp0\\node.exe" (set "_prog=%~dp0\\node.exe") else (set "_prog=node")',
  '"%_prog%" "%~dp0\\node_modules\\corepack\\dist\\pnpm.js" %*',
].join('\r\n');

describe('needsInstall', () => {
  it('is false without dependencies', () => {
    expect(needsInstall('{}')).toBe(false);
    expect(needsInstall('{"dependencies":{}}')).toBe(false);
    expect(needsInstall('{"devDependencies":{"vitest":"1.0.0"}}')).toBe(false);
  });
  it('is true for each dependency kind', () => {
    expect(needsInstall('{"dependencies":{"a":"1.0.0"}}')).toBe(true);
    expect(needsInstall('{"optionalDependencies":{"a":"1.0.0"}}')).toBe(true);
    expect(needsInstall('{"peerDependencies":{"a":"1.0.0"}}')).toBe(true);
  });
  it('is false for broken JSON', () => {
    expect(needsInstall('{')).toBe(false);
    expect(needsInstall('[]')).toBe(false);
  });
});

describe('managerOrder', () => {
  it('puts the owner of the lock file first', () => {
    expect(managerOrder(['pnpm-lock.yaml'])).toEqual(['pnpm', 'npm', 'yarn', 'bun']);
    expect(managerOrder(['bun.lock'])).toEqual(['bun', 'npm', 'pnpm', 'yarn']);
  });
  it('uses the default order without a lock file', () => {
    expect(managerOrder([])).toEqual(['npm', 'pnpm', 'yarn', 'bun']);
  });
});

describe('installArgs', () => {
  it('builds the frozen and the open commands', () => {
    expect(installArgs('npm', { frozen: true })).toEqual([
      'ci',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ]);
    expect(installArgs('npm', { frozen: false })[0]).toBe('install');
    expect(installArgs('pnpm', { frozen: true })).toEqual([
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
    ]);
    expect(installArgs('yarn', { frozen: true, yarnBerry: true })).toEqual([
      'install',
      '--immutable',
      '--mode=skip-build',
    ]);
    expect(installArgs('yarn', { frozen: false, yarnBerry: true })).toEqual([
      'install',
      '--mode=skip-build',
    ]);
    expect(installArgs('yarn', { frozen: true, yarnBerry: false })).toEqual([
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
    ]);
    expect(installArgs('bun', { frozen: false })).toEqual(['install', '--ignore-scripts']);
  });
  it('sets the node linker for yarn berry only', () => {
    expect(installEnv('yarn', true)).toEqual({ YARN_NODE_LINKER: 'node-modules' });
    expect(installEnv('yarn', false)).toEqual({});
    expect(installEnv('npm', true)).toEqual({});
  });
  it('detects yarn berry', () => {
    expect(isYarnBerry('4.5.0\n')).toBe(true);
    expect(isYarnBerry('1.22.22')).toBe(false);
  });
});

describe('parseCmdShim', () => {
  it('reads an npm cmd-shim', () => {
    expect(parseCmdShim(NPM_SHIM)).toBe('{dir}\\node_modules\\pnpm\\bin\\pnpm.cjs');
  });
  it('reads a corepack shim', () => {
    expect(parseCmdShim(COREPACK_SHIM)).toBe('{dir}\\node_modules\\corepack\\dist\\pnpm.js');
  });
  it('returns undefined for a shim of a native program', () => {
    expect(parseCmdShim('@echo off\r\n"%~dp0\\bun.exe" %*')).toBeUndefined();
  });
  it('builds the real path next to the shim', () => {
    expect(
      resolveShimScript(
        'C:\\Users\\Ana Maria\\AppData\\Roaming\\npm',
        '{dir}\\node_modules\\pnpm\\bin\\pnpm.cjs',
      ),
    ).toBe('C:\\Users\\Ana Maria\\AppData\\Roaming\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs');
  });
});

describe('candidateFiles', () => {
  it('uses PATHEXT on Windows and keeps only exe and cmd', () => {
    expect(
      candidateFiles('pnpm', {
        platform: 'win32',
        pathEnv: 'C:\\Program Files\\nodejs;"C:\\Users\\Ana Maria\\bin"',
        pathExt: '.COM;.EXE;.BAT;.CMD;.JS',
      }),
    ).toEqual([
      'C:\\Program Files\\nodejs\\pnpm.exe',
      'C:\\Program Files\\nodejs\\pnpm.cmd',
      'C:\\Users\\Ana Maria\\bin\\pnpm.exe',
      'C:\\Users\\Ana Maria\\bin\\pnpm.cmd',
    ]);
  });
  it('uses plain names on Linux and skips empty entries', () => {
    expect(candidateFiles('npm', { platform: 'linux', pathEnv: '/usr/bin::/home/a/bin' })).toEqual([
      '/usr/bin/npm',
      '/home/a/bin/npm',
    ]);
  });
  it('returns nothing without PATH', () => {
    expect(candidateFiles('npm', { platform: 'linux', pathEnv: undefined })).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('installPackages', () => {
  async function fakeBin(script: string, name = 'npm'): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'aitoolbelt-pm-'));
    const file = path.join(dir, name);
    await writeFile(file, script);
    await chmod(file, 0o755);
    return dir;
  }

  it('throws NoPackageManagerError when nothing is found', async () => {
    const empty = await mkdtemp(path.join(tmpdir(), 'aitoolbelt-pm-'));
    try {
      await expect(
        installPackages(empty, [], () => undefined, new AbortController().signal, {
          env: { PATH: empty },
        }),
      ).rejects.toBeInstanceOf(NoPackageManagerError);
    } finally {
      await rm(empty, { recursive: true });
    }
  });

  it('runs npm ci with its lock file and logs the manager', async () => {
    const bin = await fakeBin(
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 10.1.0; exit 0; fi\necho "$@" > "$PWD/args.txt"\n',
    );
    const work = await mkdtemp(path.join(tmpdir(), 'aitoolbelt-pm-'));
    const lines: string[] = [];
    try {
      const result = await installPackages(
        work,
        ['package-lock.json'],
        (line) => lines.push(line),
        new AbortController().signal,
        { env: { PATH: bin } },
      );
      expect(result).toEqual({ pm: 'npm', version: '10.1.0', frozen: true });
      expect(lines[0]).toBe('Package manager: npm 10.1.0');
      expect((await readFile(path.join(work, 'args.txt'), 'utf8')).trim()).toBe(
        'ci --ignore-scripts --no-audit --no-fund',
      );
    } finally {
      await rm(bin, { recursive: true });
      await rm(work, { recursive: true });
    }
  });

  it('warns without a lock file and reports a failed install', async () => {
    const bin = await fakeBin(
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 10.1.0; exit 0; fi\necho boom >&2\nexit 1\n',
    );
    const work = await mkdtemp(path.join(tmpdir(), 'aitoolbelt-pm-'));
    const lines: string[] = [];
    try {
      await expect(
        installPackages(work, [], (line) => lines.push(line), new AbortController().signal, {
          env: { PATH: bin },
        }),
      ).rejects.toBeInstanceOf(InstallFailedError);
      expect(lines.some((line) => line.startsWith('Warning:'))).toBe(true);
    } finally {
      await rm(bin, { recursive: true });
      await rm(work, { recursive: true });
    }
  });

  it('stops the install and the child when the signal is aborted', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aitoolbelt-pm-'));
    const bin = await fakeBin(
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 10.1.0; exit 0; fi\necho $$ > "$PWD/pid.txt"\nexec sleep 30\n',
    );
    const controller = new AbortController();
    try {
      const run = installPackages(work, [], () => undefined, controller.signal, {
        env: { PATH: `${bin}:/usr/bin:/bin` },
      });
      const assertion = expect(run).rejects.toMatchObject({ name: 'AbortError' });
      // Wait until the child runs (slow machines need more time), at most 5 s.
      const pidFile = path.join(work, 'pid.txt');
      let pidText = '';
      for (let waited = 0; waited < 5000 && pidText === ''; waited += 50) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        pidText = (await readFile(pidFile, 'utf8').catch(() => '')).trim();
      }
      expect(pidText).not.toBe('');
      controller.abort();
      await assertion;
      const pid = Number(pidText);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await rm(bin, { recursive: true });
      await rm(work, { recursive: true });
    }
  });

  it('starts no process when the signal is already aborted', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aitoolbelt-pm-'));
    const bin = await fakeBin('#!/bin/sh\necho started > "$PWD/started.txt"\n');
    const controller = new AbortController();
    controller.abort();
    try {
      await expect(
        installPackages(work, [], () => undefined, controller.signal, { env: { PATH: bin } }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      await expect(readFile(path.join(work, 'started.txt'), 'utf8')).rejects.toThrow();
    } finally {
      await rm(bin, { recursive: true });
      await rm(work, { recursive: true });
    }
  });
});
