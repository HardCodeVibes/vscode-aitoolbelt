// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({
    children,
    onClick,
    disabled,
  }: {
    children?: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));

import type { RemoteFromWebview, RemoteToWebview } from '../../src/remote/protocol';
import type { RemoteState, RemoteStatus } from '../../src/remote/types';
import { App } from '../../src/webview/remote/App';

const LOCAL = 'https://192.168.178.24:21071';
const TUNNEL = 'https://abc123xy-21071.euw.devtunnels.ms';

beforeEach(() => {
  document.documentElement.lang = 'en';
});
afterEach(cleanup);

const status = (state: Partial<RemoteState> = {}): RemoteStatus => ({
  isOn: true,
  isHost: true,
  state: {
    version: 1,
    port: 21071,
    access: 'network',
    address: '192.168.178.24',
    startedAt: 1,
    ...state,
  },
  windowCount: 2,
  hasPassword: true,
  devices: [{ hash: 'h1', device: 'iPhone, Safari', usedAt: Date.now() - 120_000 }],
  certificate: {
    validUntil: Date.parse('2027-12-29T12:00:00Z'),
    fingerprint: `4F:A2:91:0C${':AA'.repeat(28)}`,
  },
  userName: 'marcel',
  isInputAllowed: false,
});

const OFF: RemoteStatus = {
  isOn: false,
  isHost: false,
  windowCount: 0,
  hasPassword: true,
  devices: [],
  userName: 'marcel',
  isInputAllowed: false,
};
const COMPUTER = status({ access: 'computer', address: undefined });

let saved: unknown;
function show(message: Partial<RemoteToWebview> = {}): {
  sent: RemoteFromWebview[];
  update: (next: Partial<RemoteToWebview>) => void;
} {
  const sent: RemoteFromWebview[] = [];
  render(
    <App
      api={{
        postMessage: (value) => {
          sent.push(value);
        },
        getState: () => undefined,
        setState: (value) => {
          saved = value;
        },
      }}
    />,
  );
  expect(sent.splice(0)).toEqual([{ type: 'ready' }]);
  const update = (next: Partial<RemoteToWebview>): void => {
    const data: RemoteToWebview = {
      type: 'state',
      status: status(),
      isRemoteWindow: false,
      localUrl: LOCAL,
      localQr: 'M5 5H6V6H5z',
      codeEndsAt: Date.now() + 300_000,
      extras: ['forwardByHand', 'openPorts'],
      ...next,
    };
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data }));
    });
  };
  update(message);
  return { sent, update };
}

const buttons = (): (string | null)[] =>
  screen.getAllByRole('button').map((button) => button.textContent);
const click = (name: string): Promise<void> =>
  userEvent.click(screen.getByRole('button', { name }));
const internet = (): Promise<void> =>
  userEvent.click(screen.getByRole('tab', { name: 'Internet' }));

describe('Remote Control in VS Code', () => {
  it('has only the start button when it is off', async () => {
    const { sent } = show({ status: OFF });
    expect(buttons()).toEqual(['Start Server']);
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText(/can still be forwarded/)).toBeNull();
    await click('Start Server');
    expect(sent).toEqual([{ type: 'start' }]);
  });

  it('shows also when it is off that input in terminals is allowed', async () => {
    const { sent, update } = show({ status: { ...OFF, isInputAllowed: true } });
    expect(
      screen.getByText('Input in terminals is still allowed, also after the next start.'),
    ).toBeDefined();
    expect(buttons()).toEqual(['Start Server', 'Turn Off']);
    await click('Turn Off');
    expect(sent).toEqual([{ type: 'setInput', isAllowed: false }]);
    update({ status: OFF });
    expect(buttons()).toEqual(['Start Server']);
    expect(screen.queryByText(/^Input in terminals/)).toBeNull();
  });

  it('says after a stop that the port can still be forwarded', () => {
    show({ status: OFF, forwardedPort: 21071 });
    expect(
      screen.getByText('The port 21071 can still be forwarded. Check it in the view Ports.'),
    ).toBeDefined();
    expect(buttons()).toEqual(['Start Server', 'Open Ports View']);
  });

  it('shows the local network with its QR code', async () => {
    const { sent } = show();
    expect(
      screen.getByText('Port 21071. This window is the host. 2 windows are connected.'),
    ).toBeDefined();
    expect(screen.getByText(LOCAL)).toBeDefined();
    const picture = screen.getByRole('img', { name: `QR code for ${LOCAL}` });
    expect(picture.querySelector('path')?.getAttribute('d')).toBe('M5 5H6V6H5z');
    expect(screen.getByText(/certificate is self-signed/)).toBeDefined();
    for (const name of ['Copy Address', 'Change Network', 'Change Access', 'New Code']) {
      await click(name);
    }
    expect(sent).toEqual([
      { type: 'copy', what: 'local' },
      { type: 'changeNetwork' },
      { type: 'changeAccess' },
      { type: 'newCode' },
    ]);
  });

  it('explains "This Computer Only"', async () => {
    const { sent } = show({ status: COMPUTER, localUrl: 'http://127.0.0.1:21071' });
    expect(screen.getByText(/^Only this computer can open the page/)).toBeDefined();
    expect(screen.getByText('http://127.0.0.1:21071')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Change Network' })).toBeNull();
    await click('Change Access');
    expect(sent).toEqual([{ type: 'changeAccess' }]);
  });

  it('says when there is no network address', () => {
    const { update } = show();
    update({ status: status({ address: undefined }), localUrl: 'http://127.0.0.1:21071' });
    expect(screen.getByText(/^No network address was found/)).toBeDefined();
    expect(screen.queryByText(/certificate is self-signed/)).toBeNull();
  });

  it('forwards the port, waits, and then shows the steps by hand', async () => {
    const { sent, update } = show();
    await internet();
    expect(saved).toEqual({ tab: 'internet' });
    expect(screen.queryByRole('img')).toBeNull();
    await click('Forward Port');
    expect(sent.splice(0)).toEqual([{ type: 'forward' }]);

    update({ forwarding: 'waiting' });
    expect(screen.getByRole('status').textContent).toMatch(/VS Code forwards the port/);
    expect(screen.queryByRole('button', { name: 'Forward Port' })).toBeNull();

    update({ forwarding: 'failed' });
    expect(screen.getByText(/click "Forward a Port" and enter 21071/)).toBeDefined();
    await click('Forward a Port');
    await click('Check Again');
    expect(sent).toEqual([{ type: 'forwardByHand' }, { type: 'checkAgain' }]);
  });

  it('shows only the text when VS Code does not have the commands', async () => {
    const { update } = show({ forwarding: 'failed', extras: [] });
    await internet();
    expect(screen.getByText(/click "Forward a Port" and enter 21071/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Forward a Port' })).toBeNull();
    update({ tunnelUrl: TUNNEL, tunnelQr: 'M5 5H6V6H5z', extras: [] });
    expect(screen.queryByRole('button', { name: 'Open Ports View' })).toBeNull();
    expect(screen.getByText(/^New forwarded ports are private/)).toBeDefined();
  });

  it('names the host window when it is another one', async () => {
    const { update } = show({ status: { ...status(), isHost: false }, forwarding: 'waiting' });
    await internet();
    expect(screen.getByText('VS Code asks in the window that is the host.')).toBeDefined();
    update({ status: { ...status(), isHost: false }, forwarding: 'failed' });
    expect(screen.getByText('Do these steps in the window that is the host.')).toBeDefined();
    // Its dialog would open in this window.
    expect(screen.queryByRole('button', { name: 'Forward a Port' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check Again' })).toBeDefined();
  });

  it('shows the internet address with its QR code', async () => {
    const { sent } = show({ tunnelUrl: TUNNEL, tunnelQr: 'M7 7H8V8H7z' });
    await internet();
    expect(screen.getByRole('img', { name: `QR code for ${TUNNEL}` })).toBeDefined();
    // The GitHub login can lose the code.
    expect(screen.getByText(/must sign in to GitHub first, scan the code again/)).toBeDefined();
    await click('Copy Address');
    await click('Open Ports View');
    expect(sent).toEqual([{ type: 'copy', what: 'internet' }, { type: 'openPorts' }]);
  });

  it('names the limits of a remote window', async () => {
    show({ isRemoteWindow: true });
    expect(screen.getByText(/The addresses are those of that machine/)).toBeDefined();
    expect(screen.getByText(/often cannot reach WSL and containers/)).toBeDefined();
    await internet();
    expect(screen.getByText(/works only from local windows/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Forward Port' })).toBeNull();
  });

  it('manages password, certificate and devices', async () => {
    const { sent, update } = show();
    expect(screen.getByText('marcel, with password')).toBeDefined();
    expect(screen.getByText('Self-signed certificate, valid until Dec 29, 2027')).toBeDefined();
    // All of it, and a copy of the text is the same as in the browser.
    expect(screen.getByText(/^SHA-256 fingerprint/).nextElementSibling?.textContent).toBe(
      status().certificate?.fingerprint,
    );
    expect(screen.getByText('iPhone, Safari, 2 minutes ago')).toBeDefined();
    for (const name of [
      'Change Password',
      'Make New Certificate',
      'Sign Out iPhone, Safari',
      'Stop Server',
    ]) {
      await click(name);
    }
    expect(sent).toEqual([
      { type: 'changePassword' },
      { type: 'newCertificate' },
      { type: 'signOut', hash: 'h1' },
      { type: 'stop' },
    ]);
    const withoutHttps: RemoteStatus = { ...status(), devices: [], windowCount: 1 };
    delete withoutHttps.certificate;
    update({ status: withoutHttps });
    expect(screen.getByText('Off. Devices in the local network use HTTP.')).toBeDefined();
    expect(screen.getByText('No devices')).toBeDefined();
    expect(screen.getByText(/1 window is connected\.$/)).toBeDefined();
    expect(screen.queryByText(/^SHA-256 fingerprint/)).toBeNull();
  });

  it('has a row that allows input in terminals, and turns it off', async () => {
    const { sent, update } = show();
    const row = () => within(screen.getByRole('row', { name: /^Input in terminals/ }));
    expect(row().getByText('Off. Devices can only watch terminals.')).toBeDefined();
    await userEvent.click(row().getByRole('button', { name: 'Allow Input' }));
    expect(sent.splice(0)).toEqual([{ type: 'setInput', isAllowed: true }]);
    // The extension asks first, so nothing is different until it says so.
    expect(row().getByText(/^Off\./)).toBeDefined();

    update({ status: { ...status(), isInputAllowed: true } });
    expect(
      row().getByText('Allowed. Signed-in devices can type in the terminals of all windows.'),
    ).toBeDefined();
    await userEvent.click(row().getByRole('button', { name: 'Turn Off' }));
    expect(sent).toEqual([{ type: 'setInput', isAllowed: false }]);
  });

  it('changes the tab with the arrow keys', async () => {
    show();
    act(() => {
      screen.getByRole('tab', { name: 'Local Network' }).focus();
    });
    await userEvent.keyboard('{ArrowRight}');
    const tab = screen.getByRole('tab', { name: 'Internet' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab);
  });
});
