// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Who becomes the host of the remote control and when, and when its network address is gone. Pure. */

export const HOST_CHECK_MS = 5_000;
/** Another program can use the port only for a moment. */
export const PORT_WAIT_MS = 30_000;

export type HostStep = 'nothing' | 'try-same-port' | 'try-next-port';

export function nextHostStep(input: {
  isHost: boolean;
  hostAnswers: boolean;
  portTakenSince?: number;
  now: number;
}): HostStep {
  const { isHost, hostAnswers, portTakenSince, now } = input;
  if (isHost || hostAnswers) {
    return 'nothing';
  }
  return portTakenSince !== undefined && now - portTakenSince > PORT_WAIT_MS
    ? 'try-next-port'
    : 'try-same-port';
}

const ADDRESS_WAIT_MS = 30_000;
/** More time between two looks (5 s) means that the computer was asleep. */
const MAX_LOOK_GAP_MS = 15_000;

/** The network address of the host is missing, for example while the Wi-Fi connects again. */
export interface AddressBreak {
  address: string;
  since: number;
  /** The time of the last look. */
  seenAt: number;
}

/** For each look that does not find the address. A sleep starts the wait again: the Wi-Fi needs time. */
export function nextBreak(
  last: AddressBreak | undefined,
  address: string,
  now: number,
): AddressBreak {
  const gap = now - (last?.seenAt ?? now);
  const isSame = last?.address === address && gap >= 0 && gap <= MAX_LOOK_GAP_MS;
  return { address, since: isSame ? last.since : now, seenAt: now };
}

export function isLongBreak({ since, seenAt }: AddressBreak): boolean {
  return seenAt - since > ADDRESS_WAIT_MS;
}
