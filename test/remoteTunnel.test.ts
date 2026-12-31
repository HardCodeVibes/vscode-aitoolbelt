// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type * as vscode from 'vscode';

import { openRemoteControl, stopRemoteControl } from '../src/commands/remoteCommands';
import { hashSecret } from '../src/remote/access';
import { isRemoteMessage, type RemoteToWebview } from '../src/remote/protocol';
import { qrPath } from '../src/remote/qrCode';
import type { RemoteManager, RemoteParts } from '../src/remote/remoteManager';
import { forwardPort, qrAddress } from '../src/remote/tunnel';
import { RemoteStore } from '../src/remote/store';
import { ui } from './helpers/boardUiVscode';
import { FakeUri } from './helpers/fakeUri';
import { FakeEmitter, host } from './helpers/progressVscode';
import { ask, CHECK_MS, RemoteWindows } from './helpers/remoteWindows';
import { resetRemote } from './helpers/remoteVscode';

const mocks = vi.hoisted(() => ({
  asExternalUri: vi.fn<(uri: unknown) => Promise<unknown>>(),
  createWebviewPanel: vi.fn<(...args: unknown[]) => unknown>(),
  getCommands: vi.fn<() => Promise<string[]>>(),
  copied: vi.fn<(text: string) => Promise<void>>(),
  remoteName: undefined as string | undefined,
}));

vi.mock('vscode', async () => {
  const base = (
    await vi.importActual<typeof import('./helpers/remoteVscode')>('./helpers/remoteVscode')
  ).fakeVscode() as { window: object; env: object; commands: object } & Record<string, unknown>;
  Object.assign(base.window, {
    createWebviewPanel: mocks.createWebviewPanel,
    setStatusBarMessage: vi.fn(),
  });
  Object.defineProperty(base.env, 'remoteName', { get: () => mocks.remoteName });
  Object.assign(base.env, {
    asExternalUri: mocks.asExternalUri,
    clipboard: { writeText: mocks.copied },
  });
  Object.assign(base.commands, { getCommands: mocks.getCommands });
  return { ...base, ThemeIcon: vi.fn() };
});

const TUNNEL = 'https://abc-21071.euw.devtunnels.ms';
const BY_HAND = 'remote.tunnel.forwardCommandPalette';
const PORTS_VIEW = '~remote.forwardedPorts.focus';

beforeEach(() => {
  mocks.asExternalUri.mockReset().mockRejectedValue(new Error('Not now.'));
  mocks.getCommands.mockReset().mockResolvedValue([BY_HAND, PORTS_VIEW]);
  mocks.copied.mockReset().mockResolvedValue(undefined);
  mocks.remoteName = undefined;
});

describe('forwardPort', () => {
  it.each([
    [`${TUNNEL}/`, TUNNEL],
    ['http://127.0.0.1:21071/', undefined],
    ['http://localhost:53211/', undefined],
    // The code must not go through the internet without HTTPS, and the page needs the root.
    ['http://abc-21071.euw.devtunnels.ms/', undefined],
    ['https://code.example.com/proxy/21071/', undefined],
  ])('VS Code gives %s', async (given, expected) => {
    mocks.asExternalUri.mockResolvedValue(FakeUri.parse(given));
    expect(await forwardPort(21071)).toBe(expected);
    expect(String(mocks.asExternalUri.mock.calls[0]?.[0])).toContain('127.0.0.1');
  });

  it('gives no address when VS Code fails', async () => {
    expect(await forwardPort(21071)).toBeUndefined();
  });

  it('does not wait for ever for the GitHub login', async () => {
    vi.useFakeTimers();
    try {
      mocks.asExternalUri.mockReturnValue(new Promise(() => undefined));
      const result = forwardPort(21071);
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      expect(await result).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('QR code', () => {
  it('has the code after "#"', () => {
    expect(qrAddress(TUNNEL, 'abc')).toBe(`${TUNNEL}/#code=abc`);
  });

  it('is a path with a white border', () => {
    const path = qrPath(qrAddress(TUNNEL, 'x'.repeat(22)));
    expect(path).toMatch(/^(M[\d.]+ [\d.]+H[\d.]+V[\d.]+H[\d.]+z)+$/);
    const numbers = [...path.matchAll(/[\d.]+/g)].map(Number);
    expect(Math.min(...numbers)).toBeGreaterThan(5);
    expect(Math.max(...numbers)).toBeLessThan(95);
  });
});

describe('isRemoteMessage', () => {
  it.each([
    { type: 'ready' },
    { type: 'checkAgain' },
    { type: 'copy', what: 'internet' },
    { type: 'signOut', hash: 'a' },
    { type: 'setInput', isAllowed: true },
    { type: 'setInput', isAllowed: false },
  ])('takes %j', (message) => {
    expect(isRemoteMessage(message)).toBe(true);
  });

  it.each([
    undefined,
    null,
    'start',
    {},
    { type: 'delete' },
    { type: 'toString' },
    { type: 'signOut' },
    { type: 'signOut', hash: 1 },
    { type: 'copy', what: 'code' },
    { type: 'setInput' },
    { type: 'setInput', isAllowed: 'false' },
  ])('refuses %j', (message) => {
    expect(isRemoteMessage(message)).toBe(false);
  });
});

/** The WebView panel of VS Code. */
class FakePanel {
  visible = true;
  iconPath: unknown;
  readonly posted: RemoteToWebview[] = [];
  private readonly messages = new FakeEmitter();
  private readonly viewState = new FakeEmitter();
  private readonly closed = new FakeEmitter();
  readonly onDidChangeViewState = this.viewState.event;
  readonly onDidDispose = this.closed.event;
  readonly reveal = vi.fn();
  readonly webview = {
    html: '',
    cspSource: 'test:',
    asWebviewUri: (uri: unknown) => uri,
    onDidReceiveMessage: this.messages.event,
    postMessage: (message: RemoteToWebview) => {
      this.posted.push(message);
      return Promise.resolve(true);
    },
  };

  send(message: object): void {
    this.messages.fire(message);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.viewState.fire();
  }

  close(): void {
    this.visible = false;
    this.closed.fire();
  }

  get last(): RemoteToWebview | undefined {
    return this.posted.at(-1);
  }
}

describe('page in VS Code', () => {
  let windows: RemoteWindows;
  let panel: FakePanel;
  let newCode: MockInstance<RemoteManager['newCode']>;

  beforeEach(async () => {
    resetRemote();
    windows = await RemoteWindows.create();
    await windows.setUp();
    panel = new FakePanel();
    mocks.createWebviewPanel.mockReset().mockReturnValue(panel);
  });

  afterEach(async () => {
    panel.close();
    await windows.dispose();
  });

  const waitUntil = (check: () => Promise<void> | void): Promise<void> =>
    vi.waitFor(check, { timeout: 10_000, interval: 20 });
  const someChecks = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400));

  async function open(parts: Partial<RemoteParts> = {}): Promise<RemoteManager> {
    const { manager } = windows.open(parts);
    newCode = vi.spyOn(manager, 'newCode');
    const context = { extensionUri: FakeUri.file(windows.folder) };
    await openRemoteControl(context as unknown as vscode.ExtensionContext, manager);
    panel.send({ type: 'ready' });
    await waitUntil(() => {
      expect(panel.last).toBeDefined();
    });
    return manager;
  }

  const codeOf = async (index = -1): Promise<string> => {
    const code: unknown = await newCode.mock.results.at(index)?.value;
    if (typeof code !== 'string') {
      throw new Error('No code was made.');
    }
    return code;
  };

  async function openWithTunnel(): Promise<RemoteManager> {
    const manager = await open({ forwardPort: () => Promise.resolve(TUNNEL) });
    panel.send({ type: 'start' });
    await waitUntil(() => {
      expect(panel.last?.status.isOn).toBe(true);
    });
    panel.send({ type: 'forward' });
    await waitUntil(() => {
      expect(panel.last?.tunnelQr).toBeDefined();
    });
    return manager;
  }

  it('starts only with the button, and opens one page per window', async () => {
    const manager = await open();
    expect(panel.last).toMatchObject({ status: { isOn: false }, isRemoteWindow: false });
    expect(panel.last).not.toHaveProperty('localUrl');
    await openRemoteControl({} as vscode.ExtensionContext, manager);
    expect(mocks.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(panel.reveal).toHaveBeenCalledTimes(1);

    panel.send({ type: 'start' });
    await waitUntil(() => {
      expect(panel.last?.localUrl).toBe(`http://127.0.0.1:${windows.port}`);
    });
    // Nobody can scan an address of this computer.
    expect(panel.last).not.toHaveProperty('localQr');
    expect(newCode).not.toHaveBeenCalled();
    panel.send({ type: 'copy', what: 'local' });
    await waitUntil(() => {
      expect(mocks.copied).toHaveBeenCalledWith(`http://127.0.0.1:${windows.port}`);
    });
    panel.send({ type: 'stop' });
    await waitUntil(() => {
      expect(panel.last?.status.isOn).toBe(false);
    });
    expect(panel.last).not.toHaveProperty('forwardedPort');
  });

  it.runIf(process.platform !== 'darwin')('has a QR code for the local network', async () => {
    await windows.setUp('network');
    windows.addresses = [{ name: 'wifi', address: '127.0.0.2' }];
    await open();
    panel.send({ type: 'start' });
    await waitUntil(() => {
      expect(panel.last?.localQr).toBeDefined();
    });
    const url = `https://127.0.0.2:${windows.port}`;
    expect(panel.last?.localUrl).toBe(url);
    expect(panel.last?.localQr).toBe(qrPath(qrAddress(url, await codeOf())));
  });

  it('keeps the code on other changes, and makes a new one after its use', async () => {
    const manager = await openWithTunnel();
    expect(panel.last?.tunnelUrl).toBe(TUNNEL);
    const code = await codeOf();
    const count = panel.posted.length;
    await manager.newCode(); // Another window does this.
    await waitUntil(() => {
      expect(panel.posted.length).toBeGreaterThan(count);
    });
    await someChecks();
    expect(panel.last?.tunnelQr).toBe(qrPath(qrAddress(TUNNEL, code)));

    newCode.mockClear();
    expect((await ask(windows.port, '/api/sign-in', { body: { code } })).status).toBe(200);
    await waitUntil(() => {
      expect(newCode).toHaveBeenCalledTimes(1);
      expect(panel.last?.status.devices).toHaveLength(1);
    });
    await someChecks();
    expect(newCode).toHaveBeenCalledTimes(1);
    expect(panel.last?.tunnelQr).toBe(qrPath(qrAddress(TUNNEL, await codeOf())));
    expect(JSON.stringify(panel.posted)).not.toContain(code);
  });

  it('makes no code while the page is hidden', async () => {
    await openWithTunnel();
    const code = await codeOf();
    newCode.mockClear();
    panel.setVisible(false);
    await windows.store.useCode(hashSecret(code));
    await someChecks();
    expect(newCode).not.toHaveBeenCalled();
    panel.setVisible(true);
    await waitUntil(() => {
      expect(newCode).toHaveBeenCalledTimes(1);
    });
  });

  it('makes a new code after 5 minutes and with the button', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await openWithTunnel();
    const timer = timers.mock.calls.find(([, ms]) => ms === 5 * 60_000);
    timers.mockRestore();
    const endsAt = panel.last?.codeEndsAt ?? 0;
    expect(endsAt - Date.now()).toBeGreaterThan(4 * 60_000);
    newCode.mockClear();
    windows.offset += 5 * 60_000 + 1;
    timer?.[0]();
    await waitUntil(() => {
      expect(newCode).toHaveBeenCalledTimes(1);
    });
  });

  it('ends the old code with the button', async () => {
    await openWithTunnel();
    const old = await codeOf();
    newCode.mockClear();
    panel.send({ type: 'newCode' });
    await waitUntil(() => {
      expect(newCode).toHaveBeenCalledTimes(1);
    });
    const next = await codeOf();
    await waitUntil(() => {
      expect(panel.last?.tunnelQr).toBe(qrPath(qrAddress(TUNNEL, next)));
    });
    const use = async (code: string): Promise<number> =>
      (await ask(windows.port, '/api/sign-in', { body: { code } })).status;
    expect(await use(old)).toBe(401);
    expect(await use(next)).toBe(200);
  });

  it('waits for VS Code, and asks only once', async () => {
    let answer: (address: string | undefined) => void = () => undefined;
    const forward = vi.fn(
      () =>
        new Promise<string | undefined>((resolve) => {
          answer = resolve;
        }),
    );
    await open({ forwardPort: forward });
    panel.send({ type: 'start' });
    await waitUntil(() => {
      expect(panel.last?.status.isOn).toBe(true);
    });
    panel.send({ type: 'forward' });
    await waitUntil(() => {
      expect(panel.last?.forwarding).toBe('waiting');
    });
    panel.send({ type: 'checkAgain' });
    await someChecks();
    expect(forward).toHaveBeenCalledTimes(1);
    answer(undefined);
    await waitUntil(() => {
      expect(panel.last?.forwarding).toBe('failed');
    });
    expect(panel.last?.extras).toEqual(['forwardByHand', 'openPorts']);
    panel.send({ type: 'forwardByHand' });
    await waitUntil(() => {
      expect(host.executeCommand).toHaveBeenCalledWith(BY_HAND);
    });
    panel.send({ type: 'checkAgain' });
    await waitUntil(() => {
      expect(forward).toHaveBeenCalledTimes(2);
    });
    answer(TUNNEL);
    await waitUntil(() => {
      expect(panel.last?.tunnelUrl).toBe(TUNNEL);
    });
    expect(panel.last).not.toHaveProperty('forwarding');
  });

  it('knows which commands VS Code has, and that the window is remote', async () => {
    mocks.getCommands.mockResolvedValue([PORTS_VIEW]);
    mocks.remoteName = 'wsl';
    await open();
    expect(panel.last).toMatchObject({ extras: ['openPorts'], isRemoteWindow: true });
  });

  it('says after a stop that the port can still be forwarded', async () => {
    const manager = await openWithTunnel();
    await stopRemoteControl(manager);
    await waitUntil(() => {
      expect(panel.last?.forwardedPort).toBe(windows.port);
    });
    expect(host.message.mock.calls).toEqual([
      ['info', `The port ${windows.port} can still be forwarded. Check it in the view Ports.`],
    ]);
  });

  it('says after a stop that VS Code can still forward the port when it gave no address', async () => {
    let answer: (address: string | undefined) => void = () => undefined;
    const forwardPort = vi.fn(
      () =>
        new Promise<string | undefined>((resolve) => {
          answer = resolve;
        }),
    );
    const manager = await open({ forwardPort });
    const startAndForward = async (): Promise<void> => {
      forwardPort.mockClear();
      await manager.start();
      panel.send({ type: 'forward' });
      await waitUntil(() => {
        expect(panel.last?.forwarding).toBe('waiting');
        expect(forwardPort).toHaveBeenCalledTimes(1);
      });
    };
    const expectNote = async (): Promise<void> => {
      await waitUntil(() => {
        expect(panel.last?.status.isOn).toBe(false);
        expect(panel.last?.forwardedPort).toBe(windows.port);
      });
      expect(host.message.mock.calls.map(([kind]) => kind)).toEqual(['info']);
      host.message.mockClear();
    };
    await startAndForward();
    await stopRemoteControl(manager);
    await expectNote();
    answer(undefined);
    await someChecks();

    await startAndForward();
    // For example after the time limit. VS Code can still go on.
    answer(undefined);
    await waitUntil(() => {
      expect(panel.last?.forwarding).toBe('failed');
    });
    await stopRemoteControl(manager);
    await expectNote();
  });

  it('forgets an open question of VS Code after a stop and a new start', async () => {
    const forwardPort = vi.fn(() => new Promise<string | undefined>(() => undefined));
    const manager = await open({ forwardPort });
    await manager.start();
    panel.send({ type: 'forward' });
    await waitUntil(() => {
      expect(panel.last?.forwarding).toBe('waiting');
      expect(forwardPort).toHaveBeenCalledTimes(1);
    });
    await manager.stop();
    await manager.start();
    await waitUntil(() => {
      expect(panel.last?.status.isOn).toBe(true);
      expect(panel.last).not.toHaveProperty('forwarding');
    });
    panel.send({ type: 'forward' });
    await waitUntil(() => {
      expect(forwardPort).toHaveBeenCalledTimes(2);
    });
  });

  it('stops also when the status cannot be read', async () => {
    const manager = await open();
    await manager.start();
    vi.spyOn(manager, 'status').mockRejectedValueOnce(new Error('The file is busy.'));
    await stopRemoteControl(manager);
    expect((await manager.status()).isOn).toBe(false);
  });

  it('shows after a takeover that it waits for the new address', async () => {
    const other = windows.open({ forwardPort: () => Promise.resolve(TUNNEL) }).manager;
    await other.start();
    let answer: (address: string) => void = () => undefined;
    const forwardPort = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    await open({ forwardPort });
    await waitUntil(() => {
      expect(panel.last?.status.isOn).toBe(true);
    });
    await other.forward();
    await waitUntil(() => {
      expect(panel.last?.tunnelUrl).toBe(TUNNEL);
    });
    other.dispose();
    await waitUntil(() => {
      expect(panel.last?.forwarding).toBe('waiting');
      expect(forwardPort).toHaveBeenCalledTimes(1);
    });
    expect(panel.last).not.toHaveProperty('tunnelUrl');
    expect(panel.last).not.toHaveProperty('tunnelQr');
    answer('https://new-21071.euw.devtunnels.ms');
    await waitUntil(() => {
      expect(panel.last?.tunnelUrl).toBe('https://new-21071.euw.devtunnels.ms');
    });
    expect(panel.last).not.toHaveProperty('forwarding');
  });

  it('follows other windows also when the system tells no changes of files', async () => {
    const watch = vi.spyOn(RemoteStore.prototype, 'watch').mockReturnValue({ dispose: vi.fn() });
    try {
      const other = windows.open({ forwardPort: () => Promise.resolve(TUNNEL) }).manager;
      await other.start();
      await open();
      await waitUntil(() => {
        expect(panel.last?.status.isOn).toBe(true);
      });
      await other.forward();
      await waitUntil(() => {
        expect(panel.last?.tunnelUrl).toBe(TUNNEL);
      });
    } finally {
      watch.mockRestore();
    }
  });

  it('says that there is no network instead of an empty list', async () => {
    await open();
    panel.send({ type: 'changeNetwork' });
    await waitUntil(() => {
      expect(host.message).toHaveBeenCalledWith(
        'warning',
        'No network address was found. Connect this computer to a network.',
      );
    });
    expect(ui.quickPick).not.toHaveBeenCalled();
  });

  it('changes the access and the network', async () => {
    windows.addresses = [
      { name: 'wifi', address: '127.0.0.2' },
      { name: 'other', address: '127.0.0.3' },
    ];
    const manager = await open();
    await manager.start();
    const setAccess = vi.spyOn(manager, 'setAccess').mockResolvedValue(undefined);
    ui.quickPick.mockImplementation((items) =>
      Promise.resolve((items as { label: string }[]).at(-1)),
    );
    panel.send({ type: 'changeAccess' });
    await waitUntil(() => {
      expect(setAccess).toHaveBeenLastCalledWith('network');
    });
    panel.send({ type: 'changeNetwork' });
    await waitUntil(() => {
      expect(setAccess).toHaveBeenLastCalledWith('network', '127.0.0.3');
    });
  });

  it('asks before it allows input, and another window sees the change', async () => {
    const manager = await open();
    await manager.start();
    const other = windows.open().manager;
    const changed = vi.fn();
    other.onDidChange(changed);
    const isAllowed = async (): Promise<boolean[]> => [
      (await manager.status()).isInputAllowed,
      (await other.status()).isInputAllowed,
      await windows.store.isInputAllowed(),
    ];
    const setInput = async (allow: boolean): Promise<void> => {
      const count = panel.posted.length;
      panel.send({ type: 'setInput', isAllowed: allow });
      await waitUntil(() => {
        expect(panel.posted.length).toBeGreaterThan(count);
      });
      await someChecks();
    };
    const question = [
      'warning',
      'Allow input in terminals?',
      {
        modal: true,
        detail:
          'Every signed-in device can then run commands on this computer and send messages to AI agents. This is also true over the internet, if you forward the port.',
      },
      'Allow Input',
    ];
    expect(panel.last?.status.isInputAllowed).toBe(false);

    // Cancel.
    await setInput(true);
    expect(host.message.mock.calls).toEqual([question]);
    expect(await isAllowed()).toEqual([false, false, false]);

    host.message.mockImplementation((_kind, _text, _options, button) => Promise.resolve(button));
    changed.mockClear();
    await setInput(true);
    expect(host.message).toHaveBeenCalledTimes(2);
    expect(await isAllowed()).toEqual([true, true, true]);
    expect(panel.last?.status.isInputAllowed).toBe(true);
    expect(changed).toHaveBeenCalled();
    // Always: the page can be behind the state.
    await setInput(true);
    expect(host.message.mock.calls).toEqual([question, question, question]);

    await setInput(false);
    expect(host.message).toHaveBeenCalledTimes(3);
    expect(await isAllowed()).toEqual([false, false, false]);
    expect(panel.last?.status.isInputAllowed).toBe(false);
  });

  it('shows the error of a password change', async () => {
    const manager = await open();
    vi.spyOn(manager, 'changePassword').mockRejectedValue(new Error('It is locked.'));
    panel.send({ type: 'changePassword' });
    await waitUntil(() => {
      expect(host.message).toHaveBeenCalledWith('error', 'AI ToolBelt: It is locked.');
    });
  });

  it('sends nothing after it was closed', async () => {
    const manager = await openWithTunnel();
    panel.close();
    const count = panel.posted.length;
    await manager.stop();
    await new Promise((resolve) => setTimeout(resolve, CHECK_MS * 4));
    expect(panel.posted).toHaveLength(count);
  });
});
