// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The addresses of this computer in the local network. Pure: gets the interfaces passed in. */

import type * as os from 'node:os';

import type { RemoteState } from './types';

export interface NetworkAddress {
  name: string;
  address: string;
}

/**
 * Names of adapters that a phone in the same Wi-Fi usually cannot reach. `br0` is not in the list:
 * on Linux it can hold the real address of the computer.
 */
const VIRTUAL_NAME =
  /^(docker|br-|veth|virbr|vboxnet|vmnet|bridge\d|utun|tun|tap|wg|ppp|ipsec|zt|tailscale|podman|cni|lxc|lxd)|virtual|vmware|vpn|wireguard|nordlynx/i;

/** On Windows the adapter of VirtualBox has a normal name like "Ethernet 2". */
const VIRTUALBOX_MAC = '0a:00:27:';

function isVirtual(name: string, info: os.NetworkInterfaceInfo): boolean {
  return VIRTUAL_NAME.test(name) || info.mac.toLowerCase().startsWith(VIRTUALBOX_MAC);
}

function rangeRank(address: string): number {
  if (address.startsWith('192.168.')) {
    return 0;
  }
  if (address.startsWith('10.')) {
    return 1;
  }
  return /^172\.(1[6-9]|2\d|3[01])\./.test(address) ? 2 : 3;
}

/** IPv4, not internal. 192.168.x first, then 10.x, then 172.16-31.x, then others. Docker, VPN and virtual adapters last. */
export function networkAddresses(all: NodeJS.Dict<os.NetworkInterfaceInfo[]>): NetworkAddress[] {
  return Object.entries(all)
    .flatMap(([name, infos = []]) =>
      infos
        .filter((info) => info.family === 'IPv4' && !info.internal)
        .map((info) => ({
          name,
          address: info.address,
          rank: rangeRank(info.address) + (isVirtual(name, info) ? 10 : 0),
        })),
    )
    .sort((a, b) => a.rank - b.rank)
    .map(({ name, address }) => ({ name, address }));
}

/** The address for a browser in the local network, or on this computer when there is no network address. */
export function localUrl({ port, address }: RemoteState, isHttps: boolean): string {
  // On this computer, HTTP always works, and the browser shows no warning about the certificate.
  return address === undefined
    ? `http://127.0.0.1:${port}`
    : `${isHttps ? 'https' : 'http'}://${address}:${port}`;
}
