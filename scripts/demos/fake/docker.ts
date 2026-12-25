// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The fake "docker" command. It comes first in the PATH of the recorded VS Code.
 * DEMO_ROOT is the folder of the recording: docker.json has the state and the dialogs.
 */

import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import type { AgentStep } from '../lib/agentDialog.ts';
import { runAgent } from '../lib/agentTerminal.ts';
import { answerDocker, type FakeState } from '../lib/dockerAnswers.ts';

export interface FakeDocker extends FakeState {
  /** One dialog for each agent command. */
  dialogs: Record<string, AgentStep[]>;
}

const ROOT = process.env['DEMO_ROOT'] ?? '';
const FILE = path.join(ROOT, 'docker.json');
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The recording fails when this file exists, also when the extension hides the error. */
function report(problem: string): void {
  appendFileSync(path.join(ROOT, 'problems.log'), `${problem}\n`);
}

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

/** Runs the real collector of the extension on the sample sessions. */
function collect(): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-'], {
      stdio: 'inherit',
      env: { HOME: path.join(ROOT, 'files', 'container-home'), PATH: '/usr/bin:/bin' },
    });
    child.once('exit', (code) => {
      resolve(code ?? 1);
    });
  });
}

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
    case 'agent':
      await runAgent(answer.agent, state.dialogs[answer.agent] ?? []);
      return 0;
    case 'unknown':
      report(`Unknown call: docker ${args.join(' ')}`);
      process.stderr.write('The fake docker does not know this call.\n');
      return 125;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    report(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
