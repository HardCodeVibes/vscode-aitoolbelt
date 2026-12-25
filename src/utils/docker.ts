// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as os from 'node:os';

import { parseDockerInfo, type SystemInfo } from '../environment/resources';
import { runCommand } from './exec';

/**
 * Reads CPU, memory and architecture from Docker (`docker info`).
 * With Docker Desktop this is the Docker VM, not the host, which is what we want.
 * Returns undefined if Docker is not installed or not running.
 */
export async function readDockerSystemInfo(timeoutMs = 15_000): Promise<SystemInfo | undefined> {
  const result = await runCommand('docker', ['info', '--format', '{{json .}}'], { timeoutMs });
  return result.exitCode === 0 ? parseDockerInfo(result.stdout) : undefined;
}

/** CPU, memory and architecture of the machine that runs the extension host. */
export function readHostSystemInfo(): SystemInfo {
  return {
    cpus: os.availableParallelism(),
    memoryBytes: os.totalmem(),
    architecture: os.arch(),
    source: 'host',
  };
}

export type DockerStatus = 'running' | 'stopped' | 'missing';

/** Checks if the Docker CLI exists and the Docker daemon answers. */
export async function getDockerStatus(): Promise<DockerStatus> {
  const result = await runCommand('docker', ['info', '--format', '{{.ServerVersion}}'], {
    timeoutMs: 15_000,
  });
  if (result.notFound) {
    return 'missing';
  }
  return result.exitCode === 0 ? 'running' : 'stopped';
}

/**
 * Tries to start Docker without admin rights. Returns when the start commands are done,
 * which can be before Docker is ready: use `getDockerStatus` to wait.
 *
 * 1. `docker desktop start` (Docker Desktop 4.37 or newer, all systems)
 * 2. Linux only: `systemctl --user start docker-desktop` (older Docker Desktop for Linux)
 *
 * Docker Engine on Linux needs root to start, so we cannot start it.
 */
export async function tryStartDocker(): Promise<boolean> {
  const desktop = await runCommand('docker', ['desktop', 'start'], { timeoutMs: 180_000 });
  if (desktop.exitCode === 0) {
    return true;
  }
  if (process.platform === 'linux') {
    const systemd = await runCommand('systemctl', ['--user', 'start', 'docker-desktop'], {
      timeoutMs: 60_000,
    });
    return systemd.exitCode === 0;
  }
  return false;
}
