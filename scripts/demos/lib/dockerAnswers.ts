// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What the fake "docker" command answers. Pure. Only calls that the demos need are known. */

import { isRecordingId, unwrapCommand } from '../../../src/terminals/record.ts';

export interface FakeState {
  container: 'none' | 'running';
  image: boolean;
  /** Commands of the installed agents, for example "claude". */
  agents: string[];
}

export type FakeAnswer =
  | { kind: 'text'; stdout: string; exitCode: number }
  | { kind: 'build' | 'up' | 'collector' | 'follower' }
  | { kind: 'agent'; agent: string }
  | { kind: 'unknown' };

const HASH = '7c1f0f6f0b1e4d2a9a55';
const AGENT_COMMANDS = ['claude', 'opencode', 'pi'];
const UNKNOWN: FakeAnswer = { kind: 'unknown' };

const text = (stdout: string, exitCode = 0): FakeAnswer => ({ kind: 'text', stdout, exitCode });

/** Texts for `docker info --format ...` of Docker Desktop: the bridge listens only on 127.0.0.1. */
const INFO: Record<string, string> = {
  '{{json .}}': JSON.stringify({ NCPU: 8, MemTotal: 16 * 1024 ** 3, Architecture: 'aarch64' }),
  '{{.ServerVersion}}': '29.1.3',
  '{{.OperatingSystem}}': 'Docker Desktop',
};

export function answerDocker(args: readonly string[], state: FakeState): FakeAnswer {
  const [command, ...rest] = args;
  switch (command) {
    case 'info': {
      const info = INFO[rest[1] ?? ''];
      return info === undefined ? UNKNOWN : text(info);
    }
    case 'network':
      return rest[0] === 'inspect' ? text('172.17.0.1 ') : UNKNOWN;
    case 'image':
      return rest[0] === 'inspect' ? text('sha256:0', state.image ? 0 : 1) : UNKNOWN;
    case 'compose':
      return answerCompose(rest, state);
    default:
      return UNKNOWN;
  }
}

function answerCompose(args: readonly string[], state: FakeState): FakeAnswer {
  const [command, ...rest] = args;
  switch (command) {
    case 'ps': {
      const container = {
        Service: 'dev',
        State: 'running',
        Labels: `com.docker.compose.config-hash=${HASH}`,
      };
      return text(state.container === 'running' ? JSON.stringify(container) : '');
    }
    case 'config':
      return text(rest[0] === '--hash' ? `dev ${HASH}` : 'demo-shop-dev');
    case 'build':
      return { kind: 'build' };
    case 'up':
      return { kind: 'up' };
    case 'exec': {
      const service = rest.indexOf('dev');
      return service < 0 ? UNKNOWN : answerExec(rest.slice(service + 1), rest[0] === '-T', state);
    }
    default:
      return UNKNOWN;
  }
}

function answerExec(args: readonly string[], isScript: boolean, state: FakeState): FakeAnswer {
  const [program = '', ...rest] = args;
  if (!isScript) {
    // The terminals of the extension are recorded, so the command is wrapped.
    const [agent = ''] = unwrapCommand(args).command;
    return AGENT_COMMANDS.includes(agent) ? { kind: 'agent', agent } : UNKNOWN;
  }
  if (program === 'which') {
    return text(
      rest
        .filter((name) => state.agents.includes(name))
        .map((name) => `/home/node/.local/bin/${name}`)
        .join('\n'),
    );
  }
  if (program === 'node') {
    // "node -e <script> <id>" is dist/follower.js: it sends the recording of a terminal.
    if (rest[0] === '-e') {
      return isRecordingId(rest[2] ?? '') ? { kind: 'follower' } : UNKNOWN;
    }
    // "node -" gets the collector on stdin. All other scripts are "mcp.js remove-opencode-entry".
    return rest[0] === '-' ? { kind: 'collector' } : text('No MCP server named "vscode".');
  }
  if (AGENT_COMMANDS.includes(program)) {
    if (rest[0] === '--version') {
      return text('1.10.0');
    }
    if (rest[0] === 'mcp') {
      switch (rest[1]) {
        case 'add':
          return text('Added MCP server vscode-aitools.');
        case 'get':
          return text(`No MCP server named "${rest[2] ?? ''}".`, 1);
        case 'list':
          return text('{"servers":[]}');
      }
    }
  }
  return UNKNOWN;
}
