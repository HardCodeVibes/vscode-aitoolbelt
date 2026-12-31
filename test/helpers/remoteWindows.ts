// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Several windows of one computer for the tests of the remote control: they share the global storage,
// the secrets and the ports, but each one has its own manager.

import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import { vi } from 'vitest';
import type * as vscode from 'vscode';

import { ProgressStore } from '../../src/progress/store';
import { hashPassword } from '../../src/remote/password';
import { RemoteManager, type RemoteParts } from '../../src/remote/remoteManager';
import { RemoteStore } from '../../src/remote/store';
import { KEY_HEADER } from '../../src/remote/types';
import { FakeSecretStorage } from './fakeSecretStorage';
import { FakeUri } from './fakeUri';
import { FakeEmitter } from './progressVscode';
import { memento, settings } from './tabsVscode';

export const PASSWORD = 'correct horse';
export const PASSWORD_KEY = 'aitoolbelt.remoteControl.password';
export const CERTIFICATE_KEY = 'aitoolbelt.remoteControl.certificate';
/** The checks of the windows run this often, so a test does not wait for 5 s. */
export const CHECK_MS = 50;

/** Like the real one, it tells all windows about a change. */
class SharedSecrets extends FakeSecretStorage {
  private readonly changed = new FakeEmitter();

  override readonly onDidChange = vi.fn((listener: (event: { key: string }) => unknown) =>
    this.changed.event((event) => listener(event as { key: string })),
  );

  override async store(key: string, value: string): Promise<void> {
    await super.store(key, value);
    this.changed.fire({ key });
  }
}

function listenOnce(port: number, address: string): Promise<net.Server | undefined> {
  const server = net.createServer();
  return new Promise((resolve) => {
    server.once('error', () => {
      resolve(undefined);
    });
    server.listen(port, address, () => {
      resolve(server);
    });
  });
}

const closeServer = (server: net.Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
  });

/** A port that is free now. Below the ports that the system gives to other tests. */
export async function freePort(): Promise<number> {
  for (;;) {
    // Each worker of Vitest has its own range, so test files at the same time do not take it away.
    const worker = Number(process.env.VITEST_POOL_ID ?? 0) % 20;
    const port = 20_000 + worker * 500 + Math.floor(Math.random() * 400);
    const server = await listenOnce(port, '127.0.0.1');
    if (server) {
      await closeServer(server);
      return port;
    }
  }
}

export class RemoteWindows {
  readonly secrets = new SharedSecrets();
  readonly globalState = memento();
  /** The addresses that the computer has now. */
  addresses: { name: string; address: string }[] = [];
  /** Is added to the real time. */
  offset = 0;
  /** The first port that is tried. */
  port = 0;
  readonly now = (): number => Date.now() + this.offset;
  readonly store: RemoteStore;
  readonly pageFolder: string;
  private readonly cleanups: (() => Promise<void> | void)[] = [];

  private constructor(readonly folder: string) {
    this.store = new RemoteStore(path.join(folder, 'remote'), this.now);
    this.pageFolder = path.join(folder, 'page');
  }

  static async create(): Promise<RemoteWindows> {
    const windows = new RemoteWindows(await fs.mkdtemp(path.join(os.tmpdir(), 'remote-manager-')));
    await fs.mkdir(windows.pageFolder);
    await fs.writeFile(path.join(windows.pageFolder, 'index.js'), 'let page;');
    windows.port = await freePort();
    settings.set('aitoolbelt.remoteControl.port', windows.port);
    return windows;
  }

  /** As if the remote control was used before, so a start asks nothing. */
  async setUp(access: 'computer' | 'network' = 'computer'): Promise<void> {
    this.secrets.items.set(PASSWORD_KEY, await hashPassword(PASSWORD));
    await this.globalState.update('aitoolbelt.remoteControl.access', { access });
  }

  open(parts: Partial<RemoteParts> = {}): { manager: RemoteManager; progress: ProgressStore } {
    const context = {
      globalStorageUri: FakeUri.file(this.folder),
      extensionUri: FakeUri.file(this.folder),
      secrets: this.secrets,
      globalState: this.globalState,
      workspaceState: memento(),
    } as unknown as vscode.ExtensionContext;
    const progress = new ProgressStore(context);
    const manager = new RemoteManager(context, progress, {
      now: this.now,
      checkMs: CHECK_MS,
      addresses: () => this.addresses,
      pageFolder: this.pageFolder,
      ...parts,
    });
    this.cleanups.push(() => {
      manager.dispose();
      progress.dispose();
    });
    return { manager, progress };
  }

  /** Another program takes the port. */
  async block(port: number, address = '127.0.0.1'): Promise<void> {
    const server = await listenOnce(port, address);
    if (server === undefined) {
      throw new Error(`The port ${port} is not free.`);
    }
    this.cleanups.push(() => closeServer(server));
  }

  /** The files that a window leaves when it crashes as the host. */
  async crashedHost(port: number): Promise<void> {
    const id = 'crashed';
    const time = this.now();
    // Nobody listens on this port.
    const entry = { id, port: 1, token: 'token', updatedAt: time, focusedAt: time };
    await this.store.writeWindow(entry);
    await this.store.writeState({
      version: 1,
      port,
      access: 'computer',
      hostId: id,
      startedAt: time,
    });
  }

  async dispose(): Promise<void> {
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      await cleanup();
    }
    // Work that was running at the dispose can write one more file.
    await fs.rm(this.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/** The headers of a phone that is signed in. */
export interface Phone extends Record<string, string> {
  Cookie: string;
  [KEY_HEADER]: string;
}

export interface Answer {
  status: number;
  cookie: string;
  text: string;
}

/** Rejects when nobody listens. */
export function ask(
  port: number,
  target: string,
  { body, phone, address = '127.0.0.1' }: { body?: object; phone?: Phone; address?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: address,
        port,
        path: target,
        method: body ? 'POST' : 'GET',
        agent: false,
        headers: {
          ...phone,
          ...(body && {
            Origin: `http://127.0.0.1:${port}`,
            'Content-Type': 'application/json',
          }),
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
        });
        response.on('error', reject);
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            cookie: response.headers['set-cookie']?.[0]?.split(';')[0] ?? '',
            text,
          });
        });
      },
    );
    request.on('error', reject);
    request.end(body && JSON.stringify(body));
  });
}

export async function signIn(port: number, password = PASSWORD): Promise<Phone> {
  const { status, cookie, text } = await ask(port, '/api/sign-in', {
    body: { user: os.userInfo().username, password },
  });
  if (status !== 200) {
    throw new Error(`The sign-in failed with ${status}.`);
  }
  return { Cookie: cookie, [KEY_HEADER]: (JSON.parse(text) as { key: string }).key };
}
