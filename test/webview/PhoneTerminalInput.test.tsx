// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TerminalView, WindowView } from '../../src/remote/types';
import { App } from '../../src/webview/phone/App';
import { RemoteRequestError, SignedOutError } from '../../src/webview/phone/client';
import { fieldHeight } from '../../src/webview/phone/useFieldHeight';
import { keyboardOf } from '../../src/webview/phone/useKeyboard';
import { FakeClient, FakeHistory, screenOf, shop, terminal } from './phoneFakes';

const NOT_SURE = 'Not sure if the text arrived. Look at the terminal first.';
const INPUT_OFF =
  'Input is off. To allow it, open the page "Remote Control" in VS Code on your computer.';
const NOT_NOW = 'This terminal cannot take input right now.';

let client: FakeClient;
let entries: FakeHistory;

beforeEach(() => {
  localStorage.clear();
  client = new FakeClient();
  entries = new FakeHistory();
  vi.stubGlobal('history', entries);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const claude = (more: Partial<TerminalView> = {}): TerminalView =>
  terminal('Fix the bug', { agent: 'Claude Code', ...more });
const zsh = (more: Partial<TerminalView> = {}): TerminalView =>
  terminal('zsh', { show: 'commands', ...more });
const inWindow = (...terminals: TerminalView[]): WindowView => ({ ...shop(), terminals });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const findField = () => screen.queryByRole<HTMLTextAreaElement>('textbox');
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox');
const isOff = (name: string) => button(name).getAttribute('aria-disabled') === 'true';
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const changeTo = async (isInputAllowed: boolean, ...terminals: TerminalView[]): Promise<void> => {
  client.page = { windows: [inWindow(...terminals)], cards: [], isInputAllowed };
  act(() => {
    client.emit({ kind: 'tabs' });
  });
  await settle();
};

async function open(view = claude(), isInputAllowed = true): Promise<void> {
  // It is not in the first load.
  await import('../../src/webview/phone/TerminalOutput');
  client.page = { windows: [inWindow(view)], cards: [], isInputAllowed };
  render(<App client={client} />);
  await screen.findByRole('heading', { name: 'Windows' });
  act(() => {
    client.emit({ kind: 'tabs' });
  });
  await userEvent.click(button('Terminals'));
  await userEvent.click(button(new RegExp(`^${view.name}`)));
  await settle();
}

describe('a text', () => {
  it('sends a text once', async () => {
    await open();
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    expect(isOff('Send')).toBe(true);
    await userEvent.type(field(), 'Fix it');
    expect(isOff('Send')).toBe(false);
    fireEvent.click(button('Send'));
    fireEvent.click(button('Send'));
    expect(isOff('Send')).toBe(true);
    expect(client.sendText.mock.calls).toEqual([['w1', 'id-Fix the bug', 'Fix it']]);
    answer.resolve(undefined);
    await settle();
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    expect(client.sendText).toHaveBeenCalledTimes(1);
  });

  it('sends nothing without a text', async () => {
    await open();
    fireEvent.change(field(), { target: { value: ' \n\u0007 ' } });
    expect(isOff('Send')).toBe(true);
    await userEvent.click(button('Send'));
    expect(client.sendText).not.toHaveBeenCalled();
  });

  it.each([
    ['at the end', 'one two', 'one two three', ' three'],
    ['at the start', 'one two', 'zero one two', 'zero '],
    ['in the middle', 'one two', 'one and two', 'and '],
    ['something else', 'one two', 'one six', 'one six'],
  ])('keeps what the user types during the request: %s', async (_name, sent, typed, rest) => {
    await open();
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    fireEvent.change(field(), { target: { value: sent } });
    fireEvent.click(button('Send'));
    fireEvent.change(field(), { target: { value: typed } });
    answer.resolve(undefined);
    await settle();
    expect(field().value).toBe(rest);
  });

  it('keeps all of a new text that starts like the sent one', async () => {
    await open();
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    fireEvent.change(field(), { target: { value: 'y' } });
    fireEvent.click(button('Send'));
    fireEvent.change(field(), { target: { value: '' } });
    fireEvent.change(field(), { target: { value: 'yes please' } });
    answer.resolve(undefined);
    await settle();
    expect(field().value).toBe('yes please');
  });

  it('makes a new line with Enter', async () => {
    let outputHeight = 400;
    vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLTextAreaElement,
    ) {
      // A smaller row would move the output, and it would not follow its end any more.
      expect(this.parentElement?.style.height).toBe('62px');
      return this.value.split('\n').length * 24 + 22;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this instanceof HTMLTextAreaElement ? parseInt(this.style.height) || 46 : 62;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => outputHeight);
    await open();
    expect(field().style.height).toBe('46px');
    expect(field().parentElement?.style.height).toBe('');
    await userEvent.type(field(), 'one{Enter}two');
    expect(field().value).toBe('one\ntwo');
    expect(field().style.height).toBe('70px');
    await userEvent.type(field(), '{Enter}{Enter}{Enter}{Enter}{Enter}');
    expect(field().style.height).toBe('142px');
    expect(client.sendText).not.toHaveBeenCalled();
    // The keys need room too.
    outputHeight = 0;
    await userEvent.click(button('Keys'));
    expect(field().style.height).toBe('94px');
    // The keyboard opens: the input goes 30 px over the end of the page.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return new DOMRect(0, 0, 300, this.classList.contains('term-input') ? 330 : 300);
    });
    outputHeight = 70;
    await userEvent.click(button('Keys'));
    expect(field().style.height).toBe('70px');
  });

  it.each([
    ['a problem of the screen', () => Promise.reject(new RemoteRequestError('no-answer'))],
    ['a note', () => Promise.resolve(screenOf('v-2', ['x'], { isCut: true }))],
  ])('makes room for %s', async (_name, answer) => {
    let outputHeight = 400;
    vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockReturnValue(142);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(142);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => outputHeight);
    await open();
    expect(field().style.height).toBe('142px');
    outputHeight = 0;
    client.screen.mockImplementationOnce(answer);
    act(() => {
      client.emit({ kind: 'screen', windowId: 'w1', terminalId: 'id-Fix the bug' });
    });
    await settle();
    expect(field().style.height).toBe('94px');
  });

  it('leaves the output at its end when the keys go away and the field grows', async () => {
    // The page has 224 px for the output, the keys and the field.
    const fieldNow = () => parseInt(field().style.height) || 142;
    const outputNow = () => 224 - (document.querySelector('.keys') ? 48 : 0) - fieldNow();
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this instanceof HTMLTextAreaElement ? 142 : 500;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(fieldNow);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      const height = outputNow();
      const term = document.querySelector('.term');
      // As in a browser: there is nothing to see behind the end.
      if (term && term.scrollTop > 500 - height) {
        term.scrollTop = 500 - height;
      }
      return height;
    });
    await open();
    await userEvent.click(button('Keys'));
    const term = document.querySelector('.term');
    if (!term) {
      throw new Error('There is no output.');
    }
    term.scrollTop = 500 - outputNow();
    await userEvent.click(button('Keys'));
    // A browser stops at the end.
    expect(term.scrollTop).toBeGreaterThanOrEqual(500 - outputNow());
    // The user reads something above: it stays.
    await userEvent.click(button('Keys'));
    term.scrollTop = 100;
    await userEvent.click(button('Keys'));
    expect(term.scrollTop).toBe(100);
  });

  it.each([
    [46, 500, 46],
    [500, 500, 142],
    [70, 130, 70],
    // Only whole lines, and never less than one.
    [500, 130, 118],
    [500, 117, 94],
    [500, 10, 46],
    [500, -40, 46],
  ])('fits a text of %i px into %i px', (content, room, height) => {
    expect(fieldHeight(content, room)).toBe(height);
  });

  it.each(['Control', 'Meta'])('sends with %s and Enter', async (key) => {
    await open();
    await userEvent.type(field(), `one{${key}>}{Enter}{/${key}}`);
    expect(client.sendText.mock.calls.map(([, , text]) => text)).toEqual(['one']);
  });

  it('sends nothing again while Ctrl+Enter is held down, and nothing during a composition', async () => {
    await open();
    client.sendText.mockRejectedValue(new RemoteRequestError('no-answer'));
    fireEvent.change(field(), { target: { value: 'one' } });
    const press = (more: KeyboardEventInit) =>
      fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true, ...more });
    expect(press({ isComposing: true })).toBe(false);
    expect(client.sendText).not.toHaveBeenCalled();
    press({});
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(NOT_SURE);
    for (let count = 0; count < 5; count++) {
      expect(press({ repeat: true })).toBe(false);
      await settle();
    }
    expect(client.sendText).toHaveBeenCalledTimes(1);
  });

  it('counts the limit', async () => {
    await open();
    fireEvent.change(field(), { target: { value: 'x'.repeat(10_000) } });
    expect(isOff('Send')).toBe(false);
    fireEvent.change(field(), { target: { value: 'x'.repeat(10_001) } });
    expect(isOff('Send')).toBe(true);
    const why = screen.getByText('This text is too long: 10001 of 10000 characters.');
    expect(field().getAttribute('aria-describedby')).toBe(why.id);
    await userEvent.click(button('Send'));
    expect(client.sendText).not.toHaveBeenCalled();
  });

  it('turns the help of the keyboard off for shells only', async () => {
    await open(zsh());
    expect(field().getAttribute('autocapitalize')).toBe('off');
    expect(field().getAttribute('autocorrect')).toBe('off');
    expect(field().placeholder).toBe('Command');
    cleanup();
    entries.entries = [null];
    await open();
    expect(field().hasAttribute('autocapitalize')).toBe(false);
    expect(field().hasAttribute('autocorrect')).toBe(false);
    expect(field().placeholder).toBe('Message to the agent');
  });

  it('is only in memory', async () => {
    await open();
    await userEvent.type(field(), '!secret-text');
    await userEvent.click(button('Send'));
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(JSON.stringify([entries.entries, Object.values(localStorage)])).not.toContain(
      'secret-text',
    );
  });
});

describe('keys', () => {
  it('has the keys behind a button', async () => {
    await open();
    expect(screen.queryByRole('button', { name: 'Esc' })).toBeNull();
    expect(button('Keys').getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(button('Keys'));
    expect(button('Keys').getAttribute('aria-expanded')).toBe('true');
    for (const name of ['Esc', 'Tab', 'Up', 'Down', 'Enter', 'Ctrl+C']) {
      await userEvent.click(button(name));
    }
    expect(client.sendKey.mock.calls).toEqual(
      ['escape', 'tab', 'up', 'down', 'enter', 'interrupt'].map((key) => [
        'w1',
        'id-Fix the bug',
        key,
      ]),
    );
    expect(button('Keys').getAttribute('aria-expanded')).toBe('true');
    await userEvent.click(button('Keys'));
    expect(screen.queryByRole('button', { name: 'Esc' })).toBeNull();
  });

  const keys = () => client.sendKey.mock.calls.map(([, , key]) => key);
  /** The first key waits for this answer. */
  async function openWithSlowKey(): Promise<PromiseWithResolvers<undefined>> {
    await open();
    await userEvent.type(field(), 'later');
    await userEvent.click(button('Keys'));
    const answer = Promise.withResolvers<undefined>();
    client.sendKey.mockReturnValueOnce(answer.promise);
    return answer;
  }

  it('sends quick taps one after the other, in their order', async () => {
    const answer = await openWithSlowKey();
    for (const name of ['Down', 'Down', 'Down', 'Enter']) {
      fireEvent.click(button(name));
    }
    expect(keys()).toEqual(['down']);
    // A text would come before the keys that wait.
    expect(isOff('Send')).toBe(true);
    fireEvent.click(button('Send'));
    answer.resolve(undefined);
    await settle();
    expect(keys()).toEqual(['down', 'down', 'down', 'enter']);
    expect(client.sendText).not.toHaveBeenCalled();
    expect(isOff('Send')).toBe(false);
    expect(field().value).toBe('later');
  });

  it('sends keys after the text that runs', async () => {
    await open();
    await userEvent.type(field(), 'a');
    await userEvent.click(button('Keys'));
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    fireEvent.click(button('Send'));
    fireEvent.click(button('Enter'));
    expect(keys()).toEqual([]);
    answer.resolve(undefined);
    await settle();
    expect(keys()).toEqual(['enter']);
  });

  it('lets at most 10 keys wait', async () => {
    const answer = await openWithSlowKey();
    for (let count = 0; count < 15; count++) {
      fireEvent.click(button('Down'));
    }
    expect(isOff('Down')).toBe(true);
    answer.resolve(undefined);
    await settle();
    expect(keys()).toHaveLength(11);
    expect(isOff('Down')).toBe(false);
  });

  it('drops the keys that wait after an error', async () => {
    const answer = await openWithSlowKey();
    fireEvent.click(button('Down'));
    fireEvent.click(button('Enter'));
    answer.reject(new RemoteRequestError('offline'));
    await settle();
    expect(keys()).toEqual(['down']);
    await userEvent.click(button('Up'));
    expect(keys()).toEqual(['down', 'up']);
  });

  it.each(['leaves', 'turns input off', 'puts the phone away'])(
    'drops the keys that wait when the user %s',
    async (what) => {
      const answer = await openWithSlowKey();
      fireEvent.click(button('Down'));
      fireEvent.click(button('Enter')); // This one waits.
      if (what === 'leaves') {
        entries.go(-1);
        await settle();
      } else if (what === 'turns input off') {
        await changeTo(false, claude());
      } else {
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        visibility.mockRestore();
      }
      answer.resolve(undefined);
      await settle();
      expect(keys()).toEqual(['down']);
    },
  );

  it('does not repeat a key that is held down', async () => {
    await open();
    await userEvent.click(button('Keys'));
    // A browser clicks for each "keydown" of Enter that nobody stops.
    expect(fireEvent.keyDown(button('Down'), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(button('Down'), { key: 'Enter', repeat: true })).toBe(false);
  });

  it('leaves the focus where it was', async () => {
    await open();
    await userEvent.click(button('Keys'));
    await userEvent.click(field());
    await userEvent.click(button('Up'));
    expect(document.activeElement).toBe(field());
    act(() => {
      field().blur();
    });
    await userEvent.click(button('Up'));
    expect(document.activeElement).toBe(document.body);
    // With a keyboard or a screen reader.
    button('Up').focus();
    await userEvent.keyboard('{Enter}');
    expect(client.sendKey).toHaveBeenCalledTimes(3);
    expect(document.activeElement).toBe(button('Up'));
  });

  it('has an own text for a key that got no answer', async () => {
    await open();
    await userEvent.click(button('Keys'));
    client.sendKey.mockRejectedValueOnce(new RemoteRequestError('offline'));
    await userEvent.click(button('Enter'));
    expect(screen.getByRole('alert').textContent).toBe(
      'Not sure if the key arrived. Look at the terminal first.',
    );
    await userEvent.click(button('Enter'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('asks before "!"', () => {
  const dialog = () => within(screen.getByRole('dialog', { name: 'Send this text?' }));

  it.each(['!ls', ' \n!ls'])('for an agent: %j', async (text) => {
    await open();
    fireEvent.change(field(), { target: { value: text } });
    await userEvent.click(button('Send'));
    expect(
      dialog().getByText('This text starts with "!". Claude Code can run it as a shell command.'),
    ).toBeDefined();
    expect(client.sendText).not.toHaveBeenCalled();
    await userEvent.click(dialog().getByText('Cancel'));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(field().value).toBe(text);
    expect(document.activeElement).toBe(field());
    expect(client.sendText).not.toHaveBeenCalled();

    await userEvent.click(button('Send'));
    const send = dialog().getByText('Send');
    fireEvent.click(send);
    fireEvent.click(send);
    await settle();
    expect(client.sendText.mock.calls.map(([, , sent]) => sent)).toEqual([text]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    expect(entries.entries).toHaveLength(3);
  });

  it('not for a shell', async () => {
    await open(zsh());
    await userEvent.type(field(), '!ls');
    await userEvent.click(button('Send'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(client.sendText).toHaveBeenCalledTimes(1);
  });

  it('closes the question with the back button of the phone', async () => {
    await open();
    await userEvent.type(field(), '!ls');
    await userEvent.click(button('Send'));
    entries.go(-1);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(field().value).toBe('!ls');
  });

  it('takes the question away when input is turned off, or after a reload of the page', async () => {
    await open();
    await userEvent.type(field(), '!ls');
    await userEvent.click(button('Send'));
    await changeTo(false, claude());
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(INPUT_OFF)).toBeDefined();
    await changeTo(true, claude());
    await userEvent.click(button('Send'));
    expect(entries.entries).toHaveLength(4);
    cleanup();
    render(<App client={client} />);
    await screen.findByRole('heading', { name: 'Fix the bug' });
    await settle();
    expect(entries.entries).toHaveLength(3);
    expect(document.querySelector('.page')?.hasAttribute('inert')).toBe(false);
  });
});

describe('keeps the text after an error', () => {
  it.each(['offline', 'no-answer'] as const)('without an answer: %s', async (error) => {
    await open();
    client.sendText.mockRejectedValueOnce(new RemoteRequestError(error));
    await userEvent.type(field(), 'Fix it');
    await userEvent.click(button('Send'));
    expect(screen.getByRole('alert').textContent).toBe(NOT_SURE);
    expect(field().value).toBe('Fix it');
    // The page connects again.
    act(() => {
      client.lose();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 1100)));
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    expect(client.streams).toBeGreaterThan(1);
    expect(client.sendText).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toBe(NOT_SURE);
    expect(field().value).toBe('Fix it');
    await userEvent.click(button('Send'));
    expect(client.sendText).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['gone', 'This terminal is closed.'],
    ['input-off', NOT_NOW],
    ['not-shown', NOT_NOW],
    ['not-found', 'That did not work. Try it again.'],
  ] as const)('after a clear refusal: %s', async (error, text) => {
    await open();
    client.sendText.mockRejectedValueOnce(new RemoteRequestError(error));
    const { stateCalls } = client;
    await userEvent.type(field(), 'Fix it');
    await userEvent.click(button('Send'));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(field().value).toBe('Fix it');
    // The list of the page can be old.
    expect(client.stateCalls).toBe(stateCalls + 1);
  });

  it('shows the sign-in after a 401', async () => {
    await open();
    client.sendText.mockRejectedValueOnce(new SignedOutError());
    client.page = undefined;
    await userEvent.type(field(), 'Fix it');
    await userEvent.click(button('Send'));
    expect(await screen.findByLabelText('Password')).toBeDefined();
  });
});

describe('without input', () => {
  it('says that input is off', async () => {
    await open(claude(), false);
    expect(screen.getByText(INPUT_OFF)).toBeDefined();
    expect(findField()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keys' })).toBeNull();

    await changeTo(true, claude());
    await userEvent.type(field(), 'half a mes');
    // The switch goes off, and the page did not hear of it yet.
    client.page = { windows: [inWindow(claude())], cards: [], isInputAllowed: false };
    client.sendText.mockRejectedValueOnce(new RemoteRequestError('input-off'));
    await userEvent.click(button('Send'));
    expect(await screen.findByText(INPUT_OFF)).toBeDefined();
    expect(findField()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await changeTo(true, claude());
    expect(field().value).toBe('half a mes');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(client.sendText).toHaveBeenCalledTimes(1);
  });

  it('still says that it is not sure after a moment without input', async () => {
    await open();
    client.sendText.mockRejectedValueOnce(new RemoteRequestError('no-answer'));
    await userEvent.type(field(), 'Fix it');
    await userEvent.click(button('Send'));
    await changeTo(true, claude({ canType: false }));
    expect(screen.getByText(NOT_NOW)).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    await changeTo(true, claude());
    expect(field().value).toBe('Fix it');
    expect(screen.getByRole('alert').textContent).toBe(NOT_SURE);
  });

  it('forgets a refusal that comes after input was turned off', async () => {
    await open();
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    await userEvent.type(field(), 'Fix it');
    await userEvent.click(button('Send'));
    await changeTo(false, claude());
    answer.reject(new RemoteRequestError('input-off'));
    await settle();
    await changeTo(true, claude());
    expect(field().value).toBe('Fix it');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the text of a shell that cannot take input for a while', async () => {
    await open(zsh());
    await userEvent.type(field(), 'npm test');
    await changeTo(true, zsh({ canType: false }));
    expect(findField()).toBeNull();
    expect(screen.getByText(NOT_NOW)).toBeDefined();
    expect(screen.queryByText(INPUT_OFF)).toBeNull();
    await changeTo(true, zsh());
    expect(field().value).toBe('npm test');
    expect(screen.queryByText(NOT_NOW)).toBeNull();
  });

  it('has no input without a screen', async () => {
    await open(terminal('old', { show: 'old', canType: false, isRunning: false }));
    expect(findField()).toBeNull();
    expect(screen.queryByText(NOT_NOW)).toBeNull();
    cleanup();
    entries.entries = [null];
    client.screen.mockRejectedValueOnce(new RemoteRequestError('no-answer'));
    await open();
    expect(screen.getByText('The output cannot be read now.')).toBeDefined();
    expect(findField()).toBeNull();
  });

  it.each([true, false])('has none for a closed terminal, input allowed: %s', async (allowed) => {
    await open(claude(), allowed);
    client.screen.mockRejectedValue(new RemoteRequestError('gone'));
    await changeTo(allowed);
    expect(screen.getByRole('alert').textContent).toBe('This terminal is closed.');
    expect(screen.getByText('hello')).toBeDefined();
    expect(findField()).toBeNull();
    expect(screen.queryByText(INPUT_OFF)).toBeNull();
  });
});

describe('the keyboard of the phone', () => {
  const view = { height: 844, pageTop: 0, scale: 1 };

  it('takes its height from the page', () => {
    expect(keyboardOf(844, view)).toEqual({ height: 0, top: 0 });
    expect(keyboardOf(844, { ...view, height: 508.4 })).toEqual({ height: 335.6, top: 0 });
    // iOS moves the page up, so that it can show the field.
    expect(keyboardOf(844, { ...view, height: 508, pageTop: 200 })).toEqual({
      height: 336,
      top: 200,
    });
    // The address bar of Android is away: the visible part is higher than the page.
    expect(keyboardOf(788, view)).toEqual({ height: 0, top: 0 });
    // The user zooms in with two fingers.
    expect(keyboardOf(844, { height: 422, pageTop: 100, scale: 2 })).toEqual({ height: 0, top: 0 });
    // A page without a keyboard does not move.
    expect(keyboardOf(844, { ...view, pageTop: 50 })).toEqual({ height: 0, top: 0 });
  });

  it('moves the page only while the terminal is open', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 508, pageTop: 20, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(844);
    const { style } = document.documentElement;
    const values = () => [
      style.getPropertyValue('--keyboard'),
      style.getPropertyValue('--page-top'),
    ];
    await open();
    expect(values()).toEqual(['336px', '20px']);
    viewport.pageTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    expect(values()).toEqual(['336px', '0px']);
    viewport.height = 844;
    viewport.dispatchEvent(new Event('resize'));
    expect(values()).toEqual(['0px', '0px']);
    viewport.height = 508;
    viewport.dispatchEvent(new Event('resize'));
    entries.go(-1);
    await waitFor(() => {
      expect(values()).toEqual(['', '']);
    });
    viewport.dispatchEvent(new Event('resize'));
    expect(values()).toEqual(['', '']);
  });

  it('knows when only little of the page is visible', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 181, pageTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(390);
    const visible = () => document.documentElement.dataset['visible'];
    await open();
    expect(visible()).toBe('tiny');
    height.mockReturnValue(568);
    viewport.height = 315;
    viewport.dispatchEvent(new Event('resize'));
    expect(visible()).toBe('small');
    height.mockReturnValue(844);
    viewport.height = 508;
    viewport.dispatchEvent(new Event('resize'));
    expect(visible()).toBeUndefined();
    // Low, but without a keyboard: the header with "Back" stays.
    height.mockReturnValue(270);
    viewport.height = 270;
    viewport.dispatchEvent(new Event('resize'));
    expect(visible()).toBeUndefined();
  });

  it('shows the screen of a new answer above the input', async () => {
    client.screen.mockResolvedValueOnce(screenOf('v-1', ['one']));
    await open();
    const area = document.querySelector('.term-area');
    expect(area?.nextElementSibling?.contains(field())).toBe(true);
  });
});

describe('after the user left the terminal', () => {
  const pi = terminal('Notes', { agent: 'pi' });
  /** Both are in the list, and a text of the first is on its way. */
  async function send(): Promise<PromiseWithResolvers<undefined>> {
    await open();
    await changeTo(true, claude(), pi);
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    await userEvent.type(field(), 'Fix it');
    await userEvent.click(button('Send'));
    fireEvent.change(field(), { target: { value: 'Fix it and more' } });
    return answer;
  }
  const leave = async (how: string): Promise<void> => {
    if (how === 'back') {
      entries.go(-1);
    } else {
      // On a wide screen, the list is beside it.
      await userEvent.click(button(/^Notes/));
    }
    await settle();
  };
  const comeBack = async (): Promise<void> => {
    await userEvent.click(button(/^Fix the bug/));
    await settle();
  };

  it.each(['back', 'another terminal'])('tells about a failure: %s', async (how) => {
    const answer = await send();
    await leave(how);
    answer.reject(new RemoteRequestError('offline'));
    await settle();
    expect(screen.getByText(`Fix the bug: ${NOT_SURE}`)).toBeDefined();
    if (how !== 'back') {
      expect(field().value).toBe('');
      expect(screen.queryByRole('alert')).toBeNull();
    }
    await comeBack();
    expect(field().value).toBe('Fix it and more');
    expect(screen.getByRole('alert').textContent).toBe(NOT_SURE);
    expect(client.sendText).toHaveBeenCalledTimes(1);
  });

  it.each(['back', 'another terminal'])('removes only the sent text: %s', async (how) => {
    const answer = await send();
    await leave(how);
    answer.resolve(undefined);
    await settle();
    expect(screen.queryByText(/^Fix the bug: /)).toBeNull();
    await comeBack();
    expect(field().value).toBe(' and more');
  });

  it('cannot send again before the answer', async () => {
    const answer = await send();
    await leave('back');
    await comeBack();
    expect(isOff('Send')).toBe(true);
    answer.reject(new RemoteRequestError('offline'));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(NOT_SURE);
    expect(screen.queryByText(/^Fix the bug: /)).toBeNull();
  });

  it('keeps the text over a new sign-in, but not over "Sign Out"', async () => {
    await open();
    await userEvent.type(field(), 'half');
    const { page } = client;
    const signIn = async (): Promise<void> => {
      client.page = page;
      await userEvent.type(await screen.findByLabelText('User Name'), 'ada');
      await userEvent.type(screen.getByLabelText('Password'), 'secret');
      await userEvent.click(button('Sign In'));
      await settle();
    };
    client.page = undefined;
    client.sendText.mockRejectedValueOnce(new SignedOutError());
    await userEvent.click(button('Send'));
    await signIn();
    expect(field().value).toBe('half');

    await userEvent.click(button('Menu'));
    await userEvent.click(button('Sign Out'));
    await signIn();
    expect(field().value).toBe('');
  });

  it('forgets the text also when the session had already ended at "Sign Out"', async () => {
    await open();
    await userEvent.type(field(), 'half');
    const { page } = client;
    client.page = undefined;
    client.signOut.mockRejectedValueOnce(new SignedOutError());
    await userEvent.click(button('Menu'));
    await userEvent.click(button('Sign Out'));
    await userEvent.type(await screen.findByLabelText('User Name'), 'ada');
    await userEvent.type(screen.getByLabelText('Password'), 'secret');
    client.page = page;
    await userEvent.click(button('Sign In'));
    await settle();
    expect(field().value).toBe('');
  });

  it('forgets the text of a closed terminal', async () => {
    await open();
    await userEvent.type(field(), 'half');
    await leave('back');
    // The window did not answer in time.
    client.page = { windows: [], cards: [], isInputAllowed: true };
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    await settle();
    await changeTo(true, claude());
    await comeBack();
    expect(field().value).toBe('half');
    await leave('back');
    await changeTo(true, pi);
    await changeTo(true, claude());
    await comeBack();
    expect(field().value).toBe('');
  });
});
