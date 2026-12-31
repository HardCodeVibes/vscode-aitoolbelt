// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The program "claude", "opencode" or "pi" of the fake container: the replayed agent. */

import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { runAgent } from '../lib/agentTerminal.ts';
import { reportProblem } from '../lib/problems.ts';
import type { FakeDocker } from './docker.ts';

const ROOT = process.env['DEMO_ROOT'] ?? '';
const agent = process.argv[2] ?? '';
const { dialogs } = JSON.parse(readFileSync(path.join(ROOT, 'docker.json'), 'utf8')) as FakeDocker;

runAgent(agent, dialogs[agent] ?? []).catch((error: unknown) => {
  reportProblem(ROOT, error);
  process.exitCode = 1;
});
