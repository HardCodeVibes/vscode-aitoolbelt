// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Decides where the window server listens. Pure: no `vscode` import. */

const LOOPBACK = '127.0.0.1';

/**
 * - Docker Desktop (macOS, Windows, WSL): the container reaches the host through
 *   `host.docker.internal`, which Docker Desktop sends to the loopback address of the host.
 * - Docker Engine (Linux): `host.docker.internal` is the gateway of the default bridge network
 *   (`host-gateway`). The server listens there too, but only if it is an address of this machine.
 * Never on all interfaces. Returns undefined if no safe address is known.
 */
export function chooseBindAddresses(info: {
  operatingSystem: string;
  bridgeGateway?: string | undefined;
  localAddresses: readonly string[];
}): string[] | undefined {
  if (/docker desktop/i.test(info.operatingSystem)) {
    return [LOOPBACK];
  }
  const gateway = info.bridgeGateway;
  if (
    gateway &&
    gateway !== '0.0.0.0' &&
    gateway !== '::' &&
    gateway !== LOOPBACK &&
    info.localAddresses.includes(gateway)
  ) {
    return [LOOPBACK, gateway];
  }
  return undefined;
}
