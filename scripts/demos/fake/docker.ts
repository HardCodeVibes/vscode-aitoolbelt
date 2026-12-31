// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The fake "docker" command. It comes first in the PATH of the recorded VS Code.
 * DEMO_ROOT is the folder of the recording: docker.json has the state and the dialogs.
 */

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import type { AgentStep } from '../lib/agentDialog.ts';
import { answerDocker, type FakeState } from '../lib/dockerAnswers.ts';
import { reportProblem } from '../lib/problems.ts';

export interface FakeDocker extends FakeState {
  /** One dialog for each agent command. */
  dialogs: Record<string, AgentStep[]>;
}

const ROOT = process.env['DEMO_ROOT'] ?? '';
const FILE = path.join(ROOT, 'docker.json');
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function change(state: FakeDocker, changes: Partial<FakeState>): void {
  writeFileSync(FILE, JSON.stringify({ ...state, ...changes }));
}

const GREEN = '\x1b[32m';
const BLUE = '\x1b[34m';
const OFF = '\x1b[0m';

/** A short version of what "docker compose build" prints. */
async function build(): Promise<void> {
  const steps = [
    'FROM node:24-bookworm',
    'RUN apt-get install -y git ripgrep zsh',
    'USER node',
    'RUN install Claude Code',
    'RUN install pi',
    'exporting to image',
  ];
  process.stdout.write(`${BLUE}[+] Building${OFF}\n`);
  for (const [i, step] of steps.entries()) {
    process.stdout.write(`${BLUE} => [${i + 1}/${steps.length}] ${step}${OFF}\n`);
    await wait(420);
  }
  process.stdout.write(` ${GREEN}✔${OFF} demo-shop-dev  ${GREEN}Built${OFF}\n`);
}

async function up(): Promise<void> {
  for (const name of ['Network demo-shop_default', 'Volume "demo-shop_home"', 'Container dev-1']) {
    process.stdout.write(` ${GREEN}✔${OFF} ${name}  ${GREEN}Created${OFF}\n`);
    await wait(250);
  }
}

/** Runs a program of the "container", here on this computer. */
function run(program: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: 'inherit', env });
    child.once('error', reject);
    child.once('exit', (code) => {
      resolve(code ?? 1);
    });
  });
}

/** Runs the real collector of the extension on the sample sessions. */
const collect = (): Promise<number> =>
  run(process.execPath, ['-'], {
    HOME: path.join(ROOT, 'files', 'container-home'),
    PATH: '/usr/bin:/bin',
  });

/**
 * The real recorder and the real follower of the extension run with an own folder: this computer can
 * be a coding environment with real recordings.
 */
const CONTAINER_ENV = {
  ...process.env,
  AITOOLBELT_RECORDINGS: path.join(ROOT, 'recordings'),
  // Here are the replayed agents.
  PATH: `${path.join(ROOT, 'container-bin')}:${process.env['PATH'] ?? ''}`,
};

/** The command after `docker compose exec [options] dev`. */
const commandOf = (args: string[]): string[] => args.slice(args.indexOf('dev') + 1);

async function main(args: string[]): Promise<number> {
  const state = JSON.parse(readFileSync(FILE, 'utf8')) as FakeDocker;
  const answer = answerDocker(args, state);
  switch (answer.kind) {
    case 'text':
      process.stdout.write(`${answer.stdout}\n`);
      return answer.exitCode;
    case 'build':
      await build();
      change(state, { image: true });
      return 0;
    case 'up':
      await up();
      change(state, { container: 'running' });
      return 0;
    case 'collector':
      return collect();
    case 'agent': {
      const [program = '', ...rest] = commandOf(args);
      return run(program, rest, CONTAINER_ENV);
    }
    case 'follower':
      return run(process.execPath, commandOf(args).slice(1), CONTAINER_ENV);
    case 'unknown':
      reportProblem(ROOT, `Unknown call: docker ${args.join(' ')}`);
      process.stderr.write('The fake docker does not know this call.\n');
      return 125;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    reportProblem(ROOT, error);
    process.exitCode = 1;
  },
);
