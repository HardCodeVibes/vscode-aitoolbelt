// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  createEvent,
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TerminalScreenView, TerminalView, WindowView } from '../../src/remote/types';
import { App } from '../../src/webview/phone/App';
import { RemoteRequestError, SignedOutError } from '../../src/webview/phone/client';
import { partStyle } from '../../src/webview/phone/terminalLook';
import { FakeClient, FakeHistory, screenOf, shop, tab, terminal } from './phoneFakes';

// Counts how often a part is drawn.
vi.mock('../../src/webview/phone/terminalLook', async (load) => {
  const real = await load<typeof import('../../src/webview/phone/terminalLook')>();
  return { ...real, partStyle: vi.fn(real.partStyle) };
});

let client: FakeClient;
let entries: FakeHistory;
let visibility: 'visible' | 'hidden';

beforeEach(() => {
  localStorage.clear();
  client = new FakeClient();
  entries = new FakeHistory();
  visibility = 'visible';
  vi.stubGlobal('history', entries);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const inWindow = (...terminals: TerminalView[]): WindowView => ({ ...shop(), terminals });
const wait = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const phoneBack = async (): Promise<void> => {
  entries.go(-1);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};
/** The first event of a stream tells the page that it is connected, and that loads more. */
const connect = (): void => {
  act(() => {
    client.emit({ kind: 'tabs' });
  });
};
const areaTitle = () => screen.getByRole('heading', { level: 1 }).textContent;
const emitScreen = (terminalId = 'id-zsh', windowId = 'w1'): void => {
  act(() => {
    client.emit({ kind: 'screen', windowId, terminalId });
  });
};
const wake = (): void => {
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};
const output = () => screen.getByRole('region', { name: /^Output of / });
const lines = () => [...output().querySelectorAll('.term-line')].map((line) => line.textContent);
const sinceOf = () => client.screen.mock.calls.map(([, , since]) => since);

async function show(...windows: WindowView[]): Promise<void> {
  client.page = { windows, cards: [] };
  render(<App client={client} />);
  await screen.findByRole('heading', { name: 'Windows' });
  connect();
  await userEvent.click(button('Terminals'));
}

async function open(view = terminal('zsh'), update?: TerminalScreenView): Promise<void> {
  // It is not in the first load.
  await import('../../src/webview/phone/TerminalOutput');
  if (update) {
    client.screen.mockResolvedValueOnce(update);
  }
  await show(inWindow(view));
  await userEvent.click(button(new RegExp(`^${view.name}`)));
  await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

/** With fake timers from the first request on. */
async function openWithTimers(): Promise<void> {
  await import('../../src/webview/phone/TerminalOutput');
  vi.useFakeTimers();
  client.page = { windows: [inWindow(terminal('zsh'))], cards: [] };
  render(<App client={client} />);
  await wait(0);
  connect();
  fireEvent.click(button('Terminals'));
  fireEvent.click(button(/^zsh/));
  await wait(0);
  client.screen.mockClear();
}

describe('the list', () => {
  it('lists terminals by window', async () => {
    const api = {
      ...inWindow(
        terminal('bash', { show: 'commands', isRunning: false }),
        terminal('build', { show: 'none', isRunning: false }),
        terminal('old', { show: 'old', agent: 'pi', isRunning: false }),
      ),
      id: 'w2',
      name: 'api',
    };
    await show(
      inWindow(
        terminal('Fix the bug', { agent: 'Claude Code' }),
        terminal('zsh', { show: 'commands', command: 'npm run dev' }),
      ),
      { ...shop([tab('a.ts')]), id: 'w3', name: 'empty' },
      api,
    );
    expect(
      within(screen.getByRole('navigation'))
        .getAllByRole('button')
        .map((item) => item.textContent),
    ).toEqual(['Windows', 'Terminals', 'Agents']);
    expect(screen.getAllByRole('region').map((item) => item.getAttribute('aria-label'))).toEqual([
      'shop',
      'api',
    ]);
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Fix the bugClaude CodeLive',
      'zshnpm run devLive',
      'bashWaiting for the next command',
      'buildCannot be shown',
      'oldCannot be shown',
    ]);
    expect(screen.getByText('3 terminals')).toBeDefined();

    await userEvent.click(button('Windows'));
    await waitFor(() => {
      expect(areaTitle()).toBe('Windows');
    });
    expect(screen.getAllByRole('region')).toHaveLength(3);
    expect(screen.queryByText('zsh')).toBeNull();
  });

  it('says when there are none', async () => {
    await show(shop([tab('a.ts')]));
    expect(screen.getByText('No terminals are open.')).toBeDefined();
  });

  it('closes by id', async () => {
    // The same name two times.
    await show(inWindow(terminal('zsh'), terminal('zsh', { id: 'other' })));
    const [, second] = screen.getAllByRole('button', { name: 'Close zsh' });
    await userEvent.click(second as HTMLElement);
    const dialog = within(screen.getByRole('dialog', { name: 'Close the terminal zsh?' }));
    expect(dialog.getByText(/^This stops the program/)).toBeDefined();
    expect(client.closeTerminal).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByText('Stop and Close'));
    expect(client.closeTerminal.mock.calls).toEqual([['w1', 'other']]);
    expect(client.close).not.toHaveBeenCalled();
    expect(await screen.findByText('zsh is closed.')).toBeDefined();
    expect(areaTitle()).toBe('Terminals');
  });

  it.each([
    ['gone', 'This terminal is closed.'],
    ['changed', 'The terminal is still open. Close it on your computer.'],
    ['offline', 'No connection to your computer. Try it again.'],
  ] as const)('explains the error %s of a close', async (error, text) => {
    await show(inWindow(terminal('zsh')));
    client.closeTerminal.mockRejectedValue(new RemoteRequestError(error));
    await userEvent.click(button('Close zsh'));
    await userEvent.click(button('Stop and Close'));
    expect(await screen.findByText(text)).toBeDefined();
  });
});

describe('the way back', () => {
  it('goes from the terminal to its row, then to the windows', async () => {
    await open();
    expect(screen.getByRole('heading', { name: 'zsh' })).toBe(document.activeElement);
    await phoneBack();
    expect(screen.queryByRole('heading', { name: 'zsh' })).toBeNull();
    expect(areaTitle()).toBe('Terminals');
    expect(document.activeElement).toBe(button(/^zsh/));
    await phoneBack();
    expect(areaTitle()).toBe('Windows');
    expect(entries.entries).toHaveLength(1);
  });

  it('has terminals and agents at the same level, with an open terminal on top', async () => {
    await open();
    await userEvent.click(button('Agents'));
    await waitFor(() => {
      expect(areaTitle()).toBe('Agents');
    });
    expect(screen.getByRole('heading', { name: 'zsh' })).toBeDefined();
    expect(entries.entries).toHaveLength(3);
    await phoneBack();
    expect(areaTitle()).toBe('Agents');
    expect(screen.queryByRole('heading', { name: 'zsh' })).toBeNull();
    await userEvent.click(button('Terminals'));
    expect(areaTitle()).toBe('Terminals');
    expect(entries.entries).toHaveLength(2);
  });

  it('shows a tab or a terminal, never both', async () => {
    await show({ ...shop([tab('a.ts')]), terminals: [terminal('zsh')] });
    await userEvent.click(button(/^zsh/));
    await userEvent.click(button('Windows'));
    await waitFor(() => {
      expect(areaTitle()).toBe('Windows');
    });
    await userEvent.click(button('a.ts'));
    expect(screen.getByRole('heading', { name: 'a.ts' })).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'zsh' })).toBeNull();
    expect(entries.entries).toHaveLength(2);
  });

  it('closes the shown terminal together with the question', async () => {
    await open();
    await userEvent.click(button('Close zsh'));
    await userEvent.click(button('Stop and Close'));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'zsh' })).toBeNull();
    });
    expect(areaTitle()).toBe('Terminals');
    expect(entries.entries).toHaveLength(2);
  });
});

describe('the screen', () => {
  it('shows the screen with its colors', async () => {
    await open(
      terminal('zsh'),
      screenOf('v-1', [
        '<b>no HTML</b>',
        [
          { text: 'red', fg: 1 },
          { text: 'own', fg: '#010203', bg: '#fafbfc' },
        ],
        'https://example.com',
      ]),
    );
    expect(lines()).toEqual(['<b>no HTML</b>', 'redown', 'https://example.com']);
    expect(output().querySelector('b, a')).toBeNull();
    expect(screen.getByText('red').style.color).toBe(partStyle({ text: '', fg: 1 }).color);
    expect(screen.getByText('own').style.color).toBe('#010203');
    expect(screen.getByText('own').style.backgroundColor).toBe('#fafbfc');
    expect(output().closest('[aria-live], [role="log"], [role="status"]')).toBeNull();
    expect(screen.getAllByText('Live')).toHaveLength(2);

    const folder = path.join(__dirname, '../../src/webview/phone');
    for (const file of readdirSync(folder)) {
      expect(readFileSync(path.join(folder, file), 'utf8'), file).not.toContain(
        'dangerouslySetInnerHTML',
      );
    }
  });

  it('keeps empty lines for a copy, and the colors of drawn frames', async () => {
    await open(terminal('zsh'), screenOf('v-1', ['a', [], [{ text: 'x█', fg: '#010203' }]]));
    const [, empty] = output().querySelectorAll('.term-line');
    expect(empty?.innerHTML).toBe('<br>');
    const drawn = output().querySelector<HTMLElement>('.is-drawn');
    expect(drawn?.style.color).toBe('#010203');
    expect(drawn?.parentElement?.style.color).not.toBe('#010203');
  });

  it('draws only changed lines again', async () => {
    const many = Array.from({ length: 1050 }, (_, index) => `line ${String(index)}`);
    await open(terminal('zsh'), screenOf('v-1', many));
    expect(lines()).toHaveLength(1050);
    vi.mocked(partStyle).mockClear();
    // The oldest line goes away, one is different, one is new.
    client.screen.mockResolvedValueOnce({
      ...screenOf('v-2', []),
      first: 1,
      end: 1051,
      lines: [
        { index: 1049, parts: [{ text: 'changed' }] },
        { index: 1050, parts: [{ text: 'new' }] },
      ],
      isWhole: false,
    });
    emitScreen();
    expect(await screen.findByText('new')).toBeDefined();
    expect(lines()).toHaveLength(1050);
    expect(vi.mocked(partStyle).mock.calls.map(([{ text }]) => text)).toEqual(['changed', 'new']);
  });

  it('keeps the size', async () => {
    await open();
    expect(output().style.getPropertyValue('--cols')).toBe('80');
    expect(output().classList.contains('is-whole')).toBe(false);
    await userEvent.click(button('Whole Width'));
    expect(output().classList.contains('is-whole')).toBe(true);
    cleanup();
    entries.entries = [null];
    await open();
    expect(output().classList.contains('is-whole')).toBe(true);
    await userEvent.click(button('Large Text'));
    expect(output().classList.contains('is-whole')).toBe(false);
  });

  it.each([
    [
      'shell',
      { show: 'commands' },
      {},
      ['Output from before the remote control started is not shown.'],
    ],
    [
      'program in a shell',
      { show: 'commands' },
      { canBeWrong: true },
      [
        'Output from before the remote control started is not shown.',
        'This can look wrong here. Open the agent with AI ToolBelt to see it as on the computer.',
      ],
    ],
    ['cut recording', {}, { isCut: true }, ['The start of this session is not shown.']],
    ['recording', {}, {}, []],
  ] as const)('explains what is missing: %s', async (_name, view, update, texts) => {
    await open(terminal('zsh', view), screenOf('v-1', ['one'], update));
    expect([...document.querySelectorAll('.cut-note')].map((note) => note.textContent)).toEqual(
      texts,
    );
  });

  it.each([
    ['old', /^Open this session again to see it here\.$/],
    ['none', /^This terminal cannot be shown\./],
  ] as const)('explains what is missing: %s', async (kind, text) => {
    await open(terminal('zsh', { show: kind, isRunning: false }));
    expect(screen.getByText(text)).toBeDefined();
    expect(screen.queryByText('Idle')).toBeNull();
    expect(client.screen).not.toHaveBeenCalled();
  });

  it('explains it also when the window finds it out later', async () => {
    client.screen.mockRejectedValue(new RemoteRequestError('not-shown'));
    await open();
    expect(await screen.findByText(/^This terminal cannot be shown\./)).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
  });

  it('says what an empty shell waits for', async () => {
    await open(terminal('zsh', { show: 'commands', isRunning: false }), screenOf('v-1', [[]]));
    expect(screen.getByText('The output of the next command shows up here.')).toBeDefined();
    expect(screen.getByText('Idle')).toBeDefined();
  });

  it('starts when the terminal can be shown', async () => {
    await open(terminal('zsh', { show: 'none' }));
    client.page = { windows: [inWindow(terminal('zsh', { show: 'commands' }))], cards: [] };
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    expect(await screen.findByText('hello')).toBeDefined();
  });
});

describe('requests', () => {
  it('loads after an event, one request at a time', async () => {
    await openWithTimers();
    const slow = Promise.withResolvers<TerminalScreenView>();
    client.screen.mockReturnValueOnce(slow.promise);
    const { stateCalls } = client;
    emitScreen();
    emitScreen();
    emitScreen();
    await wait(1000);
    expect(sinceOf()).toEqual(['v-1']);
    slow.resolve(screenOf('v-2', ['two']));
    await wait(0);
    expect(sinceOf()).toEqual(['v-1', 'v-2']);
    await wait(1000);
    expect(client.screen).toHaveBeenCalledTimes(2);
    expect(client.stateCalls).toBe(stateCalls);
  });

  it('does nothing for events of other terminals', async () => {
    await openWithTimers();
    const { stateCalls } = client;
    emitScreen('id-other');
    emitScreen('id-zsh', 'w2');
    await wait(1000);
    expect(client.screen).not.toHaveBeenCalled();
    expect(client.stateCalls).toBe(stateCalls);
  });

  it('goes on after a long silence', async () => {
    await openWithTimers();
    await wait(19_000);
    expect(client.screen).not.toHaveBeenCalled();
    await wait(1000);
    expect(client.screen).toHaveBeenCalledTimes(1);
    await wait(20_000);
    expect(client.screen).toHaveBeenCalledTimes(2);
    visibility = 'hidden';
    await wait(60_000);
    emitScreen();
    await wait(0);
    expect(client.screen).toHaveBeenCalledTimes(2);
  });

  it('does not ask again for a page that was hidden during the request', async () => {
    await openWithTimers();
    const slow = Promise.withResolvers<TerminalScreenView>();
    client.screen.mockReturnValueOnce(slow.promise);
    emitScreen();
    emitScreen();
    visibility = 'hidden';
    slow.resolve(screenOf('v-2', ['two']));
    await wait(0);
    expect(client.screen).toHaveBeenCalledTimes(1);
  });

  it('loads when the phone wakes up', async () => {
    await openWithTimers();
    // Nothing answers the old request any more.
    client.screen.mockReturnValueOnce(new Promise(() => undefined));
    emitScreen();
    visibility = 'hidden';
    wake();
    expect(client.screen).toHaveBeenCalledTimes(1);
    visibility = 'visible';
    wake();
    expect(client.screen).toHaveBeenCalledTimes(2);
    expect(client.screen.mock.calls[0]?.[3]?.aborted).toBe(true);
    await wait(0);
    expect(client.screen).toHaveBeenCalledTimes(2);
    // The first event of the new stream.
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    await wait(0);
    expect(client.screen).toHaveBeenCalledTimes(3);
  });

  it('ends everything when the user leaves the terminal', async () => {
    await openWithTimers();
    client.screen.mockReturnValueOnce(new Promise(() => undefined));
    emitScreen();
    const signal = client.screen.mock.calls[0]?.[3];
    expect(signal?.aborted).toBe(false);
    fireEvent.click(button('Back'));
    await wait(0);
    expect(signal?.aborted).toBe(true);
    emitScreen();
    await wait(60_000);
    expect(client.screen).toHaveBeenCalledTimes(1);
  });

  it('does not ask while hidden when the terminal can be shown now', async () => {
    vi.useFakeTimers();
    const view = terminal('zsh', { show: 'none' });
    client.page = { windows: [inWindow(view)], cards: [] };
    render(<App client={client} />);
    await wait(0);
    connect();
    fireEvent.click(button('Terminals'));
    fireEvent.click(button(/^zsh/));
    await wait(0);
    visibility = 'hidden';
    client.page = { windows: [inWindow({ ...view, show: 'screen' })], cards: [] };
    connect();
    await wait(0);
    expect(client.screen).not.toHaveBeenCalled();
    visibility = 'visible';
    wake();
    await wait(0);
    expect(client.screen).toHaveBeenCalledTimes(1);
  });

  it('shows the sign-in after a 401', async () => {
    await open();
    client.screen.mockRejectedValue(new SignedOutError());
    client.page = undefined;
    emitScreen();
    expect(await screen.findByLabelText('Password')).toBeDefined();
  });
});

describe('keeps the last screen', () => {
  it('of a closed terminal, and stops asking', async () => {
    await openWithTimers();
    client.screen.mockRejectedValue(new RemoteRequestError('gone'));
    client.page = { windows: [inWindow()], cards: [] };
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    await wait(0);
    expect(screen.getByRole('alert').textContent).toBe('This terminal is closed.');
    expect(lines()).toEqual(['hello']);
    expect(screen.getByRole('heading', { name: 'zsh' })).toBeDefined();
    expect(screen.queryByText('Live')).toBeNull();
    client.screen.mockClear();
    await wait(60_000);
    expect(client.screen).not.toHaveBeenCalled();
  });

  it('when the output cannot be read, with a new try', async () => {
    await open();
    client.screen.mockRejectedValueOnce(new RemoteRequestError('no-answer'));
    emitScreen();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('The output cannot be read now.')).toBeDefined();
    expect(lines()).toEqual(['hello']);
    await userEvent.click(within(alert).getByRole('button', { name: 'Try Again' }));
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
    expect(lines()).toEqual(['hello']);
  });

  it('while the page connects again', async () => {
    await open();
    client.isOffline = true;
    client.screen.mockRejectedValue(new RemoteRequestError('offline'));
    emitScreen();
    expect(await screen.findByText('No connection to your computer. Try it again.')).toBeDefined();
    act(() => {
      client.lose();
    });
    expect(screen.getByText('Connecting again')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(lines()).toEqual(['hello']);
  });

  it('without the old error when the connection is back, until the next answer', async () => {
    await openWithTimers();
    client.isOffline = true;
    client.screen.mockImplementation(() => Promise.reject(new RemoteRequestError('offline')));
    emitScreen();
    act(() => {
      client.lose();
    });
    await wait(0);
    client.isOffline = false;
    await wait(1000);
    expect(screen.queryByText('Connecting again')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // The new connection has the same problem.
    connect();
    await wait(0);
    expect(screen.getByRole('alert')).toBeDefined();
  });
});

describe('follows the end', () => {
  const ROW = 17;
  /** happy-dom has no layout. */
  let height: number;
  let resized: () => void;
  const count = () => output().querySelectorAll('.term-line').length;

  beforeEach(async () => {
    height = 170;
    resized = () => undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: () => void) {}
        observe = (): void => {
          resized = () => {
            act(this.callback);
          };
        };
        disconnect = (): void => undefined;
      },
    );
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => count() * ROW);
    vi.spyOn(HTMLPreElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 100, count() * ROW),
    );
    await open(terminal('zsh'), numbered(1, 100));
  });

  const numbered = (version: number, end: number, first = 0): TerminalScreenView => ({
    ...screenOf(`v-${String(version)}`, []),
    first,
    end,
    lines: Array.from({ length: end - first }, (_, index) => ({
      index: first + index,
      parts: [{ text: String(first + index) }],
    })),
    isWhole: version === 1,
  });
  const update = async (next: TerminalScreenView): Promise<void> => {
    client.screen.mockResolvedValueOnce(next);
    emitScreen();
    await screen.findByText(String(next.end - 1));
  };
  const scrollTo = (top: number): void => {
    output().scrollTop = top;
    fireEvent.scroll(output());
  };
  const fromEnd = () => count() * ROW - height - output().scrollTop;
  const toEnd = () => screen.queryByRole('button', { name: 'To the End' });

  it('scrolls with new lines, and stays after scrolling up', async () => {
    expect(fromEnd()).toBeLessThanOrEqual(0);
    await update(numbered(2, 110));
    expect(fromEnd()).toBeLessThanOrEqual(0);
    expect(toEnd()).toBeNull();

    scrollTo(500);
    expect(toEnd()).not.toBeNull();
    await update(numbered(3, 120));
    expect(output().scrollTop).toBe(500);
    // Old lines go away: the same text stays at the same place.
    await update(numbered(4, 130, 10));
    expect(output().scrollTop).toBe(500 - 10 * ROW);

    await userEvent.click(button('To the End'));
    expect(fromEnd()).toBeLessThanOrEqual(0);
    expect(toEnd()).toBeNull();
    expect(document.activeElement).toBe(output());
    await update(numbered(5, 140, 10));
    expect(fromEnd()).toBeLessThanOrEqual(0);
  });

  it('follows again when the user scrolls to the end', () => {
    scrollTo(500);
    scrollTo(100 * ROW - height - 10);
    expect(toEnd()).toBeNull();
  });

  it('is not lost by a rubber band or another height', () => {
    const end = 100 * ROW - height;
    scrollTo(end);
    scrollTo(end + 60);
    scrollTo(end + 20);
    scrollTo(end);
    expect(toEnd()).toBeNull();
    // The address bar shows up: the place stays, but the end is further away.
    height = 100;
    fireEvent.scroll(output());
    expect(toEnd()).toBeNull();
    resized();
    expect(fromEnd()).toBeLessThanOrEqual(0);
  });

  it('does not pull at the finger', async () => {
    const end = 100 * ROW - height;
    scrollTo(end);
    fireEvent.touchStart(output());
    scrollTo(end - 10);
    await update(numbered(2, 101));
    expect(output().scrollTop).toBe(end - 10);
    fireEvent.touchEnd(output());
    expect(fromEnd()).toBeLessThanOrEqual(0);
  });

  it.each(['touchEnd', 'touchCancel'] as const)(
    'goes on after a %s on a part that an update removed',
    async (kind) => {
      scrollTo(100 * ROW - height);
      const part = screen.getByText('99');
      fireEvent.touchStart(part);
      await update({
        ...numbered(2, 101),
        lines: [
          { index: 99, parts: [] },
          { index: 100, parts: [{ text: '100' }] },
        ],
      });
      expect(part.isConnected).toBe(false);
      expect(fromEnd()).toBeGreaterThan(0);
      // The other finger is still on the screen.
      fireEvent[kind](part, { touches: [{ identifier: 1, target: part }] });
      expect(fromEnd()).toBeGreaterThan(0);
      fireEvent[kind](part);
      expect(fromEnd()).toBeLessThanOrEqual(0);
      await update(numbered(3, 110));
      expect(fromEnd()).toBeLessThanOrEqual(0);
    },
  );

  it('goes to the end with the button, also when the end of a touch is lost', async () => {
    fireEvent.touchStart(output());
    scrollTo(500);
    await userEvent.click(button('To the End'));
    expect(fromEnd()).toBeLessThanOrEqual(0);
    await update(numbered(2, 110));
    expect(fromEnd()).toBeLessThanOrEqual(0);
  });

  it.each([
    ['wheel', () => fireEvent.wheel(output(), { deltaY: -4 })],
    ['key', () => fireEvent.keyDown(output(), { key: 'ArrowUp' })],
  ])('leaves the end at once with a small way up: %s', async (_name, goUp) => {
    const end = 100 * ROW - height;
    scrollTo(end);
    goUp();
    // The update comes before the scroll.
    await update(numbered(2, 101));
    expect(output().scrollTop).toBe(end);
    scrollTo(end - 4);
    await update(numbered(3, 102));
    goUp();
    scrollTo(end - 8);
    expect(output().scrollTop).toBe(end - 8);
    expect(toEnd()).not.toBeNull();
    // Down again.
    scrollTo(102 * ROW - height - 10);
    expect(toEnd()).toBeNull();
  });

  it('does not leave the end with a zoom, or without a place above', () => {
    // The wheel event of happy-dom has no keys.
    const zoom = createEvent.wheel(output(), { deltaY: -4 });
    Object.defineProperty(zoom, 'ctrlKey', { value: true });
    fireEvent(output(), zoom);
    fireEvent.wheel(output(), { deltaY: 4 });
    expect(toEnd()).toBeNull();
    // A swipe to the side is never exact.
    fireEvent.wheel(output(), { deltaX: 40, deltaY: -0.3 });
    fireEvent.wheel(output(), { deltaX: -40, deltaY: -0.3 });
    expect(toEnd()).toBeNull();
    // All lines fit.
    height = 100 * ROW;
    scrollTo(0);
    fireEvent.wheel(output(), { deltaY: -4 });
    expect(toEnd()).toBeNull();
  });
});
