// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  type AddressBreak,
  HOST_CHECK_MS,
  isLongBreak,
  nextBreak,
  nextHostStep,
  PORT_WAIT_MS,
} from '../src/remote/election';

const NOW = 1_800_000_000_000;

describe('nextHostStep', () => {
  it('has the times of the spec', () => {
    expect([HOST_CHECK_MS, PORT_WAIT_MS]).toEqual([5_000, 30_000]);
  });

  it('does nothing in the host window', () => {
    expect(nextHostStep({ isHost: true, hostAnswers: false, now: NOW })).toBe('nothing');
  });

  it('does nothing while the host answers, also when the port was taken before', () => {
    const taken = { portTakenSince: NOW - 60_000, now: NOW };
    expect(nextHostStep({ isHost: false, hostAnswers: true, now: NOW })).toBe('nothing');
    expect(nextHostStep({ isHost: false, hostAnswers: true, ...taken })).toBe('nothing');
  });

  it('tries the same port when the host does not answer', () => {
    expect(nextHostStep({ isHost: false, hostAnswers: false, now: NOW })).toBe('try-same-port');
  });

  it('tries the next port only when the port is taken for more than 30 s', () => {
    const step = (ms: number): string =>
      nextHostStep({ isHost: false, hostAnswers: false, portTakenSince: NOW - ms, now: NOW });
    expect(step(30_000)).toBe('try-same-port');
    expect(step(30_001)).toBe('try-next-port');
  });
});

describe('nextBreak', () => {
  /** Looks at these times, in seconds. The address is missing each time. */
  const isLongAfter = (...seconds: number[]): boolean => {
    let current: AddressBreak | undefined;
    for (const second of seconds) {
      current = nextBreak(current, '192.168.1.5', NOW + second * 1000);
    }
    return current !== undefined && isLongBreak(current);
  };

  it('is long after more than 30 s', () => {
    expect(isLongAfter(0)).toBe(false);
    expect(isLongAfter(0, 5, 10, 15, 20, 25, 30)).toBe(false);
    expect(isLongAfter(0, 5, 10, 15, 20, 25, 30, 35)).toBe(true);
  });

  it('starts again after a sleep or a change of the clock', () => {
    expect(isLongAfter(0, 600)).toBe(false);
    expect(isLongAfter(0, 5, 10, 15, 20, 25, 30, 600)).toBe(false);
    expect(isLongAfter(0, 600, 605, 610, 615, 620, 625, 630)).toBe(false);
    expect(isLongAfter(0, 600, 605, 610, 615, 620, 625, 630, 635)).toBe(true);
    expect(isLongAfter(0, 5, -600, -595)).toBe(false);
  });

  it('starts again for another address', () => {
    const first = nextBreak(undefined, '192.168.1.5', NOW);
    expect(nextBreak(first, '10.0.0.5', NOW + 5_000).since).toBe(NOW + 5_000);
  });
});
