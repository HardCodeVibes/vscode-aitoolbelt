// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as tls from 'node:tls';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { l10n } from 'vscode';

import { HOST_CHECK_MS } from '../src/remote/election';
import { checkPassword } from '../src/remote/password';
import { errorText } from '../src/remote/errorText';
import { RemoteProblem } from '../src/remote/remoteProblem';
import type { RemoteManager } from '../src/remote/remoteManager';
import { RemoteStore } from '../src/remote/store';
import type { RemoteState, TerminalView, WindowView } from '../src/remote/types';
import { connectWindow } from '../src/remote/windowApi';
import { TerminalRegistry } from '../src/terminals/registry';
import { watchShells } from '../src/terminals/watch';
import { ui } from './helpers/boardUiVscode';
import { host as progressHost } from './helpers/progressVscode';
import {
  ask,
  CERTIFICATE_KEY,
  CHECK_MS,
  freePort,
  PASSWORD,
  PASSWORD_KEY,
  RemoteWindows,
  signIn,
  type Phone,
} from './helpers/remoteWindows';
import { addTerminal, remote, resetRemote, startCommand } from './helpers/remoteVscode';
import { changeSetting, settings } from './helpers/tabsVscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/remoteVscode')>('./helpers/remoteVscode')
  ).fakeVscode(),
);

/** Play addresses of the network. macOS has only 127.0.0.1 on its loopback interface. */
const WIFI = { name: 'wifi', address: '127.0.0.2' };
const OTHER = { name: 'other', address: '127.0.0.3' };
const hasNetwork = process.platform !== 'darwin';
const MINUTE_MS = 60_000;

let windows: RemoteWindows;

beforeEach(async () => {
  resetRemote();
  windows = await RemoteWindows.create();
});

afterEach(async () => {
  await windows.dispose();
});

const waitUntil = (check: () => Promise<void> | void, timeout = 10_000): Promise<void> =>
  vi.waitFor(check, { timeout, interval: 20 });
/** Long enough for several checks of each window. */
const someChecks = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, CHECK_MS * 8));

async function hostsOf(managers: readonly RemoteManager[]): Promise<RemoteManager[]> {
  const all = await Promise.all(managers.map((manager) => manager.status()));
  return managers.filter((_manager, index) => all[index]?.isHost);
}

const allOn = (managers: readonly RemoteManager[]): Promise<void> =>
  waitUntil(async () => {
    const all = await Promise.all(managers.map((manager) => manager.status()));
    expect(all.map(({ isOn }) => isOn)).toEqual(managers.map(() => true));
  });

async function stateNow(): Promise<RemoteState> {
  const state = await windows.store.readState();
  if (!state) {
    throw new Error('The remote control is off.');
  }
  return state;
}

const isClosed = async (port: number): Promise<void> => {
  await expect(ask(port, '/')).rejects.toThrow('ECONNREFUSED');
};

/** Of the certificate that the server shows to a browser. */
const fingerprintOf = (port: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
      resolve(socket.getPeerCertificate().fingerprint256);
      socket.destroy();
    });
    socket.on('error', reject);
  });

const messages = (kind: string): string[] =>
  progressHost.message.mock.calls.filter(([own]) => own === kind).map(([, text]) => String(text));

const visibleItems = (): unknown[] =>
  progressHost.statusItems
    .filter((item) => item.visible)
    .map(({ text, command }) => [text, command]);

/** Answers the input boxes like a user: a text that the check refuses cannot be sent. */
function typePasswords(...texts: (string | undefined)[]): string[] {
  const refused: string[] = [];
  ui.inputBox.mockImplementation((options) => {
    const { validateInput, password } = options as {
      validateInput: (text: string) => string | undefined;
      password: boolean;
    };
    expect(password).toBe(true);
    for (;;) {
      const text = texts.shift();
      if (text === undefined || !validateInput(text)) {
        return Promise.resolve(text);
      }
      refused.push(text);
    }
  });
  return refused;
}

const pickAccess = (access: 'computer' | 'network'): void => {
  ui.quickPick.mockImplementation((items) =>
    Promise.resolve((items as { access: string }[]).find((item) => item.access === access)),
  );
};

describe('first start', () => {
  it('asks for the access and the password, and then serves the page', async () => {
    pickAccess('computer');
    const refused = typePasswords('short', 'x'.repeat(1_001), PASSWORD, 'correct house', PASSWORD);
    const { manager } = windows.open();
    expect(await manager.start()).toBe(true);
    expect(refused).toEqual(['short', 'x'.repeat(1_001), 'correct house']);
    const [items] = ui.quickPick.mock.calls[0] ?? [];
    expect((items as { label: string }[]).map(({ label }) => label)).toEqual([
      'This Computer Only',
      'Local Network',
    ]);
    const status = await manager.status();
    expect(status).toMatchObject({
      isOn: true,
      isHost: true,
      windowCount: 1,
      hasPassword: true,
      devices: [],
      userName: os.userInfo().username,
      state: { port: windows.port, access: 'computer' },
    });
    expect(status.certificate?.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect((await ask(windows.port, '/')).status).toBe(200);
    expect(await checkPassword(PASSWORD, windows.secrets.items.get(PASSWORD_KEY) ?? '')).toBe(true);
    expect(visibleItems()).toEqual([['$(broadcast) Remote', 'aitoolbelt.openRemoteControl']]);
    expect(progressHost.executeCommand).toHaveBeenCalledWith(
      'setContext',
      'aitoolbelt.remoteControlOn',
      true,
    );

    // The answers are kept for the next start.
    await manager.stop();
    await isClosed(windows.port);
    expect(await manager.start()).toBe(true);
    expect(ui.quickPick).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['access', () => undefined],
    [
      'password',
      () => {
        pickAccess('network');
        typePasswords(undefined);
      },
    ],
    [
      'second password',
      () => {
        pickAccess('network');
        typePasswords(PASSWORD, undefined);
      },
    ],
  ])('stays off when the user cancels the question for the %s', async (_name, prepare) => {
    prepare();
    const { manager } = windows.open();
    expect(await manager.start()).toBe(false);
    await isClosed(windows.port);
    expect(await windows.store.readState()).toBeUndefined();
    expect(windows.secrets.items.size).toBe(0);
    expect(await manager.status()).toMatchObject({ isOn: false, isHost: false, windowCount: 0 });
    expect(visibleItems()).toEqual([]);
  });

  it('leaves nothing half started when the page is missing', async () => {
    await windows.setUp();
    await fs.rm(windows.pageFolder, { recursive: true });
    const { manager } = windows.open();
    await expect(manager.start()).rejects.toThrow('The page of the remote control is missing');
    await isClosed(windows.port);
    expect(await windows.store.readState()).toBeUndefined();
    expect(await windows.store.windows()).toEqual([]);
    expect(visibleItems()).toEqual([]);
  });

  it.runIf(hasNetwork)('tells that the network address does not work', async () => {
    await windows.setUp('network');
    windows.addresses = [WIFI];
    await windows.block(windows.port, WIFI.address);
    const { manager } = windows.open();
    expect(await manager.start()).toBe(true);
    expect((await ask(windows.port, '/')).status).toBe(200);
    await someChecks();
    expect(messages('warning')).toEqual([expect.stringMatching(/127\.0\.0\.2.*EADDRINUSE/)]);
  });
});

describe('a leftover state', () => {
  it('does not turn it on after VS Code was closed completely', async () => {
    await windows.setUp();
    await windows.crashedHost(windows.port);
    windows.store.removeWindowSync('crashed');
    const { manager } = windows.open();
    await someChecks();
    expect(await manager.status()).toMatchObject({ isOn: false });
    await isClosed(windows.port);
    expect(await windows.store.windows()).toEqual([]);
  });
});

describe('takeover', () => {
  it('keeps the port and the sessions when the host closes', async () => {
    await windows.setUp();
    // With the real time between two checks.
    const [a, b, c] = [1, 2, 3].map(() => windows.open({ checkMs: HOST_CHECK_MS }).manager) as [
      RemoteManager,
      RemoteManager,
      RemoteManager,
    ];
    await a.start();
    await allOn([a, b, c]);
    expect(await hostsOf([a, b, c])).toEqual([a]);
    expect((await a.status()).windowCount).toBe(3);
    const { port } = await stateNow();
    const phone = await signIn(port);

    a.dispose();
    await waitUntil(async () => {
      expect(await hostsOf([b, c])).toHaveLength(1);
    }, 6_000);
    expect((await stateNow()).port).toBe(port);
    const { status, text } = await ask(port, '/api/state', { phone });
    expect(status).toBe(200);
    expect((JSON.parse(text) as { windows: unknown[] }).windows).toHaveLength(2);
    expect(messages('warning')).toEqual([]);
  });

  it('replaces a host that crashed', async () => {
    await windows.setUp();
    await windows.crashedHost(windows.port);
    const { manager } = windows.open();
    await waitUntil(async () => {
      expect(await manager.status()).toMatchObject({ isOn: true, isHost: true });
    });
    expect((await stateNow()).port).toBe(windows.port);
    expect((await ask(windows.port, '/')).status).toBe(200);
  });

  it('uses the next port when another program keeps the port for more than 30 s', async () => {
    await windows.setUp();
    await windows.block(windows.port);
    await windows.crashedHost(windows.port);
    const { manager } = windows.open();
    await allOn([manager]);
    await someChecks();
    expect((await manager.status()).isHost).toBe(false);

    windows.offset += 31_000;
    await waitUntil(async () => {
      expect((await manager.status()).isHost).toBe(true);
    });
    const { port } = await stateNow();
    expect(port).toBeGreaterThan(windows.port);
    expect((await ask(port, '/')).status).toBe(200);
    await someChecks();
    expect(messages('warning')).toEqual([
      `Another program uses the port ${windows.port}. The remote control has a new address: http://127.0.0.1:${port}`,
    ]);
  });

  it('says in the language of the user that no port is free', async () => {
    await windows.setUp();
    settings.set('aitoolbelt.remoteControl.port', 80);
    const { manager } = windows.open();
    const error: unknown = await manager.start().catch((reason: unknown) => reason);
    const translate = vi
      .spyOn(l10n, 't')
      .mockImplementation((text: unknown) => `de: ${String(text)}`);
    try {
      expect(errorText(error)).toBe('de: The port must be a number from {0} to {1}.');
      expect(errorText(new RemoteProblem('ports-taken', 1, 2))).toBe(
        'de: All ports from {0} to {1} are already in use.',
      );
      expect(errorText(new RemoteProblem('ports-taken', 1, 1))).toBe(
        'de: The port {0} is already in use.',
      );
      expect(errorText(new RemoteProblem('devices-locked'))).toMatch(/^de: Another window/);
      expect(errorText(new Error('other'))).toBe('other');
    } finally {
      translate.mockRestore();
    }
  });

  it('steps down when another window took over while this one was stuck', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const next = await freePort();
    await windows.crashedHost(next);
    // The other window is gone too, so this one goes on with its port.
    await waitUntil(async () => {
      expect((await manager.status()).isHost).toBe(true);
    });
    expect((await ask(next, '/')).status).toBe(200);
    await isClosed(windows.port);
  });

  it('starts only one server when two windows start at the same time', async () => {
    await windows.setUp();
    const managers = [windows.open().manager, windows.open().manager];
    expect(await Promise.all(managers.map((manager) => manager.start()))).toEqual([true, true]);
    await allOn(managers);
    await someChecks();
    expect(await hostsOf(managers)).toHaveLength(1);
    expect((await stateNow()).port).toBe(windows.port);
    await isClosed(windows.port + 1);
  });

  it('goes on after a sleep of the computer', async () => {
    await windows.setUp();
    const managers = [1, 2, 3].map(() => windows.open().manager);
    await managers[0]?.start();
    await allOn(managers);
    const before = await stateNow();
    const phone = await signIn(before.port);

    windows.offset += 10 * MINUTE_MS;
    await someChecks();
    await allOn(managers);
    expect(await stateNow()).toEqual(before);
    expect(await hostsOf(managers)).toEqual([managers[0]]);
    const { status, text } = await ask(before.port, '/api/state', { phone });
    expect(status).toBe(200);
    expect((JSON.parse(text) as { windows: unknown[] }).windows).toHaveLength(3);
  });

  it('asks for the internet address again', async () => {
    await windows.setUp();
    const forwardA = vi.fn((port: number) => Promise.resolve(`https://a-${port}.devtunnels.ms`));
    const a = windows.open({ forwardPort: forwardA }).manager;
    await a.start();
    const forwardB = vi.fn((port: number) => Promise.resolve(`https://b-${port}.devtunnels.ms`));
    forwardB.mockResolvedValueOnce(undefined as never);
    const b = windows.open({ forwardPort: forwardB }).manager;
    await allOn([b]);
    // The host window does it, also when another window asks.
    expect(await b.forward()).toBe(`https://a-${windows.port}.devtunnels.ms`);
    expect(forwardB).not.toHaveBeenCalled();
    expect((await stateNow()).tunnel).toBe(`https://a-${windows.port}.devtunnels.ms`);

    progressHost.message.mockImplementation((_kind, _text, button) => Promise.resolve(button));
    a.dispose();
    await waitUntil(async () => {
      expect((await stateNow()).tunnel).toBe(`https://b-${windows.port}.devtunnels.ms`);
    });
    expect(progressHost.message.mock.calls.map(([, , button]) => button)).toEqual(['Forward Port']);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('No tunnel.'))],
    ['gives no address', () => Promise.resolve(undefined)],
  ])('forgets the internet address of the old host when VS Code %s', async (_name, forwardPort) => {
    await windows.setUp();
    const a = windows.open({
      forwardPort: () => Promise.resolve('https://a.devtunnels.ms'),
    }).manager;
    await a.start();
    const b = windows.open({ forwardPort }).manager;
    await allOn([b]);
    await a.forward();
    a.dispose();
    await waitUntil(async () => {
      expect(await stateNow()).not.toHaveProperty('tunnel');
    });
    expect((await b.status()).isHost).toBe(true);
    // The user can try it again with the button of the message.
    await waitUntil(() => {
      expect(messages('warning')).toHaveLength(1);
    });
  });

  it('asks for the internet address also when the old host closes during its question', async () => {
    await windows.setUp();
    const a = windows.open({ forwardPort: () => new Promise(() => undefined) }).manager;
    await a.start();
    const b = windows.open({
      forwardPort: () => Promise.resolve('https://b.devtunnels.ms'),
    }).manager;
    await allOn([b]);
    void a.forward();
    await waitUntil(async () => {
      expect((await stateNow()).forward).toBe('waiting');
    });
    a.dispose();
    await waitUntil(async () => {
      expect((await stateNow()).tunnel).toBe('https://b.devtunnels.ms');
    });
    expect(await stateNow()).not.toHaveProperty('forward');
  });

  it('does not speak of an old internet address when there was none', async () => {
    await windows.setUp();
    const a = windows.open({ forwardPort: () => new Promise(() => undefined) }).manager;
    await a.start();
    const b = windows.open({ forwardPort: () => Promise.resolve(undefined) }).manager;
    await allOn([b]);
    void a.forward();
    await waitUntil(async () => {
      expect((await stateNow()).forward).toBe('waiting');
    });
    a.dispose();
    await waitUntil(async () => {
      expect((await stateNow()).forward).toBe('failed');
    });
    await someChecks();
    expect(messages('warning')).toEqual([]);
  });

  it('writes no answer of VS Code from before a stop into the next run', async () => {
    await windows.setUp();
    const answers: ((address: string | undefined) => void)[] = [];
    const { manager } = windows.open({
      forwardPort: () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    });
    await manager.start();
    const old = manager.forward();
    await waitUntil(() => {
      expect(answers).toHaveLength(1);
    });
    await manager.stop();
    await manager.start();
    answers[0]?.(undefined);
    await old;
    expect(await stateNow()).not.toHaveProperty('forward');
  });

  it('asks VS Code for the address also when its own check fails', async () => {
    await windows.setUp();
    let isBroken = false;
    const { manager } = windows.open({
      addresses: () => {
        if (isBroken) {
          throw new Error('The network is not ready.');
        }
        return [];
      },
      forwardPort: () => {
        isBroken = false;
        return Promise.resolve('https://a.devtunnels.ms');
      },
    });
    await manager.start();
    isBroken = true;
    expect(await manager.forward()).toBe('https://a.devtunnels.ms');
    expect(await stateNow()).toMatchObject({ tunnel: 'https://a.devtunnels.ms' });
    expect(await stateNow()).not.toHaveProperty('forward');
  });

  it('gets the internet address also in a window that does not know the host yet', async () => {
    await windows.setUp();
    const forwardPort = vi.fn(() => Promise.resolve('https://a.devtunnels.ms'));
    await windows.open({ forwardPort }).manager.start();
    // Right after the window opened: its first look at the host is not done.
    expect(await windows.open().manager.forward()).toBe('https://a.devtunnels.ms');
    expect(forwardPort).toHaveBeenCalledTimes(1);
  });

  it('asks VS Code only once when two windows want an internet address', async () => {
    await windows.setUp();
    let answer: (address: string) => void = () => undefined;
    const forwardPort = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    const a = windows.open({ forwardPort }).manager;
    await a.start();
    const b = windows.open().manager;
    await allOn([b]);
    await waitUntil(() => {
      expect(visibleItems()).toHaveLength(2);
    });
    const both = [a.forward(), b.forward()];
    await someChecks();
    expect(forwardPort).toHaveBeenCalledTimes(1);
    answer('https://a.devtunnels.ms');
    expect(await Promise.all(both)).toEqual(Array(2).fill('https://a.devtunnels.ms'));
    void a.forward();
    await waitUntil(() => {
      expect(forwardPort).toHaveBeenCalledTimes(2);
    });
  });
});

describe('while it is on', () => {
  it('stops for all windows', async () => {
    await windows.setUp();
    const a = windows.open().manager;
    const b = windows.open().manager;
    await a.start();
    await allOn([a, b]);
    expect(visibleItems()).toHaveLength(2);
    await b.stop();
    await waitUntil(async () => {
      expect((await a.status()).isOn).toBe(false);
      expect(visibleItems()).toEqual([]);
    });
    await isClosed(windows.port);
    expect(await windows.store.windows()).toEqual([]);
    expect(progressHost.executeCommand.mock.calls.filter(([, , on]) => on === false)).toHaveLength(
      2,
    );
  });

  it.runIf(hasNetwork)('uses the best other address when the network changes', async () => {
    await windows.setUp('network');
    windows.addresses = [WIFI, OTHER];
    const { manager } = windows.open();
    await manager.start();
    const { port, address } = await stateNow();
    expect(address).toBe(WIFI.address);
    // HTTP on the network address leads to HTTPS.
    expect((await ask(port, '/', { address: WIFI.address })).status).toBe(308);

    const changed = vi.fn();
    manager.onDidChange(changed);
    windows.addresses = [OTHER];
    await waitUntil(async () => {
      // Not at once: that would be a sleep.
      windows.offset += 2_000;
      expect((await stateNow()).address).toBe(OTHER.address);
    });
    await waitUntil(async () => {
      expect((await ask(port, '/', { address: OTHER.address })).status).toBe(308);
    });
    expect(changed).toHaveBeenCalled();
    await expect(ask(port, '/', { address: WIFI.address })).rejects.toThrow('ECONNREFUSED');

    // For example the Wi-Fi after a long break: until then, only the address of Docker was there.
    windows.addresses = [WIFI, OTHER];
    await waitUntil(async () => {
      expect((await stateNow()).address).toBe(WIFI.address);
    });
  });

  it.runIf(hasNetwork)(
    'changes the access without a restart, also from another window',
    async () => {
      await windows.setUp();
      windows.addresses = [WIFI, OTHER];
      const a = windows.open().manager;
      const b = windows.open().manager;
      await a.start();
      await allOn([a, b]);
      const { port } = await stateNow();
      const before = (await a.status()).certificate?.fingerprint;
      await expect(ask(port, '/', { address: OTHER.address })).rejects.toThrow('ECONNREFUSED');

      await b.setAccess('network', OTHER.address);
      await waitUntil(async () => {
        expect((await ask(port, '/', { address: OTHER.address })).status).toBe(308);
      });
      expect(await stateNow()).toMatchObject({ access: 'network', address: OTHER.address, port });
      // The address must be in the certificate.
      expect((await a.status()).certificate?.fingerprint).not.toBe(before);

      await b.setAccess('computer');
      await waitUntil(async () => {
        await expect(ask(port, '/', { address: OTHER.address })).rejects.toThrow('ECONNREFUSED');
      });
      expect(await stateNow()).not.toHaveProperty('address');
      expect((await ask(port, '/')).status).toBe(200);
    },
  );

  it.runIf(hasNetwork)(
    'keeps address and certificate in a short break of the network',
    async () => {
      await windows.setUp('network');
      windows.addresses = [WIFI, OTHER];
      const { manager } = windows.open();
      await manager.start();
      const { port } = await stateNow();
      const before = await fingerprintOf(port);
      const expectSame = async (): Promise<void> => {
        await someChecks();
        expect((await stateNow()).address).toBe(WIFI.address);
        expect(await fingerprintOf(port)).toBe(before);
        expect((await manager.status()).certificate?.fingerprint).toBe(before);
      };

      windows.addresses = [OTHER];
      await expectSame();
      windows.offset += 10_000;
      await expectSame();
      // The computer sleeps, and the Wi-Fi is not back at once.
      windows.offset += 10 * MINUTE_MS;
      await expectSame();
      windows.addresses = [WIFI, OTHER];
      await expectSame();
      expect((await ask(port, '/', { address: WIFI.address })).status).toBe(308);
    },
  );

  it.runIf(hasNetwork)('turns HTTPS off with the setting', async () => {
    await windows.setUp('network');
    windows.addresses = [WIFI];
    const { manager } = windows.open();
    await manager.start();
    const { port } = await stateNow();
    changeSetting('aitoolbelt.remoteControl.https', false);
    await waitUntil(async () => {
      expect((await ask(port, '/', { address: WIFI.address })).status).toBe(200);
    });
    expect((await manager.status()).certificate).toBeUndefined();
  });

  it('signs devices out, and all of them with a new password', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const first = await signIn(windows.port);
    const second = await signIn(windows.port);
    const { devices } = await manager.status();
    expect(devices).toHaveLength(2);
    const statusOf = async (phone: Phone): Promise<number> =>
      (await ask(windows.port, '/api/state', { phone })).status;

    await manager.signOut(devices[0]?.hash ?? '');
    expect([await statusOf(first), await statusOf(second)].sort()).toEqual([200, 401]);

    typePasswords(undefined);
    expect(await manager.changePassword()).toBe(false);
    expect((await manager.status()).devices).toHaveLength(1);
    typePasswords('another horse', 'another horse');
    expect(await manager.changePassword()).toBe(true);
    expect([await statusOf(first), await statusOf(second)]).toEqual([401, 401]);
    await expect(signIn(windows.port)).rejects.toThrow('401');
    await signIn(windows.port, 'another horse');
  });

  it('signs out a device that used the old password in the last moment', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const store = windows.secrets.store.bind(windows.secrets);
    vi.spyOn(windows.secrets, 'store').mockImplementation(async (key, value) => {
      // The devices are out already, but the old password is still the right one.
      await signIn(windows.port);
      await store(key, value);
    });
    typePasswords('another horse', 'another horse');
    expect(await manager.changePassword()).toBe(true);
    expect((await manager.status()).devices).toEqual([]);
  });

  it('changes no password when it cannot sign out the devices', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const phone = await signIn(windows.port);
    const before = windows.secrets.items.get(PASSWORD_KEY);
    // The lock of a window that crashed.
    await fs.writeFile(path.join(windows.folder, 'remote', 'sessions.lock'), '');
    typePasswords('another horse', 'another horse');
    await expect(manager.changePassword()).rejects.toThrow('locked');
    expect(windows.secrets.items.get(PASSWORD_KEY)).toBe(before);
    expect((await ask(windows.port, '/api/state', { phone })).status).toBe(200);
  });

  it('says that the new password is saved when only the last sign-out fails', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const before = windows.secrets.items.get(PASSWORD_KEY);
    const store = windows.secrets.store.bind(windows.secrets);
    vi.spyOn(windows.secrets, 'store').mockImplementation(async (key, value) => {
      await store(key, value);
      // The lock of a window that crashed right now.
      await fs.writeFile(path.join(windows.folder, 'remote', 'sessions.lock'), '');
    });
    typePasswords('another horse', 'another horse');
    await expect(manager.changePassword()).rejects.toThrow(
      /^The new password is saved, but .* can still be signed in/,
    );
    expect(windows.secrets.items.get(PASSWORD_KEY)).not.toBe(before);
  });

  it('makes QR codes invalid with a new password', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const code = await manager.newCode();
    typePasswords('another horse', 'another horse');
    await manager.changePassword();
    const use = async (value: string): Promise<number> =>
      (await ask(windows.port, '/api/sign-in', { body: { code: value } })).status;
    expect(await use(code)).toBe(401);
    expect(await use(await manager.newCode())).toBe(200);
  });

  it('makes a code for one sign-in, but not when it is off', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await expect(manager.newCode()).rejects.toThrow('off');
    await manager.start();
    const code = await manager.newCode();
    const use = async (): Promise<number> =>
      (await ask(windows.port, '/api/sign-in', { body: { code } })).status;
    expect([await use(), await use()]).toEqual([200, 401]);
  });

  it('knows if a code can still be used', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const used = await manager.newCode();
    const old = await manager.newCode();
    expect([await manager.isCodeOpen(used), await manager.isCodeOpen(old)]).toEqual([true, true]);
    await ask(windows.port, '/api/sign-in', { body: { code: used } });
    expect([await manager.isCodeOpen(used), await manager.isCodeOpen(old)]).toEqual([false, true]);
    windows.offset += 5 * MINUTE_MS + 1;
    expect(await manager.isCodeOpen(old)).toBe(false);
  });

  it('makes a new certificate', async () => {
    await windows.setUp();
    const a = windows.open().manager;
    const b = windows.open().manager;
    await a.start();
    await allOn([b]);
    const before = windows.secrets.items.get(CERTIFICATE_KEY);
    await b.newCertificate();
    expect(windows.secrets.items.get(CERTIFICATE_KEY)).not.toBe(before);
    // The host is another window, and it must use the new one.
    const { certificate } = await b.status();
    await waitUntil(async () => {
      expect(await fingerprintOf(windows.port)).toBe(certificate?.fingerprint);
    });
  });

  it('sends changes of the progresses to the phone', async () => {
    await windows.setUp();
    const { manager, progress } = windows.open();
    await manager.start();
    const phone = await signIn(windows.port);
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${windows.port}/api/events`, {
      headers: phone,
      signal: controller.signal,
    });
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
    await progress.refresh();
    let text = '';
    while (!text.includes('data: {"kind":"progress"}')) {
      const part = await reader?.read();
      expect(part?.done).toBe(false);
      text += part?.value ?? '';
    }
    controller.abort();
  });
});

describe('windows on the phone', () => {
  const controllers: AbortController[] = [];
  afterEach(() => {
    controllers.splice(0).forEach((controller) => {
      controller.abort();
    });
  });

  /** Counts the events that tell the phone to load the list again. */
  async function countLists(phone: Phone): Promise<() => number> {
    const controller = new AbortController();
    controllers.push(controller);
    const response = await fetch(`http://127.0.0.1:${windows.port}/api/events`, {
      headers: phone,
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const { body } = response;
    let text = '';
    void (async () => {
      const decoder = new TextDecoder();
      for await (const part of body ?? []) {
        text += decoder.decode(part as Uint8Array, { stream: true });
      }
    })().catch(() => undefined); // The end of the test aborts it.
    // The events of the start are not part of the test.
    await someChecks();
    text = '';
    return () => {
      const count = text.split('{"kind":"tabs"}').length - 1;
      text = '';
      return count;
    };
  }
  const expectNews = (count: () => number): Promise<void> =>
    waitUntil(() => {
      expect(count()).toBeGreaterThan(0);
    });
  const namesOf = async (phone: Phone): Promise<number> => {
    const { text } = await ask(windows.port, '/api/state', { phone });
    return (JSON.parse(text) as { windows: unknown[] }).windows.length;
  };

  it('tells the phone when a window opens, closes or reloads', async () => {
    await windows.setUp();
    const a = windows.open().manager;
    await a.start();
    const phone = await signIn(windows.port);
    const count = await countLists(phone);

    const b = windows.open().manager;
    await expectNews(count);
    expect(await namesOf(phone)).toBe(2);
    await allOn([b]);
    await someChecks();
    count();

    // A reload: the same window gets a new id.
    b.dispose();
    const c = windows.open().manager;
    await expectNews(count);
    await allOn([c]);
    await someChecks();
    count();

    c.dispose();
    await expectNews(count);
    expect(await namesOf(phone)).toBe(1);
  });

  it('tells the phone when the entry of a crashed window is too old', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    const time = windows.now();
    const crashed = { id: 'crashed', port: 1, token: 'token', updatedAt: time, focusedAt: time };
    await windows.store.writeWindow(crashed);
    const count = await countLists(await signIn(windows.port));
    windows.offset += 91_000;
    await expectNews(count);
  });

  it('sends nothing for heartbeats', async () => {
    await windows.setUp();
    const managers = [windows.open().manager, windows.open().manager];
    await managers[0]?.start();
    await allOn(managers);
    const count = await countLists(await signIn(windows.port));
    for (let step = 0; step < 3; step++) {
      windows.offset += 40_000;
      await waitUntil(async () => {
        const ages = (await windows.store.windows()).map(
          (entry) => windows.now() - entry.updatedAt,
        );
        expect(ages).toHaveLength(2);
        expect(Math.max(...ages)).toBeLessThan(30_000);
      });
      await someChecks();
    }
    expect(count()).toBe(0);
  });

  it('tells the phone after a takeover when the old host window comes back', async () => {
    await windows.setUp();
    const a = windows.open().manager;
    await a.start();
    const b = windows.open().manager;
    await allOn([b]);
    const phone = await signIn(windows.port);
    a.dispose();
    await waitUntil(async () => {
      expect((await b.status()).isHost).toBe(true);
    });
    const count = await countLists(phone);
    const back = windows.open().manager;
    await expectNews(count);
    await allOn([back]);
    expect(await namesOf(phone)).toBe(2);
  });
});

describe('terminals', () => {
  async function terminalsOf(phone: Phone): Promise<(TerminalView & { windowId: string })[]> {
    const { text } = await ask(windows.port, '/api/state', { phone });
    const all = (JSON.parse(text) as { windows: WindowView[] }).windows;
    return all.flatMap(({ id, terminals }) => terminals.map((view) => ({ ...view, windowId: id })));
  }

  it('are read only while it is on', async () => {
    const dispose = vi.spyOn(TerminalRegistry.prototype, 'dispose');
    try {
      await windows.setUp();
      const terminal = addTerminal('zsh', { hasShellIntegration: true });
      const { manager } = windows.open();
      await someChecks();
      const early = startCommand(terminal, 'cat .env');
      expect(remote.startedCommand.count).toBe(0);

      await manager.start();
      expect(remote.startedCommand.count).toBe(1);
      const phone = await signIn(windows.port);
      const [view, ...others] = await terminalsOf(phone);
      expect(others).toEqual([]);
      expect(view).toMatchObject({ name: 'zsh', show: 'commands', isRunning: false });
      await early.end();

      await manager.stop();
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(remote.startedCommand.count).toBe(0);
      await manager.start();
      // The same terminal has the same id.
      expect((await terminalsOf(phone))[0]?.id).toBe(view?.id);
      manager.dispose();
      expect(dispose).toHaveBeenCalledTimes(2);
      expect(remote.startedCommand.count).toBe(0);
    } finally {
      dispose.mockRestore();
    }
  });

  it('get input only while it is allowed, also in a direct call of the window', async () => {
    await windows.setUp();
    const terminal = addTerminal('zsh', { hasShellIntegration: true, processId: 4711 });
    // As the extension does at its start. After a command, it is sure that the shell is idle.
    const watcher = watchShells();
    onTestFinished(() => {
      watcher.dispose();
    });
    await startCommand(terminal, 'ls').end();
    const { manager } = windows.open();
    await manager.start();
    const phone = await signIn(windows.port);
    const [view] = await terminalsOf(phone);
    const [entry] = await windows.store.windows();
    if (!view || !entry) {
      throw new Error('The terminal or its window is missing.');
    }
    const direct = connectWindow(entry);
    const target = `/api/windows/${view.windowId}/terminals/${view.id}`;
    const send = async (): Promise<unknown[]> => [
      (await ask(windows.port, `${target}/key`, { phone, body: { key: 'up' } })).status,
      await direct.sendKey(view.id, 'down'),
      await direct.sendText(view.id, 'ls'),
    ];
    const off = { ok: false, error: 'input-off' };
    const done = { ok: true, value: undefined };
    expect(await send()).toEqual([403, off, off]);
    expect(terminal.sendText).not.toHaveBeenCalled();

    await manager.setInputAllowed(true);
    expect(await send()).toEqual([204, done, done]);
    expect(terminal.sendText.mock.calls.map(([text]) => text)).toEqual([
      '\u001b[A',
      '\u001b[B',
      'ls',
      '\r',
    ]);
    await manager.setInputAllowed(false);
    expect(await send()).toEqual([403, off, off]);
    expect(terminal.sendText).toHaveBeenCalledTimes(4);

    expect((await ask(windows.port, `${target}/close`, { phone, body: {} })).status).toBe(204);
    expect(await terminalsOf(phone)).toEqual([]);
    const gone = await ask(windows.port, `${target}/screen`, { phone });
    expect([gone.status, gone.text]).toEqual([404, '{"error":"gone"}']);
  });

  it('keeps input allowed after a stop and a new start', async () => {
    await windows.setUp();
    const { manager } = windows.open();
    await manager.start();
    await manager.setInputAllowed(true);
    await manager.stop();
    expect((await manager.status()).isInputAllowed).toBe(true);
    await manager.start();
    expect((await manager.status()).isInputAllowed).toBe(true);
  });

  it('tell the phone about new output and about the switch', async () => {
    await windows.setUp();
    const terminal = addTerminal('zsh', { hasShellIntegration: true });
    const a = windows.open().manager;
    await a.start();
    const b = windows.open().manager;
    await allOn([b]);
    const phone = await signIn(windows.port);
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${windows.port}/api/events`, {
      headers: phone,
      signal: controller.signal,
    });
    let events = '';
    void (async () => {
      const decoder = new TextDecoder();
      for await (const part of response.body ?? []) {
        events += decoder.decode(part as Uint8Array, { stream: true });
      }
    })().catch(() => undefined); // The end of the test aborts it.
    try {
      // Both windows see the same terminals here. Each one tells about its own.
      const views = await terminalsOf(phone);
      expect(views).toHaveLength(2);
      const command = startCommand(terminal, 'npm test');
      command.write('secret output\r\n');
      const screens = await Promise.all(
        views.map(({ id, windowId }) =>
          ask(windows.port, `/api/windows/${windowId}/terminals/${id}/screen`, { phone }),
        ),
      );
      // The fake command gives its output only once, so one of the windows has it.
      expect(screens.map(({ text }) => text).join()).toContain('secret output');
      await command.end();
      await waitUntil(() => {
        for (const { id, windowId } of views) {
          expect(events).toContain(
            `data: {"kind":"screen","windowId":"${windowId}","terminalId":"${id}"}\n\n`,
          );
        }
      });
      expect(events).not.toContain('secret');
      await someChecks();

      for (const isAllowed of [true, false]) {
        events = '';
        await b.setInputAllowed(isAllowed);
        await waitUntil(() => {
          expect(events).toContain('{"kind":"tabs"}');
        });
        await someChecks();
      }
    } finally {
      controller.abort();
    }
  });
});

describe('autoStart', () => {
  beforeEach(() => {
    settings.set('aitoolbelt.remoteControl.autoStart', true);
  });

  it('does nothing without a password', async () => {
    const { manager } = windows.open();
    await someChecks();
    expect((await manager.status()).isOn).toBe(false);
    expect(ui.quickPick).not.toHaveBeenCalled();
    await isClosed(windows.port);
  });

  it('starts with the first window only', async () => {
    await windows.setUp();
    const a = windows.open().manager;
    await allOn([a]);
    const before = await stateNow();
    // A start would use this port.
    settings.set('aitoolbelt.remoteControl.port', await freePort());
    const b = windows.open().manager;
    await allOn([b]);
    expect(await stateNow()).toEqual(before);
    expect(await hostsOf([a, b])).toEqual([a]);
  });

  it('respects a stop as long as one window is open', async () => {
    await windows.setUp();
    const a = windows.open().manager;
    await allOn([a]);
    await a.stop();
    const b = windows.open().manager;
    await someChecks();
    expect((await b.status()).isOn).toBe(false);
    b.dispose();

    // Longer than the age limit, with the heartbeats of one window.
    for (let count = 0; count < 4; count++) {
      windows.offset += 40_000;
      await waitUntil(async () => {
        expect(windows.now() - ((await windows.store.stoppedAt()) ?? 0)).toBeLessThan(30_000);
      });
    }
    const c = windows.open().manager;
    await someChecks();
    expect((await c.status()).isOn).toBe(false);
    await isClosed(windows.port);
  });

  it('does not undo a stop that runs while the window opens', async () => {
    await windows.setUp();
    const b = await windows.store.withLock(async () => {
      const { manager } = windows.open();
      // It has seen no stop, and waits for the lock now.
      await someChecks();
      await windows.store.writeStopped();
      return manager;
    });
    await someChecks();
    expect((await b?.status())?.isOn).toBe(false);
    expect(await windows.store.stoppedAt()).toBeDefined();
    await isClosed(windows.port);
  });

  it('keeps a stop that comes right after the first look', async () => {
    await windows.setUp();
    settings.set('aitoolbelt.remoteControl.autoStart', false);
    const look = vi.spyOn(RemoteStore.prototype, 'stoppedAt').mockImplementationOnce(async () => {
      await windows.store.writeStopped();
      return undefined;
    });
    windows.open();
    await waitUntil(() => {
      expect(look).toHaveBeenCalled();
    });
    await someChecks();
    look.mockRestore();
    expect(await windows.store.stoppedAt()).toBeDefined();
  });

  it('works again after VS Code was closed completely', async () => {
    await windows.setUp();
    const a = windows.open().manager;
    await allOn([a]);
    await a.stop();
    a.dispose();
    windows.offset += 91_000;
    const b = windows.open().manager;
    await allOn([b]);
    expect(await windows.store.stoppedAt()).toBeUndefined();
  });

  it('forgets the stop after a start by hand', async () => {
    await windows.setUp();
    const managers = [windows.open().manager, windows.open().manager];
    await allOn(managers);
    await managers[0]?.stop();
    expect(await windows.store.stoppedAt()).toBeDefined();
    expect(await managers[1]?.start()).toBe(true);
    await allOn(managers);
    windows.offset += 40_000;
    await someChecks();
    expect(await windows.store.stoppedAt()).toBeUndefined();
  });

  it('leaves no file when nobody stopped it', async () => {
    settings.set('aitoolbelt.remoteControl.autoStart', false);
    windows.open();
    windows.offset += 40_000;
    await someChecks();
    expect(await windows.store.stoppedAt()).toBeUndefined();
  });
});
