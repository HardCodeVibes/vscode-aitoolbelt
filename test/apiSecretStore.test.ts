// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SecretStore, type SecretUse } from '../src/api/secretStore';
import { FakeSecretStorage } from './helpers/fakeSecretStorage';

const FILE = 'file:///w/shop-api.yaml';
const HOST = 'https://a.test';

let storage: FakeSecretStorage;
let store: SecretStore;

beforeEach(() => {
  storage = new FakeSecretStorage();
  store = new SecretStore(storage);
});

const use = (more: Partial<SecretUse> = {}): SecretUse => ({
  fileKey: FILE,
  secret: { type: 'secret', name: 'token' },
  value: 'abc123',
  ...more,
});
const dotenv = (more: Partial<SecretUse> = {}) =>
  use({ secret: { type: 'dotenv', name: 'token' }, environment: '', ...more });
const env = (more: Partial<SecretUse> = {}) =>
  use({ secret: { type: 'env', name: 'token' }, ...more });

describe('values', () => {
  it('a secret belongs to its file, name and hosts; a new value forgets the hosts', async () => {
    expect(await store.get(FILE, 'token')).toBeUndefined();
    await store.set(FILE, 'token', 'abc123');
    expect(await store.get(FILE, 'token')).toBe('abc123');
    expect(await store.isAllowed(use(), HOST)).toBe(false);
    expect(await store.get(FILE, 'other')).toBeUndefined();
    expect(await store.get('file:///w/other.yaml', 'token')).toBeUndefined();

    await store.allow(use(), HOST);
    await store.allow(use(), 'http://localhost:8080');
    await store.allow(use(), HOST);
    const areAllowed = async (value: string): Promise<boolean[]> => [
      await store.isAllowed(use({ value }), HOST),
      await store.isAllowed(use({ value }), 'http://localhost:8080'),
    ];
    expect(await areAllowed('abc123')).toEqual([true, true]);
    // The same value again is not new.
    await store.set(FILE, 'token', 'abc123');
    expect(await areAllowed('abc123')).toEqual([true, true]);

    await store.set(FILE, 'token', 'new');
    expect(await store.get(FILE, 'token')).toBe('new');
    expect(await areAllowed('new')).toEqual([false, false]);
    await store.set(FILE, 'token', 'abc123');
    expect(await store.get(FILE, 'token')).toBe('abc123');
    expect(await areAllowed('abc123')).toEqual([false, false]);
  });

  it('"" deletes the secret and its hosts', async () => {
    await store.set(FILE, 'token', 'abc123');
    await store.allow(use(), HOST);
    await store.set(FILE, 'token', '');
    expect(await store.get(FILE, 'token')).toBeUndefined();
    expect(storage.items.size).toBe(0);
  });

  it('two names never share a key', async () => {
    await store.set('a', 'b:c', 'first');
    await store.set('a:b', 'c', 'second');
    expect(await store.get('a', 'b:c')).toBe('first');
    expect(await store.get('a:b', 'c')).toBe('second');
    for (const key of storage.items.keys()) {
      expect(key).toMatch(/^aitoolbelt\.api\.secret:[0-9a-f]{64}$/);
    }
  });

  it('keeps values with all characters', async () => {
    const value = ' "ä😀\n\0 ';
    await store.set(FILE, 'token', value);
    expect(await store.get(FILE, 'token')).toBe(value);
  });
});

describe.each([
  ['secret', use],
  ['dotenv', dotenv],
  ['env', env],
])('hosts of %s values', (_, make) => {
  it('asks for each host, with scheme and port', async () => {
    expect(await store.isAllowed(make(), HOST)).toBe(false);
    await store.allow(make(), HOST);
    expect(await store.isAllowed(make(), HOST)).toBe(true);
    for (const other of ['http://a.test', 'https://a.test:8443', 'https://b.a.test']) {
      expect(await store.isAllowed(make(), other)).toBe(false);
    }
  });

  it('reads the host out of an address', async () => {
    await store.allow(make(), 'https://A.test:443/x?y');
    expect(await store.isAllowed(make(), HOST)).toBe(true);
  });

  it('refuses what is no web address', async () => {
    for (const host of ['', 'a.test', 'file:///x', 'data:x']) {
      await expect(store.allow(make(), host)).rejects.toThrow('No web address');
      expect(await store.isAllowed(make(), host)).toBe(false);
    }
  });

  it('asks again for a changed value, and never stores the value', async () => {
    await store.allow(make(), HOST);
    expect(await store.isAllowed(make({ value: 'changed' }), HOST)).toBe(false);
    await store.allow(make({ value: 'changed' }), 'https://b.test');
    expect(await store.isAllowed(make({ value: 'changed' }), HOST)).toBe(false);
    expect(await store.isAllowed(make({ value: 'changed' }), 'https://b.test')).toBe(true);
    expect(await store.isAllowed(make(), HOST)).toBe(false);
    expect(JSON.stringify([...storage.items])).not.toMatch(/abc123|changed/);
  });

  it('belongs to its file, name and type', async () => {
    await store.allow(make(), HOST);
    expect(await store.isAllowed(make({ fileKey: 'file:///w/b.yaml' }), HOST)).toBe(false);
    const { type } = make().secret;
    expect(await store.isAllowed(make({ secret: { type, name: 'b' } }), HOST)).toBe(false);
    for (const other of [use, dotenv, env].filter((item) => item !== make)) {
      expect(await store.isAllowed(other(), HOST)).toBe(false);
    }
  });

  it('keeps all hosts that are allowed at the same time', async () => {
    const hosts = Array.from({ length: 10 }, (_item, index) => `https://h${index}.test`);
    await Promise.all(hosts.map((host) => store.allow(make(), host)));
    expect(await Promise.all(hosts.map((host) => store.isAllowed(make(), host)))).toEqual(
      hosts.map(() => true),
    );
  });

  it('asks again when the stored data is broken', async () => {
    await store.allow(make(), HOST);
    for (const broken of ['{', 'null', '[]', '{"salt":1,"hash":2,"hosts":3}']) {
      for (const key of storage.items.keys()) {
        storage.items.set(key, broken);
      }
      expect(await store.isAllowed(make(), HOST)).toBe(false);
    }
    await store.allow(make(), HOST);
    expect(await store.isAllowed(make(), HOST)).toBe(true);
  });
});

describe('hosts', () => {
  it('a dotenv value belongs to its environment', async () => {
    await store.allow(dotenv({ environment: 'staging' }), HOST);
    expect(await store.isAllowed(dotenv({ environment: 'staging' }), HOST)).toBe(true);
    expect(await store.isAllowed(dotenv({ environment: 'production' }), HOST)).toBe(false);
    expect(await store.isAllowed(dotenv(), HOST)).toBe(false);
  });

  it('uses another salt each time, so equal values cannot be seen', async () => {
    await store.allow(env(), HOST);
    await store.allow(env({ fileKey: 'other' }), HOST);
    const hashes = [...storage.items.values()].map(
      (text) => (JSON.parse(text) as { hash: string }).hash,
    );
    expect(new Set(hashes).size).toBe(2);
  });

  it('a new value of another window does not get the hosts of the old one', async () => {
    const other = new SecretStore(storage);
    await store.set(FILE, 'token', 'abc123');
    await Promise.all([store.allow(use(), HOST), other.set(FILE, 'token', 'new')]);
    expect(await store.get(FILE, 'token')).toBe('new');
    expect(await store.isAllowed(use({ value: 'new' }), HOST)).toBe(false);
  });

  it('goes on after an error of the storage', async () => {
    vi.spyOn(storage, 'store').mockRejectedValueOnce(new Error('locked'));
    await expect(store.set(FILE, 'token', 'abc123')).rejects.toThrow('locked');
    await store.set(FILE, 'token', 'abc123');
    expect(await store.get(FILE, 'token')).toBe('abc123');
  });
});
