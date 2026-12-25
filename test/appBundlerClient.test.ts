// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BUNDLE_TIMEOUT_MS, BundlerClient } from '../src/apps/bundler/client';

// A fake bundler Worker: answers by appRoot. "crash" ends the Worker, "hang" blocks it.
const FAKE_WORKER = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', (msg) => {
  if (msg.appRoot === 'crash') { throw new Error('boom'); }
  if (msg.appRoot === 'hang') { for (;;) {} }
  setTimeout(() => {
    parentPort.postMessage({ id: msg.id, result: { ok: true, js: msg.appRoot + ':' + msg.nodeModules.join(','), css: '' } });
  }, msg.appRoot === 'slow' ? 50 : 0);
});
`;

describe('BundlerClient', () => {
  let dir: string;
  let workerFile: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'aitoolbelt-bundler-'));
    workerFile = path.join(dir, 'fake-worker.cjs');
    await writeFile(workerFile, FAKE_WORKER);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('matches answers to requests by id', async () => {
    const client = new BundlerClient(workerFile);
    try {
      const [slow, fast] = await Promise.all([
        client.bundle('slow', ['/nm']),
        client.bundle('fast', []),
      ]);
      expect(slow).toEqual({ ok: true, js: 'slow:/nm', css: '' });
      expect(fast).toEqual({ ok: true, js: 'fast:', css: '' });
    } finally {
      client.dispose();
    }
  });

  it('fails open builds after a crash and starts a new Worker', async () => {
    const client = new BundlerClient(workerFile);
    try {
      const crashed = await client.bundle('crash', []);
      expect(crashed.ok).toBe(false);
      if (!crashed.ok) {
        expect(crashed.errors[0]?.text).toContain('crashed');
      }
      expect(await client.bundle('again', [])).toMatchObject({ ok: true, js: 'again:' });
    } finally {
      client.dispose();
    }
  });

  it('fails a build after the time limit and restarts the Worker', async () => {
    // Fake timers: a short real limit would also stop a new Worker that starts slowly.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const client = new BundlerClient(workerFile);
    try {
      const hanging = client.bundle('hang', []);
      vi.advanceTimersByTime(BUNDLE_TIMEOUT_MS);
      const hung = await hanging;
      expect(hung.ok).toBe(false);
      if (!hung.ok) {
        expect(hung.errors[0]?.text).toContain('longer than');
      }
      expect(await client.bundle('after', [])).toMatchObject({ ok: true, js: 'after:' });
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  it('fails open builds on dispose', async () => {
    const client = new BundlerClient(workerFile);
    const open = client.bundle('hang', []);
    client.dispose();
    expect((await open).ok).toBe(false);
  });

  it('returns a failure when the Worker file does not exist', async () => {
    const client = new BundlerClient(path.join(dir, 'missing.js'));
    try {
      expect((await client.bundle('x', [])).ok).toBe(false);
    } finally {
      client.dispose();
    }
  });
});
