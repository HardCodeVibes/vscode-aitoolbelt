// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash, randomBytes } from 'node:crypto';

import type * as vscode from 'vscode';

import type { SecretName } from './types';

const PREFIX = 'aitoolbelt.api.';

/** A value that is about to go to a host. */
export interface SecretUse {
  /** The URI of the OpenAPI file. */
  fileKey: string;
  secret: SecretName;
  /** Only for "dotenv": the name of the chosen environment, '' = Default. */
  environment?: string;
  /** The value that is sent. It is never stored here, only a salted hash. */
  value: string;
}

/** The hosts that one value may go to. */
interface Grant {
  salt: string;
  hash: string;
  hosts: string[];
}

/**
 * Values of "secret" placeholders, and the hosts that values of "secret", "dotenv" and "env" may go to.
 * The hosts belong to a hash of the value, so a new value asks again, also when another window or program
 * changed it. Use one store per window: it does its changes one after the other.
 */
export class SecretStore {
  private changes: Promise<unknown> = Promise.resolve();

  constructor(private readonly secrets: vscode.SecretStorage) {}

  async get(fileKey: string, name: string): Promise<string | undefined> {
    return this.secrets.get(secretKey(fileKey, name));
  }

  /** A new value forgets the hosts. '' deletes the secret. */
  set(fileKey: string, name: string, value: string): Promise<void> {
    return this.change(async () => {
      const key = secretKey(fileKey, name);
      if (value !== '' && (await this.secrets.get(key)) === value) {
        return;
      }
      // First the hosts: if the second step fails, VS Code asks once more.
      await this.secrets.delete(grantKey({ fileKey, secret: { type: 'secret', name }, value }));
      await (value === '' ? this.secrets.delete(key) : this.secrets.store(key, value));
    });
  }

  /** May this value go to this host? "host" can be a full address. */
  async isAllowed(use: SecretUse, host: string): Promise<boolean> {
    const origin = originOf(host);
    return origin !== undefined && (await this.hostsOf(use)).includes(origin);
  }

  /** The user agreed that this value goes to this host. */
  allow(use: SecretUse, host: string): Promise<void> {
    return this.change(async () => {
      const origin = originOf(host);
      if (origin === undefined) {
        throw new Error('No web address: the host of a secret must start with http:// or https://');
      }
      const hosts = new Set([...(await this.hostsOf(use)), origin]);
      const salt = randomBytes(16).toString('hex');
      const grant: Grant = { salt, hash: hashOf(salt, use.value), hosts: [...hosts] };
      await this.secrets.store(grantKey(use), JSON.stringify(grant));
    });
  }

  private async hostsOf(use: SecretUse): Promise<string[]> {
    const grant = parseGrant(await this.secrets.get(grantKey(use)));
    return grant && grant.hash === hashOf(grant.salt, use.value) ? grant.hosts : [];
  }

  private change(work: () => Promise<void>): Promise<void> {
    const result = this.changes.then(work);
    this.changes = result.catch(() => undefined);
    return result;
  }
}

function secretKey(fileKey: string, name: string): string {
  return PREFIX + 'secret:' + sha256(JSON.stringify([fileKey, name]));
}

function grantKey({ fileKey, secret: { type, name }, environment }: SecretUse): string {
  const place = type === 'dotenv' ? (environment ?? '') : '';
  return PREFIX + 'hosts:' + sha256(JSON.stringify([fileKey, type, place, name]));
}

function hashOf(salt: string, value: string): string {
  return sha256(salt + value);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Scheme, host and port. */
function originOf(host: string): string | undefined {
  const url = URL.canParse(host) ? new URL(host) : undefined;
  return url?.protocol === 'http:' || url?.protocol === 'https:' ? url.origin : undefined;
}

function parseGrant(text: string | undefined): Grant | undefined {
  try {
    const { salt, hash, hosts } = (JSON.parse(text ?? '{}') ?? {}) as Partial<
      Record<keyof Grant, unknown>
    >;
    return typeof salt === 'string' && typeof hash === 'string' && Array.isArray(hosts)
      ? { salt, hash, hosts: hosts.filter((host) => typeof host === 'string') }
      : undefined;
  } catch {
    return undefined;
  }
}
