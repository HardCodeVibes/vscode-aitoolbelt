// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Reads the output of Docker Compose commands and decides what to do.
 * Pure functions only, so they are easy to test.
 */

import { recordCommand } from '../terminals/record';

/** Name of the service in docker-compose.yaml. */
export const SERVICE_NAME = 'dev';

/** Docker label that holds the hash of the service configuration. */
export const CONFIG_HASH_LABEL = 'com.docker.compose.config-hash';

export interface ContainerInfo {
  service: string;
  /** For example "running", "exited", "paused", "created", "restarting", "dead". */
  state: string;
  labels: Record<string, string>;
}

/**
 * Reads the output of `docker compose ps --all --format json`.
 * Newer versions write one JSON object per line, older versions one JSON array.
 */
export function parseComposePs(output: string): ContainerInfo[] {
  const text = output.trim();
  if (text === '') {
    return [];
  }

  let items: unknown[];
  try {
    const parsed: unknown = JSON.parse(text);
    items = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    items = text
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line): unknown => {
        try {
          return JSON.parse(line);
        } catch {
          return undefined;
        }
      });
  }

  const result: ContainerInfo[] = [];
  for (const item of items) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const data = item as Record<string, unknown>;
    const service = data['Service'];
    const state = data['State'];
    if (typeof service !== 'string' || typeof state !== 'string') {
      continue;
    }
    const labels = data['Labels'];
    result.push({
      service,
      state: state.toLowerCase(),
      labels: typeof labels === 'string' ? parseLabels(labels) : {},
    });
  }
  return result;
}

/** Reads labels in the form "key1=value1,key2=value2". */
export function parseLabels(text: string): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const part of text.split(',')) {
    const index = part.indexOf('=');
    if (index > 0) {
      labels[part.slice(0, index).trim()] = part.slice(index + 1).trim();
    }
  }
  return labels;
}

/**
 * Reads the output of `docker compose config --hash <service>`, for example "dev 1a2b...".
 */
export function parseConfigHash(output: string, service = SERVICE_NAME): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const [name, hash] = line.trim().split(/\s+/);
    if (name === service && hash) {
      return hash;
    }
  }
  return undefined;
}

/**
 * What to do so that the container runs. NEVER recreate an existing container:
 * this would lose everything that is not in a volume.
 */
export type StartAction =
  | { kind: 'none' }
  | { kind: 'start' }
  | { kind: 'unpause' }
  | { kind: 'create' }
  | { kind: 'wait' }
  | { kind: 'error'; state: string };

export function decideStartAction(container: ContainerInfo | undefined): StartAction {
  if (!container) {
    return { kind: 'create' };
  }
  switch (container.state) {
    case 'running':
      return { kind: 'none' };
    case 'paused':
      return { kind: 'unpause' };
    case 'exited':
    case 'created':
      return { kind: 'start' };
    case 'restarting':
      return { kind: 'wait' };
    default:
      // "dead", "removing" and unknown states: we cannot start it safely.
      return { kind: 'error', state: container.state };
  }
}

/** True if the configuration has changed since the container was created. */
export function hasConfigChanged(
  container: ContainerInfo,
  currentHash: string | undefined,
): boolean {
  const containerHash = container.labels[CONFIG_HASH_LABEL];
  return Boolean(containerHash && currentHash && containerHash !== currentHash);
}

/**
 * Reads the output of `which <command> ...` and returns the found commands
 * (the last part of each path), for example ["claude", "pi"].
 */
export function parseWhichOutput(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('/'))
    .map((line) => line.slice(line.lastIndexOf('/') + 1));
}

/** Name, program and arguments of a terminal that runs a command in the container. */
export interface ContainerTerminalSpec {
  name: string;
  shellPath: string;
  shellArgs: string[];
  /**
   * Always true. The terminal still opens, because the caller shows it at once. Extensions like
   * the Python extension skip "hidden" terminals. Without this, they type text such as
   * `source .venv/bin/activate` into the input of the agent.
   */
  hideFromUser: true;
}

/**
 * Without it, Claude Code can use the whole screen, like `vim`. Such a screen has no old lines, so
 * nobody can scroll up in it, also not on the phone. Other programs ignore the variable, so a shell
 * gets it too: the user can start `claude` there.
 * https://code.claude.com/docs/en/fullscreen
 */
const CLASSIC_VIEW = 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1';

/**
 * Builds the terminal for `docker compose exec [--env ...] [--workdir cwd] dev <command...>`.
 * The command is wrapped, so that the terminal is recorded in the container.
 */
export function buildContainerTerminalSpec(options: {
  name: string;
  command: string[];
  cwd?: string;
  /** Id of the recording: a random UUID. */
  recordId: string;
  /** Claude Code draws like a normal program, so the terminal keeps its old lines. */
  isClassicView?: boolean;
}): ContainerTerminalSpec {
  return {
    name: options.name,
    shellPath: 'docker',
    shellArgs: [
      'compose',
      'exec',
      ...(options.isClassicView === true ? ['--env', CLASSIC_VIEW] : []),
      ...(options.cwd ? ['--workdir', options.cwd] : []),
      SERVICE_NAME,
      ...recordCommand(options.recordId, options.command),
    ],
    hideFromUser: true,
  };
}
