// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Starts the official VS Code server with this extension and a fresh profile. */

import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import * as path from 'node:path';

import type { DemoTools } from './tools.ts';

/** The parts of the repository that the extension needs. The same ones as in the .vsix file. */
const EXTENSION_PARTS = [
  ...['package.json', 'package.nls.json', 'README.md', 'CHANGELOG.md', 'LICENSE'],
  ...['language-configuration.json', 'syntaxes', 'resources', 'images', 'dist'],
];

const SETTINGS = {
  'workbench.colorTheme': 'Dark Modern',
  'workbench.startupEditor': 'none',
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.tips.enabled': false,
  'chat.disableAIFeatures': true,
  'extensions.ignoreRecommendations': true,
  'files.autoSave': 'off',
  'git.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.showReleaseNotes': false,
  'editor.fontFamily': "'DejaVu Sans Mono', monospace",
  'editor.minimap.enabled': false,
  'terminal.integrated.fontFamily': "'DejaVu Sans Mono', monospace",
  'terminal.integrated.gpuAcceleration': 'off',
  // Else the tabs show the folder: the work folder is behind a link.
  'terminal.integrated.tabs.description': '${task}',
  'aitoolbelt.showChangelogOnUpdate': false,
};

export interface RunningServer {
  /** Address of a window that has the folder open. */
  urlOf: (folder: string) => string;
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        resolve(typeof address === 'object' && address ? address.port : 0);
      });
    });
  });
}

export async function startServer(options: {
  repository: string;
  /** Empty folder for the profile and the extension. */
  dataFolder: string;
  /** Home folder of the recorded user. It exists. */
  home: string;
  /** Folders that come first in the PATH, for example the one with the fake "docker". */
  binFolders: readonly string[];
  tools: DemoTools;
}): Promise<RunningServer> {
  const { repository, dataFolder, home, tools } = options;
  const extensions = path.join(dataFolder, 'extensions');
  const { publisher, name, version } = JSON.parse(
    await readFile(path.join(repository, 'package.json'), 'utf8'),
  ) as Record<'publisher' | 'name' | 'version', string>;
  const target = path.join(extensions, `${publisher}.${name}-${version}`);
  await Promise.all([
    mkdir(path.join(dataFolder, 'server', 'data', 'Machine'), { recursive: true }),
    ...EXTENSION_PARTS.map((part) =>
      cp(path.join(repository, part), path.join(target, part), { recursive: true }),
    ),
  ]);
  await writeFile(
    path.join(dataFolder, 'server', 'data', 'Machine', 'settings.json'),
    JSON.stringify(SETTINGS, null, 2),
  );

  const PATH = [...options.binFolders, path.dirname(process.execPath), '/usr/bin', '/bin'].join(
    ':',
  );
  // VS Code takes the PATH from a login shell.
  await writeFile(path.join(home, '.profile'), `export PATH='${PATH}'\n`);

  const port = await freePort();
  const args = [
    ...['--host', '127.0.0.1', '--port', String(port), '--without-connection-token'],
    ...['--accept-server-license-terms', '--disable-workspace-trust', '--telemetry-level', 'off'],
    ...['--server-data-dir', path.join(dataFolder, 'server'), '--extensions-dir', extensions],
  ];
  // Only these variables: no tokens and no names of the user can get into a GIF.
  const child = spawn(tools.vscodeServer, args, {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      HOME: home,
      USER: 'dev',
      SHELL: '/bin/bash',
      LANG: 'C.UTF-8',
      PATH,
    },
  });
  const ended = new Promise<void>((resolve) =>
    child.once('exit', () => {
      resolve();
    }),
  );
  const stop = async (): Promise<void> => {
    if (child.pid !== undefined && child.exitCode === null) {
      // The whole group: the server starts more processes.
      process.kill(-child.pid, 'SIGKILL');
      await ended;
    }
  };

  let output = '';
  const collect = (chunk: Buffer): void => {
    output += chunk.toString();
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const address = `http://127.0.0.1:${port}/`;
  const end = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null || Date.now() > end) {
      await stop();
      throw new Error(`The VS Code server did not start:\n${output}`);
    }
    const ready = await fetch(address).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) {
      return { urlOf: (folder) => `${address}?folder=${encodeURIComponent(folder)}`, stop };
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
