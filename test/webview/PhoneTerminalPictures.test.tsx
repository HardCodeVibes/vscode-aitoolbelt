// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TerminalView } from '../../src/remote/types';
import { App } from '../../src/webview/phone/App';
import { RemoteRequestError, SignedOutError } from '../../src/webview/phone/client';
import { shrinkPicture } from '../../src/webview/phone/shrinkPicture';
import { FakeClient, FakeHistory, shop, terminal } from './phoneFakes';

// happy-dom cannot draw pictures.
vi.mock('../../src/webview/phone/shrinkPicture', () => ({
  shrinkPicture: vi.fn(),
  toBase64: (blob: Blob) => blob.text().then((text) => `base64-${text}`),
}));

const NOT_SURE = 'Not sure if the text arrived. Look at the terminal first.';
const NO_PICTURES = 'This terminal does not take pictures.';
const NOT_USED = 'The picture could not be used here.';
const TOO_LARGE = 'The pictures are too large.';
const NOT_READ = 'This file is not a picture that the browser can read.';
const TOO_MANY = 'At most 4 pictures.';
const SENDING = 'Pictures are being sent ...';

let client: FakeClient;
let entries: FakeHistory;
/** The "blob:" addresses that are not given back. */
let urls: Set<string>;

beforeEach(() => {
  localStorage.clear();
  client = new FakeClient();
  entries = new FakeHistory();
  urls = new Set();
  vi.stubGlobal('history', entries);
  vi.mocked(shrinkPicture)
    .mockReset()
    .mockImplementation((file) => Promise.resolve(file));
  let count = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:${String(++count)}`;
    urls.add(url);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    urls.delete(url);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const claude = (more: Partial<TerminalView> = {}): TerminalView =>
  terminal('Fix the bug', { agent: 'Claude Code', canAttach: true, ...more });
const pi = terminal('Notes', { agent: 'pi', canAttach: true });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox');
const isOff = (name: string) => button(name).getAttribute('aria-disabled') === 'true';
const pictures = () => screen.queryAllByRole('img').map((img) => img.getAttribute('alt'));
const sent = () => client.sendText.mock.calls.map(([, , text, images]) => [text, images]);
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
const show = async (...terminals: TerminalView[]): Promise<void> => {
  client.page = { windows: [{ ...shop(), terminals }], cards: [], isInputAllowed: true };
  act(() => {
    client.emit({ kind: 'tabs' });
  });
  await settle();
};
const pick = async (...names: string[]): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>('input[type=file]');
  if (!input) {
    throw new Error('There is no input for files.');
  }
  fireEvent.change(input, {
    target: { files: names.map((name) => new File([name], name, { type: 'image/jpeg' })) },
  });
  await settle();
};

async function open(...terminals: TerminalView[]): Promise<void> {
  await import('../../src/webview/phone/TerminalOutput');
  render(<App client={client} />);
  await screen.findByRole('heading', { name: 'Windows' });
  await show(...(terminals.length > 0 ? terminals : [claude()]));
  await userEvent.click(button('Terminals'));
  await userEvent.click(button(/^Fix the bug/));
  await settle();
}

describe('pictures for an agent', () => {
  it('sends them with the text, and removes them after it', async () => {
    await open();
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockReturnValue(undefined);
    await userEvent.click(button('Add picture'));
    expect(click).toHaveBeenCalledTimes(1);
    const input = click.mock.contexts[0] as HTMLInputElement;
    expect([input.accept, input.multiple]).toEqual(['image/*', true]);

    await pick('a', 'b');
    expect(pictures()).toEqual(['Picture 1', 'Picture 2']);
    expect(screen.getAllByRole('img')[0]?.getAttribute('src')).toBe('blob:1');
    await userEvent.type(field(), 'Look');
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    fireEvent.click(button('Send'));
    fireEvent.click(button('Send'));
    expect(screen.getByText(SENDING).getAttribute('role')).toBe('status');
    answer.resolve(undefined);
    await settle();
    expect(sent()).toEqual([['Look', ['base64-a', 'base64-b']]]);
    expect(pictures()).toEqual([]);
    expect(urls.size).toBe(0);
    expect(screen.queryByText(SENDING)).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it('needs no text', async () => {
    await open();
    expect(isOff('Send')).toBe(true);
    await pick('a');
    await userEvent.click(button('Send'));
    expect(sent()).toEqual([['', ['base64-a']]]);
  });

  it('has no button in other terminals', async () => {
    await open(claude({ canAttach: false }));
    expect(screen.queryByRole('button', { name: 'Add picture' })).toBeNull();
  });

  it('still asks before "!"', async () => {
    await open();
    await pick('a');
    fireEvent.change(field(), { target: { value: '!ls' } });
    await userEvent.click(button('Send'));
    expect(client.sendText).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('dialog')).getByText('Send'));
    await settle();
    expect(sent()).toEqual([['!ls', ['base64-a']]]);
  });

  it('works on one after the other, and "Send" waits for all', async () => {
    await open();
    await userEvent.type(field(), 'Look');
    const ready = [Promise.withResolvers<Blob>(), Promise.withResolvers<Blob>()];
    ready.forEach(({ promise }) => vi.mocked(shrinkPicture).mockReturnValueOnce(promise));
    await pick('a', 'b');
    expect(shrinkPicture).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.previews li')).toHaveLength(2);
    expect(isOff('Send')).toBe(true);
    ready[0]?.resolve(new Blob(['A']));
    await settle();
    expect(shrinkPicture).toHaveBeenCalledTimes(2);
    expect(isOff('Send')).toBe(true);
    ready[1]?.resolve(new Blob(['B']));
    await settle();
    await userEvent.click(button('Send'));
    expect(sent()).toEqual([['Look', ['base64-A', 'base64-B']]]);
  });

  it('drops a picture that the user removed before it was ready', async () => {
    await open();
    const ready = Promise.withResolvers<Blob>();
    vi.mocked(shrinkPicture).mockReturnValueOnce(ready.promise);
    await pick('a', 'b', 'c');
    await userEvent.click(button('Remove picture 1'));
    await userEvent.click(button('Remove picture 1'));
    ready.resolve(new Blob(['A']));
    await settle();
    // The second one was never read.
    expect(shrinkPicture).toHaveBeenCalledTimes(2);
    expect(pictures()).toEqual(['Picture 1']);
    expect(urls.size).toBe(1);
    await userEvent.click(button('Send'));
    expect(sent()).toEqual([['', ['base64-c']]]);
  });

  it('says that a file is not a picture', async () => {
    await open();
    vi.mocked(shrinkPicture).mockRejectedValueOnce(new Error('no'));
    await pick('a', 'b');
    expect(screen.getByRole('alert').textContent).toBe(NOT_READ);
    expect(pictures()).toEqual(['Picture 1']);
    await pick('c');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes at most 4', async () => {
    await open();
    await pick('a', 'b', 'c');
    await pick('d', 'e');
    expect(pictures()).toHaveLength(4);
    expect(screen.getByRole('alert').textContent).toBe(TOO_MANY);
    await userEvent.click(button('Remove picture 4'));
    expect(screen.queryByRole('alert')).toBeNull();
    await pick('f');
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockReturnValue(undefined);
    await userEvent.click(button('Add picture'));
    expect(click).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(TOO_MANY);
  });

  it('takes at most 11 MB in one message', async () => {
    await open();
    const megabytes = (size: number): void => {
      const blob = Object.defineProperty(new Blob(['x']), 'size', { value: size * 1024 * 1024 });
      vi.mocked(shrinkPicture).mockResolvedValueOnce(blob);
    };
    [3, 3, 3, 2.1].forEach(megabytes);
    await pick('a', 'b', 'c', 'd');
    expect(pictures()).toHaveLength(3);
    expect(screen.getByRole('alert').textContent).toBe(TOO_LARGE);
    megabytes(2);
    await pick('e');
    expect(pictures()).toHaveLength(4);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(urls.size).toBe(4);
  });

  it('keeps the focus after "Remove"', async () => {
    await open();
    await pick('a', 'b');
    await userEvent.click(field());
    await userEvent.click(button('Remove picture 1'));
    expect(document.activeElement).toBe(field());
    await pick('c');
    // With a keyboard or a screen reader.
    button('Remove picture 1').focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(button('Remove picture 1'));
    await userEvent.keyboard('{Enter}');
    expect(pictures()).toEqual([]);
    expect(document.activeElement).toBe(button('Add picture'));
  });
});

describe('after an error', () => {
  it.each(['offline', 'no-answer'] as const)('keeps the pictures: %s', async (error) => {
    await open();
    await pick('a');
    client.sendText.mockRejectedValueOnce(new RemoteRequestError(error));
    await userEvent.click(button('Send'));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(NOT_SURE);
    expect(pictures()).toEqual(['Picture 1']);
    act(() => {
      client.emit({ kind: 'tabs' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    expect(client.sendText).toHaveBeenCalledTimes(1);
    await userEvent.click(button('Send'));
    expect(sent()).toEqual([
      ['', ['base64-a']],
      ['', ['base64-a']],
    ]);
  });

  it.each([
    ['wait', 'Other pictures are being sent. Try again in a moment.'],
    ['too-large', TOO_LARGE],
    // For example: the computer could not save it.
    ['no-image', NOT_USED],
  ] as const)('is sure that nothing arrived: %s', async (error, text) => {
    await open();
    await pick('a');
    await userEvent.type(field(), 'Look');
    client.sendText.mockRejectedValueOnce(new RemoteRequestError(error));
    await userEvent.click(button('Send'));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(field().value).toBe('Look');
    expect(pictures()).toEqual(['Picture 1']);
    expect(client.sendText).toHaveBeenCalledTimes(1);
  });

  it('says both when the terminal takes no pictures any more', async () => {
    await open();
    await pick('a');
    client.page = {
      windows: [{ ...shop(), terminals: [claude({ canAttach: false })] }],
      cards: [],
      isInputAllowed: true,
    };
    client.sendText.mockRejectedValueOnce(new RemoteRequestError('no-image'));
    await userEvent.click(button('Send'));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(NOT_USED);
    expect(screen.getAllByText(NO_PICTURES)).toHaveLength(1);
    expect(pictures()).toEqual(['Picture 1']);
  });

  it('sends only the text while the terminal takes no pictures', async () => {
    await open();
    await pick('a');
    await show(claude({ canAttach: false }));
    expect(screen.getByText(NO_PICTURES)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Add picture' })).toBeNull();
    expect(isOff('Send')).toBe(true);
    await userEvent.type(field(), 'Look');
    await userEvent.click(button('Send'));
    expect(sent()).toEqual([['Look', undefined]]);
    expect(pictures()).toEqual(['Picture 1']);
    await show(claude());
    expect(screen.queryByText(NO_PICTURES)).toBeNull();
    expect(isOff('Send')).toBe(false);
  });
});

describe('belong to their terminal', () => {
  const leave = async (): Promise<void> => {
    entries.go(-1);
    await settle();
  };
  const goTo = async (name: RegExp): Promise<void> => {
    await userEvent.click(button(name));
    await settle();
  };

  it('stay there, and only the sent ones go away', async () => {
    await open(claude(), pi);
    await pick('a', 'b');
    const answer = Promise.withResolvers<undefined>();
    client.sendText.mockReturnValueOnce(answer.promise);
    await userEvent.click(button('Send'));
    await userEvent.click(button('Remove picture 1'));
    await pick('c');
    await leave();
    await goTo(/^Notes/);
    expect(pictures()).toEqual([]);
    answer.resolve(undefined);
    await settle();
    await leave();
    await goTo(/^Fix the bug/);
    expect(pictures()).toEqual(['Picture 1']);
    expect(urls.size).toBe(1);
    await userEvent.click(button('Send'));
    expect(sent().at(-1)).toEqual(['', ['base64-c']]);
  });

  it('are gone with a closed terminal, also when they are not ready', async () => {
    await open(claude(), pi);
    await pick('a');
    const ready = Promise.withResolvers<Blob>();
    vi.mocked(shrinkPicture).mockReturnValueOnce(ready.promise);
    await pick('b');
    await leave();
    await show(pi);
    expect(urls.size).toBe(0);
    ready.resolve(new Blob(['B']));
    await settle();
    expect(urls.size).toBe(0);
    await show(claude(), pi);
    await goTo(/^Fix the bug/);
    expect(pictures()).toEqual([]);
  });

  it('stay over a new sign-in, but not over "Sign Out"', async () => {
    await open();
    await pick('a');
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
    expect(pictures()).toEqual(['Picture 1']);
    await userEvent.click(button('Menu'));
    await userEvent.click(button('Sign Out'));
    await signIn();
    expect(pictures()).toEqual([]);
    expect(urls.size).toBe(0);
  });

  it('are only in memory', async () => {
    await open();
    await pick('secret-name');
    const kept = JSON.stringify([entries.entries, Object.entries(localStorage)]);
    expect(kept).not.toContain('secret-name');
    expect(kept).not.toContain('blob:');
  });
});
