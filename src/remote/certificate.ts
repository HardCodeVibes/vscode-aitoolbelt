// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Makes and checks the self-signed certificate of the remote control. No `vscode` import. */

import { X509Certificate } from 'node:crypto';

const DAY_MS = 24 * 60 * 60 * 1000;
const VALID_DAYS = 365;
const RENEW_DAYS = 14;

/** Types of alternative names in `selfsigned`. */
const DNS_NAME = 2;
const IP_ADDRESS = 7;

export interface Certificate {
  key: string;
  cert: string;
}

export async function makeCertificate(
  names: { address?: string },
  now: Date,
): Promise<Certificate> {
  // Loaded only when needed: most windows never make a certificate.
  const { generate } = await import('selfsigned');
  const addresses = ['127.0.0.1', ...(names.address === undefined ? [] : [names.address])];
  // Everybody in the network can read the certificate before the login: no name of the computer.
  const made = await generate([{ name: 'commonName', value: 'AI ToolBelt Remote Control' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: now,
    notAfterDate: new Date(now.getTime() + VALID_DAYS * DAY_MS),
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: DNS_NAME, value: 'localhost' },
          ...addresses.map((ip) => ({ type: IP_ADDRESS, ip }) as const),
        ],
      },
    ],
  });
  return { key: made.private, cert: made.cert };
}

/** Less than 14 days left, broken, or the address is not in it. */
export function needsNewCertificate(cert: string, address: string | undefined, now: Date): boolean {
  try {
    if (validUntil(cert).getTime() - now.getTime() < RENEW_DAYS * DAY_MS) {
      return true;
    }
    return address !== undefined && new X509Certificate(cert).checkIP(address) === undefined;
  } catch {
    return true;
  }
}

/** SHA-256, "4F:A2:..." */
export function fingerprint(cert: string): string {
  return new X509Certificate(cert).fingerprint256;
}

export function validUntil(cert: string): Date {
  return new Date(new X509Certificate(cert).validTo);
}
