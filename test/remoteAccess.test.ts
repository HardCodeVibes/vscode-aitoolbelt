// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  CODE_MS,
  COOKIE,
  deviceName,
  hashSecret,
  isAllowedHost,
  isAllowedOrigin,
  newSecret,
  readSession,
  sameUser,
  SESSION_MS,
  sessionCookie,
  TryLimit,
  type KnownHosts,
} from '../src/remote/access';
import { checkPassword, hashPassword, MIN_PASSWORD } from '../src/remote/password';

const KNOWN: KnownHosts = {
  address: '192.168.1.5',
  tunnel: 'https://remote.example.com',
  computerName: 'My-Mac',
};

describe('password', () => {
  it('needs at least 8 characters', () => {
    expect(MIN_PASSWORD).toBe(8);
  });

  it('matches its hash and no other password', async () => {
    const stored = await hashPassword('correct horse');

    expect(stored).toMatch(/^scrypt\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(await checkPassword('correct horse', stored)).toBe(true);
    expect(await checkPassword('correct horsf', stored)).toBe(false);
    expect(await checkPassword('', stored)).toBe(false);
  });

  it('gives another hash each time', async () => {
    expect(await hashPassword('correct horse')).not.toBe(await hashPassword('correct horse'));
  });

  it('matches both forms of an umlaut', async () => {
    const stored = await hashPassword('p\u00e4ssword');

    expect(await checkPassword('pa\u0308ssword', stored)).toBe(true);
  });

  it('refuses a broken stored text', async () => {
    const stored = await hashPassword('correct horse');
    const [, salt, hash] = stored.split('$');

    for (const broken of [
      '',
      'scrypt',
      'scrypt$$',
      `scrypt$${salt}$`,
      `scrypt$${salt}$abc`,
      `other$${salt}$${hash}`,
      `${stored}$more`,
    ]) {
      expect(await checkPassword('correct horse', broken), broken).toBe(false);
    }
  });
});

describe('secrets and names', () => {
  it('has the times of the brief', () => {
    expect(CODE_MS).toBe(300_000);
    expect(SESSION_MS).toBe(604_800_000);
    expect(COOKIE).toBe('aitoolbelt_remote');
  });

  it('makes new base64url secrets', () => {
    expect(newSecret(16)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newSecret(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newSecret(32)).not.toBe(newSecret(32));
  });

  it('hashes a secret with SHA-256', () => {
    expect(hashSecret('key')).toBe(createHash('sha256').update('key').digest('hex'));
  });

  it('compares user names without letter case and form', () => {
    expect(sameUser('J\u00fcrgen', 'ju\u0308rgen')).toBe(true);
    expect(sameUser('alex', 'ale')).toBe(false);
  });

  it.each([
    [
      'iPhone, Safari',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
    ],
    [
      'iPhone, Chrome',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/137.0.0.0 Mobile/15E148 Safari/604.1',
    ],
    [
      'iPad, Firefox',
      'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/139.0 Mobile/15E148 Safari/605.1.15',
    ],
    [
      'Android, Chrome',
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
    ],
    [
      'Android, Samsung Internet',
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
    ],
    [
      'Windows, Edge',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36 Edg/137.0.0.0',
    ],
    [
      'Mac, Safari',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
    ],
    ['Linux, Firefox', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'],
    ['Unknown device', 'curl/8.5.0'],
    ['Unknown device', undefined],
  ])('names the device %s', (name, userAgent) => {
    expect(deviceName(userAgent)).toBe(name);
  });
});

describe('TryLimit', () => {
  it('waits 30 s after 5 wrong tries in a row', () => {
    const limit = new TryLimit();
    for (let i = 0; i < 4; i++) {
      limit.wrong(1_000);
      expect(limit.waitMs(1_000)).toBe(0);
    }

    limit.wrong(1_000);

    expect(limit.waitMs(1_000)).toBe(30_000);
    expect(limit.waitMs(11_000)).toBe(20_000);
    expect(limit.waitMs(31_000)).toBe(0);
  });

  it('gives only one try per 30 s after that', () => {
    const limit = new TryLimit();
    for (let i = 0; i < 5; i++) {
      limit.wrong(0);
    }

    limit.wrong(30_000);

    expect(limit.waitMs(30_000)).toBe(30_000);
  });

  it('starts again after a right try', () => {
    const limit = new TryLimit();
    for (let i = 0; i < 5; i++) {
      limit.wrong(0);
    }

    limit.right();
    expect(limit.waitMs(0)).toBe(0);
    limit.wrong(0);
    expect(limit.waitMs(0)).toBe(0);
  });
});

describe('hosts and origins', () => {
  const allowed = [
    'localhost:21071',
    'LocalHost:21071',
    '127.0.0.1:21071',
    '127.0.0.1',
    '192.168.1.5:21071',
    'my-mac:21071',
    'my-mac.local:21071',
    'MY-MAC.LOCAL:8443',
    'abc-21071.euw.devtunnels.ms',
    'remote.example.com',
  ];
  const refused = [
    '',
    'evil.com',
    '192.168.1.6:21071',
    'devtunnels.ms',
    '.devtunnels.ms',
    'devtunnels.ms.evil.com',
    'evildevtunnels.ms',
    'my-mac.local.evil.com',
    '[::1]:21071',
    'evil.com@localhost',
    'localhost:21071/path',
    'localhost:port',
  ];

  it.each(allowed)('allows %s', (host) => {
    expect(isAllowedHost(host, KNOWN)).toBe(true);
    expect(isAllowedOrigin(`http://${host}`, KNOWN)).toBe(true);
    expect(isAllowedOrigin(`https://${host}`, KNOWN)).toBe(true);
  });

  it.each(refused)('refuses "%s"', (host) => {
    expect(isAllowedHost(host, KNOWN)).toBe(false);
    expect(isAllowedOrigin(`https://${host}`, KNOWN)).toBe(false);
  });

  it('refuses a missing host and odd origins', () => {
    expect(isAllowedHost(undefined, KNOWN)).toBe(false);
    for (const origin of [undefined, 'null', '', 'localhost:21071', 'ftp://localhost']) {
      expect(isAllowedOrigin(origin, KNOWN), origin).toBe(false);
    }
  });

  it('takes a computer name that ends with .local', () => {
    const known = { computerName: 'My-Mac.local' };

    expect(isAllowedHost('my-mac.local:21071', known)).toBe(true);
    expect(isAllowedHost('my-mac:21071', known)).toBe(true);
    expect(isAllowedHost('my-mac.local.local', known)).toBe(false);
  });

  it('takes a computer name with a domain', () => {
    const known = { computerName: 'My-Mac.fritz.box' };

    for (const host of ['my-mac.fritz.box:21071', 'my-mac:21071', 'my-mac.local:21071']) {
      expect(isAllowedHost(host, known), host).toBe(true);
    }
    for (const host of ['fritz.box', 'other.fritz.box', 'my-mac.fritz.box.local']) {
      expect(isAllowedHost(host, known), host).toBe(false);
    }
  });

  it('allows only known values without address and tunnel', () => {
    const known = { computerName: 'pc' };

    expect(isAllowedHost('192.168.1.5:21071', known)).toBe(false);
    expect(isAllowedHost('remote.example.com', known)).toBe(false);
  });
});

describe('session cookie', () => {
  const key = newSecret(32);
  const other = newSecret(32);

  it('is built for HTTPS and HTTP with a name for each', () => {
    const rest = 'HttpOnly; SameSite=Strict; Path=/; Max-Age=604800';

    expect(sessionCookie('k', true)).toBe(`__Host-aitoolbelt_remote=k; ${rest}; Secure`);
    expect(sessionCookie('k', false)).toBe(`aitoolbelt_remote_http=k; ${rest}`);
  });

  it.each([
    [true, `__Host-${COOKIE}`],
    [false, `${COOKIE}_http`],
  ])('is read between other cookies (secure: %s)', (secure, name) => {
    expect(readSession(`a=1; ${name}=${key}; b=2`, secure)).toBe(key);
  });

  it('reads only the cookie of its own scheme', () => {
    for (const header of [
      `__Host-${COOKIE}=${key}; ${COOKIE}_http=${other}`,
      `${COOKIE}_http=${other}; __Host-${COOKIE}=${key}`,
    ]) {
      expect(readSession(header, true), header).toBe(key);
      expect(readSession(header, false), header).toBe(other);
    }
    expect(readSession(`${COOKIE}_http=${key}`, true)).toBeUndefined();
    expect(readSession(`__Host-${COOKIE}=${key}`, false)).toBeUndefined();
    // Pages of other tunnels can set this name for all of devtunnels.ms.
    expect(readSession(`${COOKIE}=${other}; __Host-${COOKIE}=${key}`, true)).toBe(key);
  });

  it.each([
    [true, `__Host-${COOKIE}`],
    [false, `${COOKIE}_http`],
  ])('gives nothing for a missing or odd value (secure: %s)', (secure, name) => {
    for (const header of [
      undefined,
      '',
      'a=1',
      `x${name}=${key}`,
      `${name}=`,
      `${name}=short`,
      `${name}=${key}x`,
      `${name}=${'/'.repeat(43)}`,
    ]) {
      expect(readSession(header, secure), header).toBeUndefined();
    }
  });
});
