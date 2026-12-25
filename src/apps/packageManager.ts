// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

export type PmId = 'npm' | 'pnpm' | 'yarn' | 'bun';

export const LOCK_FILES: Record<PmId, string> = {
  npm: 'package-lock.json',
  pnpm: 'pnpm-lock.yaml',
  yarn: 'yarn.lock',
  bun: 'bun.lock',
};

const DEFAULT_ORDER: readonly PmId[] = ['npm', 'pnpm', 'yarn', 'bun'];

const DEPENDENCY_KEYS = ['dependencies', 'optionalDependencies', 'peerDependencies'] as const;

/** True when package.json lists at least one package that must be installed. */
export function needsInstall(packageJsonText: string): boolean {
  let data: unknown;
  try {
    data = JSON.parse(packageJsonText);
  } catch {
    return false;
  }
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const record = data as Record<string, unknown>;
  return DEPENDENCY_KEYS.some((key) => {
    const value = record[key];
    return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
  });
}

/** The manager of the lock file comes first, then npm, pnpm, yarn, bun. */
export function managerOrder(lockFiles: readonly string[]): PmId[] {
  const owner = DEFAULT_ORDER.find((pm) => lockFiles.includes(LOCK_FILES[pm]));
  return owner ? [owner, ...DEFAULT_ORDER.filter((pm) => pm !== owner)] : [...DEFAULT_ORDER];
}

/** Arguments of the install command. Scripts of packages never run. */
export function installArgs(pm: PmId, options: { frozen: boolean; yarnBerry?: boolean }): string[] {
  const { frozen } = options;
  switch (pm) {
    case 'npm':
      return [frozen ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund'];
    case 'pnpm':
      return frozen
        ? ['install', '--frozen-lockfile', '--ignore-scripts']
        : ['install', '--ignore-scripts'];
    case 'yarn':
      if (options.yarnBerry === true) {
        return frozen
          ? ['install', '--immutable', '--mode=skip-build']
          : ['install', '--mode=skip-build'];
      }
      return frozen
        ? ['install', '--frozen-lockfile', '--ignore-scripts']
        : ['install', '--ignore-scripts'];
    case 'bun':
      return frozen
        ? ['install', '--frozen-lockfile', '--ignore-scripts']
        : ['install', '--ignore-scripts'];
  }
}

/** Extra environment variables. Yarn berry needs a real node_modules folder (no Plug'n'Play). */
export function installEnv(pm: PmId, yarnBerry: boolean): Record<string, string> {
  return pm === 'yarn' && yarnBerry ? { YARN_NODE_LINKER: 'node-modules' } : {};
}

/** True when the output of `yarn --version` is version 2 or newer. */
export function isYarnBerry(versionOutput: string): boolean {
  const major = /^\s*v?(\d+)\./.exec(versionOutput);
  return major?.[1] !== undefined && Number(major[1]) >= 2;
}

const SHIM_SCRIPT = /"(%~?dp0%?[^"]*\.(?:cjs|mjs|js))"/i;

/**
 * Reads a Windows .cmd shim and returns the JavaScript file that it starts.
 * The shim folder token (%dp0% or %~dp0) becomes `{dir}`. Returns undefined for other shims.
 */
export function parseCmdShim(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('%*')) {
      continue;
    }
    const match = SHIM_SCRIPT.exec(line);
    if (match?.[1] !== undefined) {
      return match[1].replace(/%~?dp0%?/i, '{dir}');
    }
  }
  return undefined;
}

/** Turns the result of `parseCmdShim` into a real Windows path next to the shim. */
export function resolveShimScript(shimDir: string, script: string): string {
  return path.win32.normalize(script.replace('{dir}', shimDir));
}

export interface SearchEnvironment {
  /** Value of the PATH variable. */
  pathEnv: string | undefined;
  /** Value of the PATHEXT variable (Windows only). */
  pathExt?: string | undefined;
  platform: NodeJS.Platform;
}

const WINDOWS_RUNNABLE = ['.exe', '.cmd'];

/**
 * All files that could be the program `name`, in the order of the search. Pure: it does not
 * look at the disk. Windows: only .exe and .cmd are used (never .bat or .com, no shell).
 */
export function candidateFiles(name: string, env: SearchEnvironment): string[] {
  if (!env.pathEnv) {
    return [];
  }
  if (env.platform === 'win32') {
    const dirs = env.pathEnv
      .split(';')
      .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
      .filter((dir) => dir !== '');
    const extensions = (env.pathExt ?? '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((ext) => ext.trim().toLowerCase())
      .filter((ext) => WINDOWS_RUNNABLE.includes(ext));
    return dirs.flatMap((dir) => extensions.map((ext) => path.win32.join(dir, name + ext)));
  }
  return env.pathEnv
    .split(':')
    .filter((dir) => dir !== '')
    .map((dir) => path.posix.join(dir, name));
}
