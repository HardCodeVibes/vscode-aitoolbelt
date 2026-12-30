// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as os from 'node:os';

import { describe, expect, it } from 'vitest';

import { networkAddresses } from '../src/remote/addresses';

function ipv4(address: string, more: { internal?: boolean; mac?: string } = {}) {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: more.mac ?? 'a4:83:e7:12:34:56',
    internal: more.internal ?? false,
    cidr: `${address}/24`,
  } satisfies os.NetworkInterfaceInfo;
}

const IPV6: os.NetworkInterfaceInfo = {
  address: 'fe80::1',
  netmask: 'ffff:ffff:ffff:ffff::',
  family: 'IPv6',
  mac: 'a4:83:e7:12:34:56',
  internal: false,
  cidr: 'fe80::1/64',
  scopeid: 4,
};

function order(all: NodeJS.Dict<os.NetworkInterfaceInfo[]>): string[] {
  return networkAddresses(all).map((entry) => entry.address);
}

describe('networkAddresses', () => {
  it('puts the Wi-Fi before Docker and a VPN', () => {
    expect(
      networkAddresses({
        docker0: [ipv4('172.17.0.1')],
        utun3: [ipv4('100.64.0.2')],
        en0: [IPV6, ipv4('192.168.178.24')],
      }),
    ).toEqual([
      { name: 'en0', address: '192.168.178.24' },
      { name: 'docker0', address: '172.17.0.1' },
      { name: 'utun3', address: '100.64.0.2' },
    ]);
  });

  it('leaves out internal addresses, IPv6 and empty entries', () => {
    expect(
      order({ lo: [ipv4('127.0.0.1', { internal: true })], en0: [IPV6], en1: undefined }),
    ).toEqual([]);
  });

  it('orders by range: 192.168, 10, 172.16 to 172.31, others', () => {
    expect(
      order({
        a: [ipv4('172.32.0.1')],
        b: [ipv4('172.31.0.1')],
        c: [ipv4('172.16.0.1')],
        d: [ipv4('10.0.0.5')],
        e: [ipv4('192.168.1.5')],
      }),
    ).toEqual(['192.168.1.5', '10.0.0.5', '172.31.0.1', '172.16.0.1', '172.32.0.1']);
  });

  it.each([
    'br-3f2a91',
    'virbr0',
    'vmnet8',
    'bridge100',
    'tun0',
    'wg0',
    'tailscale0',
    'Tailscale',
    'vEthernet (WSL)',
    'VMware Network Adapter VMnet8',
    'OpenVPN Wintun',
  ])('puts "%s" last, also with a 192.168 address', (name) => {
    expect(order({ [name]: [ipv4('192.168.56.1')], WLAN: [ipv4('10.0.0.5')] })).toEqual([
      '10.0.0.5',
      '192.168.56.1',
    ]);
  });

  it('knows the adapter of VirtualBox on Windows by its hardware address', () => {
    expect(
      order({
        'Ethernet 2': [ipv4('192.168.56.1', { mac: '0a:00:27:00:00:0b' })],
        'WLAN 2': [ipv4('10.0.0.5')],
      }),
    ).toEqual(['10.0.0.5', '192.168.56.1']);
  });

  it('keeps a network bridge of Linux with the address of the computer', () => {
    expect(order({ docker0: [ipv4('172.17.0.1')], br0: [ipv4('10.0.0.5')] })).toEqual([
      '10.0.0.5',
      '172.17.0.1',
    ]);
  });
});
