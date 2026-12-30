// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Who may use the remote control: secrets, wrong tries, host, origin, cookie. No vscode. */

import { createHash, randomBytes } from 'node:crypto';

export const CODE_MS = 5 * 60_000;
export const SESSION_MS = 7 * 24 * 60 * 60_000;
export const COOKIE = 'aitoolbelt_remote';

const MAX_WRONG = 5;
const WAIT_MS = 30_000;

export function newSecret(bytes: 16 | 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function sameUser(a: string, b: string): boolean {
  const plain = (name: string): string => name.normalize('NFC').toLowerCase();
  return plain(a) === plain(b);
}

// The first match wins: many browsers also name the ones that they are built on.
const DEVICES: readonly [string, RegExp][] = [
  ['iPhone', /iPhone/],
  ['iPad', /iPad/],
  ['Android', /Android/],
  ['Windows', /Windows/],
  ['Mac', /Macintosh/],
  ['Linux', /Linux/],
];
const BROWSERS: readonly [string, RegExp][] = [
  ['Edge', /Edg(e|A|iOS)?\//],
  ['Samsung Internet', /SamsungBrowser\//],
  ['Firefox', /(Firefox|FxiOS)\//],
  ['Chrome', /(Chrome|CriOS)\//],
  ['Safari', /Version\/.*Safari\//],
];

/** For the list of signed in devices, for example "iPhone, Safari". */
export function deviceName(userAgent: string | undefined): string {
  const find = (names: readonly [string, RegExp][]): string | undefined =>
    names.find(([, pattern]) => pattern.test(userAgent ?? ''))?.[0];
  const device = find(DEVICES);
  const browser = find(BROWSERS);
  return device && browser ? `${device}, ${browser}` : 'Unknown device';
}

/** For all devices together: after 5 wrong tries in a row, one try per 30 s. */
export class TryLimit {
  private count = 0;
  private freeAt = 0;

  waitMs(now: number): number {
    return Math.max(0, this.freeAt - now);
  }

  wrong(now: number): void {
    this.count++;
    if (this.count >= MAX_WRONG) {
      this.freeAt = now + WAIT_MS;
    }
  }

  right(): void {
    this.count = 0;
    this.freeAt = 0;
  }
}

export interface KnownHosts {
  address?: string;
  tunnel?: string;
  computerName: string;
}

/** A name or IPv4 address, with or without a port. */
const HOST = /^([a-z0-9._-]+)(?::\d{1,5})?$/;
const TUNNEL_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.devtunnels\.ms$/;

/** Stops web pages of other sites that point their own name to this computer (DNS rebinding). */
export function isAllowedHost(host: string | undefined, known: KnownHosts): boolean {
  const name = HOST.exec(host?.toLowerCase() ?? '')?.[1];
  if (!name) {
    return false;
  }
  // The system can add the domain of the router, but the .local name has only the first label.
  const full = known.computerName.toLowerCase();
  const short = full.replace(/\..*$/, '');
  const tunnel =
    known.tunnel && URL.canParse(known.tunnel) ? new URL(known.tunnel).hostname : undefined;
  return (
    ['localhost', '127.0.0.1', known.address, full, short, `${short}.local`, tunnel].includes(
      name,
    ) || TUNNEL_NAME.test(name)
  );
}

export function isAllowedOrigin(origin: string | undefined, known: KnownHosts): boolean {
  return isAllowedHost(/^https?:\/\/(.+)$/i.exec(origin ?? '')?.[1], known);
}

/**
 * A browser does not let HTTP replace a Secure cookie, so each scheme has its own name. With "__Host-", a
 * page of another dev tunnel cannot set this cookie for all of devtunnels.ms.
 */
function cookieName(secure: boolean): string {
  return secure ? `__Host-${COOKIE}` : `${COOKIE}_http`;
}

export function sessionCookie(key: string, secure: boolean): string {
  const cookie = `${cookieName(secure)}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`;
  return secure ? `${cookie}; Secure` : cookie;
}

export function readSession(cookieHeader: string | undefined, secure: boolean): string | undefined {
  // The value must look like a newSecret(32): 43 characters of base64url.
  const session = new RegExp(`(?:^|;)\\s*${cookieName(secure)}=([A-Za-z0-9_-]{43})\\s*(?:;|$)`);
  return session.exec(cookieHeader ?? '')?.[1];
}
