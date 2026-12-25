// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  computeResources,
  formatDockerSize,
  parseDockerInfo,
  toDockerPlatform,
} from '../src/environment/resources';

const GIB = 1024 ** 3;

describe('toDockerPlatform', () => {
  it.each([
    ['x86_64', 'linux/amd64'],
    ['amd64', 'linux/amd64'],
    ['x64', 'linux/amd64'],
    ['aarch64', 'linux/arm64'],
    ['arm64', 'linux/arm64'],
    ['ARM64', 'linux/arm64'],
    ['riscv64', undefined],
  ])('maps %s to %s', (arch, platform) => {
    expect(toDockerPlatform(arch)).toBe(platform);
  });
});

describe('formatDockerSize', () => {
  it('uses GiB for whole GiB values', () => {
    expect(formatDockerSize(24 * GIB)).toBe('24g');
  });
  it('uses MiB, rounded down, for other values', () => {
    expect(formatDockerSize(1.5 * GIB)).toBe('1536m');
    expect(formatDockerSize(24 * GIB + 1)).toBe('24g');
    expect(formatDockerSize(24.5 * GIB)).toBe('25088m');
  });
  it('uses MiB below 1 GiB', () => {
    expect(formatDockerSize(512 * 1024 ** 2)).toBe('512m');
  });
});

describe('computeResources', () => {
  it('matches the reference values for a 12 CPU / 32 GiB Docker VM', () => {
    const r = computeResources({
      cpus: 12,
      memoryBytes: 32 * GIB,
      architecture: 'aarch64',
      source: 'docker',
    });
    expect(r).toEqual({
      platform: 'linux/arm64',
      cpusLimit: 10,
      cpusReservation: 2,
      memoryLimit: '24g',
      memoryReservation: '2g',
      pidsLimit: 4096,
      tmpfsSize: '8g',
    });
  });

  it('works on very small systems', () => {
    const r = computeResources({
      cpus: 1,
      memoryBytes: 2 * GIB,
      architecture: 'x64',
      source: 'host',
    });
    expect(r.cpusLimit).toBe(1);
    expect(r.cpusReservation).toBe(1);
    expect(r.memoryLimit).toBe('1536m');
    expect(r.memoryReservation).toBe('512m');
    expect(r.tmpfsSize).toBe('512m');
  });

  it('keeps the reservation below the limit', () => {
    for (let cpus = 1; cpus <= 128; cpus++) {
      const r = computeResources({
        cpus,
        memoryBytes: 8 * GIB,
        architecture: 'x64',
        source: 'host',
      });
      expect(r.cpusLimit).toBeGreaterThanOrEqual(1);
      expect(r.cpusLimit).toBeLessThanOrEqual(cpus);
      expect(r.cpusReservation).toBeLessThanOrEqual(r.cpusLimit);
    }
  });
});

describe('parseDockerInfo', () => {
  it('reads NCPU, MemTotal and Architecture', () => {
    expect(
      parseDockerInfo(JSON.stringify({ NCPU: 8, MemTotal: 16 * GIB, Architecture: 'x86_64' })),
    ).toEqual({ cpus: 8, memoryBytes: 16 * GIB, architecture: 'x86_64', source: 'docker' });
  });
  it('returns undefined for bad output', () => {
    expect(parseDockerInfo('Cannot connect to the Docker daemon')).toBeUndefined();
    expect(parseDockerInfo('{"NCPU":0,"MemTotal":1,"Architecture":"x"}')).toBeUndefined();
    expect(parseDockerInfo('{}')).toBeUndefined();
  });
});
