// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Computes the Docker resource settings (deploy.resources, platform, tmpfs)
 * for the system that runs Docker. Pure functions only, so they are easy to test.
 */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export interface SystemInfo {
  /** Number of CPUs that Docker can use. */
  cpus: number;
  /** Memory in bytes that Docker can use. */
  memoryBytes: number;
  /** CPU architecture, for example "x86_64", "aarch64", "x64" or "arm64". */
  architecture: string;
  /** Where the values come from. */
  source: 'docker' | 'host';
}

export interface ResourceSettings {
  /** Docker platform like "linux/arm64", or undefined if unknown. */
  platform: string | undefined;
  cpusLimit: number;
  cpusReservation: number;
  memoryLimit: string;
  memoryReservation: string;
  pidsLimit: number;
  tmpfsSize: string;
}

/** Maps a CPU architecture name (from Docker or Node.js) to a Docker platform. */
export function toDockerPlatform(architecture: string): string | undefined {
  switch (architecture.trim().toLowerCase()) {
    case 'x86_64':
    case 'amd64':
    case 'x64':
      return 'linux/amd64';
    case 'aarch64':
    case 'arm64':
      return 'linux/arm64';
    default:
      return undefined;
  }
}

/**
 * Formats bytes as a Docker size, rounded down to whole MiB.
 * Uses "g" only when the value is a whole number of GiB, for example "24g" or "1536m".
 */
export function formatDockerSize(bytes: number): string {
  const mib = Math.max(1, Math.floor(bytes / MIB));
  return mib % 1024 === 0 ? `${mib / 1024}g` : `${mib}m`;
}

/**
 * Rules:
 * - CPU limit: all CPUs, minus about 1/6 (at least 1) for the system. Never less than 1.
 * - CPU reservation: 2 CPUs, but not more than the limit.
 * - Memory limit: 75 % of the memory.
 * - Memory reservation: 2 GiB, but not more than 25 % of the memory.
 * - tmpfs (/tmp): 8 GiB, but not more than 25 % of the memory.
 */
export function computeResources(info: SystemInfo): ResourceSettings {
  const cpus = Math.max(1, Math.floor(info.cpus));
  const memory = Math.max(256 * MIB, info.memoryBytes);

  const cpusLimit = Math.max(1, cpus - Math.max(1, Math.floor(cpus / 6)));
  const cpusReservation = Math.min(2, cpusLimit);

  return {
    platform: toDockerPlatform(info.architecture),
    cpusLimit,
    cpusReservation,
    memoryLimit: formatDockerSize(memory * 0.75),
    memoryReservation: formatDockerSize(Math.min(2 * GIB, memory * 0.25)),
    pidsLimit: 4096,
    tmpfsSize: formatDockerSize(Math.min(8 * GIB, memory * 0.25)),
  };
}

/**
 * Reads the output of `docker info --format "{{json .}}"`.
 * Returns undefined if the output does not have the needed values.
 */
export function parseDockerInfo(output: string): SystemInfo | undefined {
  try {
    const data = JSON.parse(output) as Record<string, unknown>;
    const cpus = data['NCPU'];
    const memoryBytes = data['MemTotal'];
    const architecture = data['Architecture'];
    if (
      typeof cpus === 'number' &&
      cpus > 0 &&
      typeof memoryBytes === 'number' &&
      memoryBytes > 0 &&
      typeof architecture === 'string'
    ) {
      return { cpus, memoryBytes, architecture, source: 'docker' };
    }
  } catch {
    // not valid JSON
  }
  return undefined;
}

/** Formats bytes as GiB with one decimal place, for messages. */
export function formatGiB(bytes: number): string {
  return (bytes / GIB).toFixed(1);
}
