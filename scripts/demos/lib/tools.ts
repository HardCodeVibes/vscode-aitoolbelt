// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The programs that record a demo. They are in the cache folder of the user, never in the repository.
 * Installs them without admin rights, and only inside a container (see CLAUDE.md).
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Finds packages also with NODE_PATH, which "import" does not use. */
export const load = createRequire(path.join(process.cwd(), 'package.json'));

export const CACHE = path.join(os.homedir(), '.cache', 'aitoolbelt-demos');
const SERVER = path.join(CACHE, 'vscode-server');
const BROWSERS = path.join(CACHE, 'browsers');
const SYSTEM = path.join(CACHE, 'system');
const APT = path.join(CACHE, 'apt');

/** Debian packages: the two programs, the font of the UI, and the libraries that Chromium needs. */
const PACKAGES = [
  ...['ffmpeg', 'gifsicle', 'fonts-inter'],
  ...['libnspr4', 'libnss3', 'libatk1.0-0', 'libatk-bridge2.0-0', 'libatspi2.0-0', 'libdbus-1-3'],
  ...['libxcomposite1', 'libxdamage1', 'libxfixes3', 'libxrandr2', 'libxkbcommon0', 'libgbm1'],
  ...['libasound2', 'libcups2', 'libdrm2', 'libpango-1.0-0', 'libcairo2'],
];

export interface DemoTools {
  vscodeServer: string;
  chromium: string;
  /** Value of LD_LIBRARY_PATH for the programs. */
  libraryPath: string;
  ffmpeg: string;
  gifsicle: string;
}

const NAMES: Record<keyof DemoTools, string> = {
  vscodeServer: 'VS Code server',
  chromium: 'Chromium',
  libraryPath: 'system libraries',
  ffmpeg: 'ffmpeg',
  gifsicle: 'gifsicle',
};

export function missingTools(found: Partial<DemoTools>): string[] {
  return (Object.keys(NAMES) as (keyof DemoTools)[])
    .filter((key) => found[key] === undefined)
    .map((key) => NAMES[key]);
}

export function canInstall(env: { platform: string; inContainer: boolean }): boolean {
  return env.platform === 'linux' && env.inContainer;
}

export function isInContainer(): boolean {
  return existsSync('/.dockerenv') || process.env['DEVCONTAINER'] === 'true';
}

async function findFile(folder: string, name: string): Promise<string | undefined> {
  if (!existsSync(folder)) {
    return undefined;
  }
  const entry = (await readdir(folder, { recursive: true, withFileTypes: true })).find(
    (e) => e.isFile() && e.name === name,
  );
  return entry && path.join(entry.parentPath, entry.name);
}

export async function findTools(): Promise<Partial<DemoTools>> {
  const inside = (file: string): string | undefined => (existsSync(file) ? file : undefined);
  const vscodeServer = inside(path.join(SERVER, 'bin', 'code-server'));
  const chromium = await findFile(BROWSERS, 'chrome-headless-shell');
  const ready = inside(path.join(SYSTEM, 'ready'));
  const libraryPath = ready && (await readFile(ready, 'utf8')).trim();
  const ffmpeg = ready && inside(path.join(SYSTEM, 'usr', 'bin', 'ffmpeg'));
  const gifsicle = ready && inside(path.join(SYSTEM, 'usr', 'bin', 'gifsicle'));
  return {
    ...(vscodeServer === undefined ? {} : { vscodeServer }),
    ...(chromium === undefined ? {} : { chromium }),
    ...(libraryPath === undefined ? {} : { libraryPath }),
    ...(ffmpeg === undefined ? {} : { ffmpeg }),
    ...(gifsicle === undefined ? {} : { gifsicle }),
  };
}

/** The newest stable VS Code server with the browser UI. */
async function installServer(): Promise<void> {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const url = `https://update.code.visualstudio.com/api/update/server-linux-${arch}-web/stable/latest`;
  const info = (await (await fetch(url)).json()) as { url: string; sha256hash: string };
  const response = await fetch(info.url);
  if (!response.ok) {
    throw new Error(`The download of the VS Code server failed: HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== info.sha256hash) {
    throw new Error('The checksum of the VS Code server is wrong.');
  }
  const archive = path.join(CACHE, 'vscode-server.tar.gz');
  const unpacked = `${SERVER}.new`;
  await rm(unpacked, { recursive: true, force: true });
  await mkdir(unpacked, { recursive: true });
  await writeFile(archive, bytes);
  await run('tar', ['-xzf', archive, '-C', unpacked, '--strip-components=1']);
  await rm(archive);
  await rename(unpacked, SERVER);
}

async function installChromium(): Promise<void> {
  const cli = path.join(path.dirname(load.resolve('playwright-core/package.json')), 'cli.js');
  await run(process.execPath, [cli, 'install', '--only-shell', 'chromium'], {
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: BROWSERS },
  });
}

/** Unpacks Debian packages into the cache folder. apt checks the signatures and checksums. */
async function installSystem(): Promise<void> {
  const config = path.join(APT, 'apt.conf');
  const debs = path.join(APT, 'debs');
  await rm(debs, { recursive: true, force: true });
  for (const folder of ['state/lists/partial', 'cache/archives/partial', 'debs']) {
    await mkdir(path.join(APT, folder), { recursive: true });
  }
  await writeFile(
    config,
    [
      `Dir::State "${APT}/state";`,
      'Dir::State::status "/var/lib/dpkg/status";',
      `Dir::Cache "${APT}/cache";`,
      'Debug::NoLocking "true";',
      '#clear APT::Update::Post-Invoke;',
      '',
    ].join('\n'),
  );
  const options = { cwd: debs, env: { ...process.env, APT_CONFIG: config }, maxBuffer: 2 ** 26 };
  await run('apt-get', ['update'], options);
  const plan = await run(
    'apt-get',
    ['install', '--print-uris', '--yes', '--no-install-recommends', ...PACKAGES],
    options,
  );
  const names = [...plan.stdout.matchAll(/^'[^']+' ([^_\s]+)_/gm)].map((match) => match[1] ?? '');
  await run('apt-get', ['download', ...names], options);

  await rm(SYSTEM, { recursive: true, force: true });
  await mkdir(SYSTEM, { recursive: true });
  for (const name of await readdir(debs)) {
    await run('dpkg-deb', ['-x', path.join(debs, name), SYSTEM]);
  }
  const triple = process.arch === 'arm64' ? 'aarch64-linux-gnu' : 'x86_64-linux-gnu';
  // ffmpeg needs libraries that Debian puts into folders of their own.
  const libraries = ['', 'blas', 'lapack', 'pulseaudio']
    .map((name) => path.join(SYSTEM, 'usr', 'lib', triple, name))
    .concat(path.join(SYSTEM, 'lib', triple))
    .filter((folder) => existsSync(folder));
  await writeFile(path.join(SYSTEM, 'ready'), libraries.join(':'));
}

/** Installs what is missing. Returns all tools. */
export async function installTools(log: (text: string) => void): Promise<DemoTools> {
  const missing = missingTools(await findTools());
  if (missing.length === 0) {
    log('All tools are ready.');
  } else if (!canInstall({ platform: process.platform, inContainer: isInContainer() })) {
    throw new Error(
      `Missing: ${missing.join(', ')}. The setup installs them only inside a Linux container. ` +
        'Open the repository in the dev container and run "npm run demos:setup" there.',
    );
  } else {
    log(`Installing into ${CACHE}: ${missing.join(', ')}`);
    await mkdir(CACHE, { recursive: true });
    await Promise.all([
      missing.includes(NAMES.vscodeServer) ? installServer() : undefined,
      missing.includes(NAMES.chromium) ? installChromium() : undefined,
      missing.some((name) => name === NAMES.libraryPath || name === NAMES.ffmpeg)
        ? installSystem()
        : undefined,
    ]);
  }
  const tools = await findTools();
  const still = missingTools(tools);
  if (still.length > 0) {
    throw new Error(`Still missing after the setup: ${still.join(', ')}`);
  }
  return tools as DemoTools;
}
