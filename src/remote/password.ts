// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Hash of the password of the remote control. No vscode. */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const MIN_PASSWORD = 8;
/** The sign-in refuses longer texts. */
export const MAX_PASSWORD = 1_000;

const PREFIX = 'scrypt';
const SALT_BYTES = 16;
const HASH_BYTES = 32;
/** scrypt needs a little more than 32 MB with these values, and that is the default limit. */
const OPTIONS = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Phones and Macs send umlauts in different forms.
    scrypt(password.normalize('NFC'), salt, HASH_BYTES, OPTIONS, (error, hash) => {
      if (error) {
        reject(error);
      } else {
        resolve(hash);
      }
    });
  });
}

/** "scrypt$<salt>$<hash>" */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt);
  return [PREFIX, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [prefix, salt, hash, ...more] = stored.split('$');
  if (prefix !== PREFIX || !salt || !hash || more.length > 0) {
    return false;
  }
  const expected = Buffer.from(hash, 'base64url');
  if (expected.length !== HASH_BYTES) {
    return false;
  }
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64url')), expected);
}
