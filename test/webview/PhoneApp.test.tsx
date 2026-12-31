// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageState, RemoteCard } from '../../src/remote/protocol';
import type { CloseKind } from '../../src/remote/types';
import { App } from '../../src/webview/phone/App';
import { RemoteRequestError, SignedOutError, takeCode } from '../../src/webview/phone/client';
import { FakeClient, FakeHistory, shop, tab } from './phoneFakes';

const card = (more: Partial<RemoteCard> = {}): RemoteCard => ({
  id: 'c1',
  title: 'Checkout redesign',
  status: 'running',
  closed: false,
  finished: 1,
  total: 2,
  tasks: [
    { id: 't1', title: 'Read the spec', status: 'done' },
    { id: 't2', title: 'Build the header', status: 'running' },
  ],
  current: { id: 't2', title: 'Build the header', status: 'running' },
  hasHandover: false,
  minutes: 24,
  window: 'shop',
  agent: 'Claude Code',
  ...more,
});

let client: FakeClient;
let entries: FakeHistory;

beforeEach(() => {
  client = new FakeClient();
  entries = new FakeHistory();
  vi.stubGlobal('history', entries);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const phoneBack = async (): Promise<void> => {
  entries.go(-1);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};

async function show(page?: Partial<PageState>): Promise<void> {
  client.page = { windows: [], cards: [], ...page };
  render(<App client={client} />);
  await screen.findByRole('heading', { name: 'Windows' });
}

async function showAgents(...cards: RemoteCard[]): Promise<void> {
  await show({ cards });
  await userEvent.click(button(/^Agents/));
}

describe('sign in', () => {
  it('takes the code out of the address at once', () => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/#code=abc-_1');
    expect(takeCode()).toBe('abc-_1');
    expect(window.location.hash).toBe('');
    expect(takeCode()).toBeUndefined();
  });

  it('signs in with the code', async () => {
    render(<App client={client} code="abc" />);
    expect(await screen.findByText('checkout.ts')).toBeDefined();
    expect(client.signIn.mock.calls).toEqual([[{ code: 'abc' }]]);
  });

  it('shows the form when the code was used', async () => {
    client.signIn.mockResolvedValue('wrong');
    render(<App client={client} code="abc" />);
    expect(
      await screen.findByText(
        'This code was used or is too old. Scan a new one, or sign in with your password.',
      ),
    ).toBeDefined();
    expect(screen.getByLabelText('Password')).toBeDefined();
    expect(client.stateCalls).toBe(0);
  });

  it('has a form that password managers understand, and signs in', async () => {
    const page = client.page;
    client.page = undefined;
    render(<App client={client} />);
    const password = await screen.findByLabelText('Password');
    const user = screen.getByLabelText('User Name');
    expect(password.getAttribute('autocomplete')).toBe('current-password');
    expect(password.getAttribute('type')).toBe('password');
    expect(user.getAttribute('autocomplete')).toBe('username');

    client.signIn.mockResolvedValueOnce('wrong');
    await userEvent.type(user, 'ada');
    await userEvent.type(password, 'correct horse');
    await userEvent.click(button('Sign In'));
    expect(await screen.findByText('The user name or the password is wrong.')).toBeDefined();

    client.page = page;
    await userEvent.click(button('Sign In'));
    expect(await screen.findByText('checkout.ts')).toBeDefined();
    expect(client.signIn).toHaveBeenLastCalledWith({ user: 'ada', password: 'correct horse' });
  });

  it('waits after too many wrong passwords', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    client.page = undefined;
    client.signIn.mockResolvedValue({ waitSeconds: 30 });
    render(<App client={client} />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(await screen.findByLabelText('User Name'), 'ada');
    await user.type(screen.getByLabelText('Password'), 'nope nope');
    await user.click(button('Sign In'));
    const wait = await screen.findByRole('button', { name: 'Wait 30 s' });
    expect(wait.hasAttribute('disabled')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(button(/^Wait (9|10) s$/)).toBeDefined();
    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(button('Sign In').hasAttribute('disabled')).toBe(false);
  });

  it('says what to do when the computer does not know the address', async () => {
    client.signIn.mockRejectedValue(new RemoteRequestError('forbidden'));
    render(<App client={client} code="abc" />);
    expect(
      await screen.findByText(
        'This address does not work here. Open the address that the page "Remote Control" in VS Code shows.',
      ),
    ).toBeDefined();
    expect(screen.getByLabelText('Password')).toBeDefined();
  });

  it('says so when the browser does not keep the session', async () => {
    client.page = undefined;
    render(<App client={client} />);
    await userEvent.type(await screen.findByLabelText('User Name'), 'ada');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse');
    await userEvent.click(button('Sign In'));
    expect(await screen.findByText(/^Your browser did not keep the sign-in/)).toBeDefined();
    expect(button('Sign In').hasAttribute('disabled')).toBe(false);
  });

  it('says so after a code too', async () => {
    client.page = undefined;
    render(<App client={client} code="abc" />);
    expect(await screen.findByText(/^Your browser did not keep the sign-in/)).toBeDefined();
  });

  it('uses a code that comes into the open page, also the same one again', async () => {
    const page = client.page;
    client.page = undefined;
    render(<App client={client} />);
    await screen.findByLabelText('Password');
    client.signIn.mockRejectedValueOnce(new RemoteRequestError('offline'));
    entries.openHash('#code=abc');
    expect(window.location.hash).toBe('');
    expect(await screen.findByText(/^No connection/)).toBeDefined();
    client.page = page;
    entries.openHash('#code=abc');
    expect(window.location.hash).toBe('');
    expect(await screen.findByText('checkout.ts')).toBeDefined();
    expect(client.signIn.mock.calls).toEqual([[{ code: 'abc' }], [{ code: 'abc' }]]);
  });

  it('only removes a code when the phone is signed in', async () => {
    await show({ windows: [shop([tab('checkout.ts')])] });
    await userEvent.click(button('checkout.ts'));
    entries.openHash('#code=abc');
    expect(window.location.hash).toBe('');
    expect(client.signIn).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'checkout.ts' })).toBeDefined();
    // The entry with the code goes away.
    await waitFor(() => {
      expect(entries.entries).toHaveLength(2);
    });
    expect(screen.getByRole('heading', { name: 'checkout.ts' })).toBeDefined();
  });

  it('shows the form after a 401 at any time', async () => {
    await show({ windows: [shop([tab('checkout.ts')])] });
    client.close.mockRejectedValue(new SignedOutError());
    client.page = undefined;
    await userEvent.click(button('Close checkout.ts'));
    await userEvent.click(button('Close Tab'));
    expect(await screen.findByLabelText('Password')).toBeDefined();
    expect(screen.queryByText('checkout.ts')).toBeNull();
  });

  it('signs out in the menu', async () => {
    await show();
    await userEvent.click(button('Menu'));
    await userEvent.click(button('Sign Out'));
    expect(await screen.findByLabelText('Password')).toBeDefined();
    expect(client.signOut).toHaveBeenCalledOnce();
  });
});

describe('windows', () => {
  it('shows groups, unsaved tabs and tabs without text', async () => {
    await show({
      windows: [
        shop(
          [
            tab('checkout.ts', { isUnsaved: true, isActive: true, description: 'src' }),
            tab('Claude Code', { hasText: false, icon: 'terminal', close: 'terminal' }),
          ],
          [tab('README.md', { isActive: true })],
        ),
      ],
    });
    const window = screen.getByRole('region', { name: 'shop' });
    expect(within(window).getByText('/projects/shop')).toBeDefined();
    const [first, second] = within(window).getAllByRole('list');
    expect(within(first as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
    expect(within(second as HTMLElement).getByText('README.md')).toBeDefined();
    expect(within(window).getAllByRole('img', { name: 'Unsaved' })).toHaveLength(1);
    expect(within(window).getByText('Terminal, no text to show')).toBeDefined();
    expect(screen.queryByRole('button', { name: /^Claude Code/ })).toBeNull();
    expect(button('Close Claude Code')).toBeDefined();
  });

  it('tells when no windows are open', async () => {
    await show();
    expect(screen.getByText('No windows are open. Open VS Code on your computer.')).toBeDefined();
  });

  it('opens a tab, and the back button of the phone goes back', async () => {
    await show({ windows: [shop([tab('checkout.ts')])] });
    await userEvent.click(button('checkout.ts'));
    expect(screen.getByRole('heading', { name: 'checkout.ts' })).toBeDefined();
    expect(screen.getByText('shop, read-only')).toBeDefined();
    await phoneBack();
    expect(screen.queryByRole('heading', { name: 'checkout.ts' })).toBeNull();
  });
});

describe('an open tab beside the list', () => {
  const areaTitle = () => screen.getByRole('heading', { level: 1 }).textContent;
  const reader = () => screen.queryByRole('heading', { name: 'a.ts' });

  beforeEach(async () => {
    await show({ windows: [shop([tab('a.ts')])] });
    await userEvent.click(button('a.ts'));
    await userEvent.click(button(/^Agents/));
    expect([areaTitle(), reader() !== null]).toEqual(['Agents', true]);
  });

  it.each([
    ['Back of the page', () => userEvent.click(button('Back'))],
    ['back of the browser', phoneBack],
  ])('%s closes only the tab, then leaves the agents', async (_name, goBack) => {
    await goBack();
    await waitFor(() => {
      expect(reader()).toBeNull();
    });
    expect(areaTitle()).toBe('Agents');
    await phoneBack();
    expect(areaTitle()).toBe('Windows');
    expect(entries.entries).toHaveLength(1);
  });

  it('a close takes away the tab and stays in the area', async () => {
    await userEvent.click(button('Close Tab'));
    await userEvent.click(within(screen.getByRole('dialog')).getByText('Close Tab'));
    await waitFor(() => {
      expect([screen.queryByRole('dialog'), reader()]).toEqual([null, null]);
    });
    expect(areaTitle()).toBe('Agents');
  });

  it('goes to the windows with the tab, and back closes the tab', async () => {
    await userEvent.click(button('Windows'));
    await waitFor(() => {
      expect(areaTitle()).toBe('Windows');
    });
    expect(reader()).not.toBeNull();
    await phoneBack();
    expect([areaTitle(), reader()]).toEqual(['Windows', null]);
    expect(entries.entries).toHaveLength(1);
  });
});

it('knows the same file in two windows apart', async () => {
  const other = { ...shop([tab('a.ts')]), id: 'w2', name: 'copy' };
  await show({ windows: [shop([tab('a.ts')]), other] });
  const inWindow = (name: string) => within(screen.getByRole('region', { name }));
  await userEvent.click(inWindow('shop').getByRole('button', { name: 'a.ts' }));
  expect(document.querySelectorAll('.row.is-open')).toHaveLength(1);
  await userEvent.click(inWindow('copy').getByRole('button', { name: 'Close a.ts' }));
  await userEvent.click(within(screen.getByRole('dialog')).getByText('Close Tab'));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  expect(client.close).toHaveBeenCalledWith('w2', 'id-a.ts', 'saved');
  expect(screen.getByText('shop, read-only')).toBeDefined();
});

describe('close a tab', () => {
  const warnings: [CloseKind, string, RegExp, string][] = [
    ['saved', 'Close a.ts?', /^The tab closes in the window shop/, 'Close Tab'],
    ['unsaved', 'a.ts has unsaved changes', /^Save the file, then close/, 'Save and Close'],
    ['terminal', 'Close the terminal a.ts?', /^This stops the program/, 'Stop and Close'],
    ['other', 'Close a.ts?', /can be lost/, 'Close Tab'],
  ];

  it.each(warnings)('%s: warns, then closes', async (kind, title, text, action) => {
    await show({ windows: [shop([tab('a.ts', { close: kind })])] });
    await userEvent.click(button('Close a.ts'));
    const dialog = within(screen.getByRole('dialog', { name: title }));
    expect(dialog.getByText(text)).toBeDefined();
    expect(dialog.getAllByRole('button').map((item) => item.textContent)).toEqual([
      action,
      'Keep Open',
    ]);
    const calls = client.stateCalls;
    await userEvent.click(button(action));
    expect(client.close.mock.calls).toEqual([['w1', 'id-a.ts', kind]]);
    expect(await screen.findByText('a.ts is closed.')).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(client.stateCalls).toBeGreaterThan(calls);
  });

  it('cannot close a text without a file', async () => {
    await show({ windows: [shop([tab('Untitled-1', { close: 'untitled' })])] });
    await userEvent.click(button('Close Untitled-1'));
    const dialog = within(screen.getByRole('dialog', { name: 'Untitled-1 has no file yet' }));
    expect(dialog.getAllByRole('button').map((item) => item.textContent)).toEqual(['Keep Open']);
  });

  it('sends the kind of the shown warning, also when the tab changed since then', async () => {
    await show({ windows: [shop([tab('a.ts')])] });
    await userEvent.click(button('Close a.ts'));
    client.page = {
      windows: [shop([tab('a.ts', { close: 'unsaved', isUnsaved: true })])],
      cards: [],
    };
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    await screen.findByRole('img', { name: 'Unsaved', hidden: true });
    client.close.mockRejectedValue(new RemoteRequestError('changed'));
    const calls = client.stateCalls;
    await userEvent.click(button('Close Tab'));
    expect(client.close).toHaveBeenCalledWith('w1', 'id-a.ts', 'saved');
    expect(await screen.findByText('This tab changed. Look at the list again.')).toBeDefined();
    expect(client.stateCalls).toBe(calls + 1);
  });

  it('does not go back two times when the sheet was closed during the request', async () => {
    await show({ windows: [shop([tab('a.ts')])] });
    await userEvent.click(button('a.ts'));
    let finish = (): void => undefined;
    client.close.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await userEvent.click(button('Close Tab'));
    await userEvent.click(within(screen.getByRole('dialog')).getByText('Close Tab'));
    await userEvent.click(button('Keep Open'));
    finish();
    expect(await screen.findByText('a.ts is closed.')).toBeDefined();
    // The list and the tab.
    expect(entries.entries).toHaveLength(2);
  });

  it.each([
    ['ask-on-computer', 'This tab cannot be closed from here. Close it on your computer.'],
    ['not-saved', /^The file was not saved/],
    ['no-answer', /^That did not work/],
    ['offline', /^No connection/],
  ] as const)('explains the error %s', async (error, text) => {
    await show({ windows: [shop([tab('a.ts')])] });
    client.close.mockRejectedValue(new RemoteRequestError(error));
    await userEvent.click(button('Close a.ts'));
    await userEvent.click(button('Close Tab'));
    expect(await screen.findByText(text)).toBeDefined();
  });
});

describe('sheet', () => {
  it('does not leave the page after a double tap', async () => {
    await show({ windows: [shop([tab('a.ts')])] });
    await userEvent.click(button('a.ts'));
    await userEvent.click(button('Close Tab'));
    const keep = button('Keep Open');
    fireEvent.click(keep);
    fireEvent.click(keep);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(entries.entries).toHaveLength(2);
  });

  it('puts messages where they cover no button', async () => {
    await show({ windows: [shop([tab('a.ts')])] });
    await userEvent.click(button('Close a.ts'));
    act(() => {
      client.lose();
    });
    const messages = screen.getByText('Connecting again').parentElement;
    expect(messages?.className).toContain('is-top');
  });

  it('takes the focus and gives it back, with Escape and with the back button', async () => {
    await show({ windows: [shop([tab('a.ts')])] });
    const opener = button('Close a.ts');
    for (const close of [() => userEvent.keyboard('{Escape}'), phoneBack]) {
      await userEvent.click(opener);
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
      expect(opener.closest('[inert]')).not.toBeNull();
      await close();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(entries.entries).toHaveLength(1);
    }
  });
});

describe('agents', () => {
  const waiting = card({
    status: 'waiting',
    current: { id: 't2', title: 'Payment', status: 'waiting', note: 'Which library?' },
  });

  it('shows the cards in their order, the question, and the number of waiting ones', async () => {
    await showAgents(waiting, card({ id: 'c2', title: 'New start page' }));
    const [first, second] = screen.getAllByRole('article') as [HTMLElement, HTMLElement];
    expect(within(first).getByText('Which library?')).toBeDefined();
    expect(within(first).getByText('Claude Code, 24 min, window shop')).toBeDefined();
    expect(within(second).getByText('New start page')).toBeDefined();
    expect(button('Agents 1 waiting')).toBeDefined();
  });

  it.each(['waiting', 'failed'] as const)('names the task without a note: %s', async (status) => {
    await showAgents(card({ status, current: { id: 't2', title: 'Payment', status } }));
    expect(screen.getByText('Payment')).toBeDefined();
  });

  it('opens and closes the tasks', async () => {
    await showAgents(card());
    expect(screen.queryByText('Read the spec')).toBeNull();
    await userEvent.click(button(/Checkout redesign/));
    expect(screen.getByText('Read the spec')).toBeDefined();
    await userEvent.click(button(/Checkout redesign/));
    expect(screen.queryByText('Read the spec')).toBeNull();
  });

  it('opens only web links, in a new tab', async () => {
    await showAgents(
      card({
        url: 'https://example.com/1',
        tasks: [
          { id: 't1', title: 'Good', status: 'done', url: 'http://example.com/2' },
          { id: 't2', title: 'Bad', status: 'running', url: 'javascript:alert(1)' },
        ],
      }),
    );
    await userEvent.click(button(/Checkout redesign/));
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'http://example.com/2',
      'https://example.com/1',
    ]);
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(screen.getByText('Bad')).toBeDefined();
  });

  it('goes back to the windows without more entries in the history', async () => {
    await showAgents();
    expect(screen.getByText('No AI agent reports progress yet.')).toBeDefined();
    await userEvent.click(button('Windows'));
    expect(screen.getByRole('heading', { name: 'Windows' })).toBeDefined();
    expect(entries.entries).toHaveLength(1);
  });
});

describe('connection', () => {
  const wait = (ms: number): Promise<void> =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  beforeEach(async () => {
    vi.useFakeTimers();
    client.page = { windows: [shop([tab('a.ts')])], cards: [] };
    render(<App client={client} />);
    await wait(0);
  });

  it('connects again after 1, 2, 4 and then every 5 seconds', async () => {
    expect([client.stateCalls, client.streams]).toEqual([1, 1]);
    client.isOffline = true;
    act(() => {
      client.lose();
    });
    expect(screen.getByText('Connecting again')).toBeDefined();
    let calls = 1;
    for (const seconds of [1, 2, 4, 5, 5]) {
      await wait(seconds * 1000 - 1);
      expect(client.stateCalls).toBe(calls);
      await wait(1);
      expect(client.stateCalls).toBe(++calls);
    }
    client.isOffline = false;
    client.page = { windows: [shop([tab('b.ts')])], cards: [] };
    await wait(5000);
    expect(screen.queryByText('Connecting again')).toBeNull();
    expect(screen.getByText('b.ts')).toBeDefined();
    expect(client.streams).toBe(2);
  });

  it('loads at once when the phone wakes up, also when the stream looks alive', async () => {
    client.page = { windows: [shop([tab('b.ts')])], cards: [] };
    // Nothing answers the old request any more.
    const state = vi.spyOn(client, 'state').mockReturnValueOnce(new Promise(() => undefined));
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(state).toHaveBeenCalledTimes(2);
    await wait(0);
    expect(screen.getByText('b.ts')).toBeDefined();
    expect(client.streams).toBe(2);
  });

  it('says that the list can be old when the answer takes long after the wake-up', async () => {
    vi.spyOn(client, 'state').mockReturnValueOnce(new Promise(() => undefined));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.queryByText('Connecting again')).toBeNull();
    await wait(1000);
    expect(screen.getByText('Connecting again')).toBeDefined();
  });

  it('loads once more when something changed during a request', async () => {
    act(() => {
      client.emit({ kind: 'tabs' });
      client.emit({ kind: 'progress' });
      client.emit({ kind: 'progress' });
    });
    await wait(0);
    expect(client.stateCalls).toBe(3);
  });

  describe('without events, because a tunnel holds them back', () => {
    let visibility: 'visible' | 'hidden';
    beforeEach(() => {
      visibility = 'visible';
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('loads every 30 s, and keeps the focus and the place', async () => {
      const row = button('a.ts');
      row.focus();
      const scroller = row.closest('main') as HTMLElement;
      scroller.scrollTop = 40;
      client.page = { windows: [shop([tab('a.ts'), tab('b.ts')])], cards: [] };
      await wait(29_999);
      expect(client.stateCalls).toBe(1);
      await wait(1);
      expect(client.stateCalls).toBe(2);
      expect(screen.getByText('b.ts')).toBeDefined();
      expect(document.activeElement).toBe(row);
      expect([scroller.isConnected, scroller.scrollTop]).toEqual([true, 40]);
      expect(screen.queryByText('Connecting again')).toBeNull();
      expect(client.streams).toBe(1);
      await wait(30_000);
      expect(client.stateCalls).toBe(3);
    });

    it('does not load while the page is hidden', async () => {
      visibility = 'hidden';
      await wait(90_000);
      expect(client.stateCalls).toBe(1);
    });

    it('does not load while a request runs, and not one more after it', async () => {
      const slow = Promise.withResolvers<PageState>();
      const state = vi.spyOn(client, 'state').mockReturnValueOnce(slow.promise);
      act(() => {
        client.emit({ kind: 'tabs' });
      });
      await wait(60_000);
      expect(state).toHaveBeenCalledTimes(1);
      slow.resolve({ windows: [], cards: [], isInputAllowed: false });
      await wait(0);
      expect(state).toHaveBeenCalledTimes(1);
    });

    it('does not load after a sign-out', async () => {
      client.page = undefined;
      await wait(30_000);
      expect(screen.getByLabelText('Password')).toBeDefined();
      const calls = client.stateCalls;
      await wait(90_000);
      expect(client.stateCalls).toBe(calls);
    });
  });

  it('keeps the list for a changed text', async () => {
    act(() => {
      client.emit({ kind: 'text', windowId: 'w1', tabId: 'x' });
    });
    await wait(0);
    expect(client.stateCalls).toBe(1);
  });
});

it('keeps the texts of the form when the phone comes back from a password app', async () => {
  client.page = undefined;
  render(<App client={client} />);
  const user = await screen.findByLabelText('User Name');
  await userEvent.type(user, 'ada');
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitFor(() => {
    expect(screen.getByLabelText<HTMLInputElement>('User Name').value).toBe('ada');
  });
  expect(client.stateCalls).toBe(1);
});
