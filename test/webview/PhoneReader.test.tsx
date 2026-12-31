// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FolderView, TabText, WindowView } from '../../src/remote/types';
import { App } from '../../src/webview/phone/App';
import { RemoteRequestError, SignedOutError } from '../../src/webview/phone/client';
import {
  MAX_FILES,
  setLanguage,
  type ReaderSettings,
} from '../../src/webview/phone/readerSettings';
import { FakeClient, FakeHistory, shop, tab, textOf } from './phoneFakes';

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

const setItem = (settings: Partial<ReaderSettings>): void => {
  localStorage.setItem('aitoolbelt.reader', JSON.stringify(settings));
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const codeBox = () => screen.findByRole('textbox', { name: 'a.ts' });
const shownText = async () =>
  [...(await codeBox()).querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n');
/** The parts of the text with a color. */
const colored = async () =>
  [...(await codeBox()).querySelectorAll('.cm-line span')].map((part) => part.textContent);
const emitText = (windowId: string, tabId: string): void => {
  act(() => {
    client.emit({ kind: 'text', windowId, tabId });
  });
};
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

async function show(...windows: WindowView[]): Promise<void> {
  client.page = { windows, cards: [] };
  render(<App client={client} />);
  await screen.findByRole('heading', { name: 'Windows' });
  act(() => {
    client.emit({ kind: 'tabs' }); // The real client sends it when the stream is open.
  });
  await settle();
}

async function openText(text: string, more: Partial<TabText> = {}): Promise<void> {
  client.text.mockResolvedValue(textOf('a.ts', text, more));
  await show(shop([tab('a.ts'), tab('b.ts')]));
  await userEvent.click(button('a.ts'));
}

describe('the text of a tab', () => {
  it('is read-only, with line numbers and the window', async () => {
    await openText('const a = 1;\nlet b;');
    expect(await shownText()).toBe('const a = 1;\nlet b;');
    const box = await codeBox();
    // Editable, it would open the keyboard of the phone.
    expect(box.getAttribute('contenteditable')).toBe('false');
    expect(box.getAttribute('aria-readonly')).toBe('true');
    const numbers = [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')];
    expect(numbers.map((item) => item.textContent)).toEqual(expect.arrayContaining(['1', '2']));
    expect(screen.getByText('shop, read-only')).toBeDefined();
    expect(screen.queryByText('Only the first 2 MB are shown.')).toBeNull();
    expect(client.text.mock.calls).toEqual([['w1', 'id-a.ts']]);
  });

  it('says when it is cut', async () => {
    await openText('a', { isCut: true });
    expect(await screen.findByText('Only the first 2 MB are shown.')).toBeDefined();
  });

  it('takes the language of VS Code, then the file name', async () => {
    await openText('def a(): pass', { language: 'python' });
    expect(await screen.findByRole('button', { name: 'Python' })).toBeDefined();
    await waitFor(async () => {
      expect(await colored()).toContain('def');
    });
  });
});

describe('language, wrap and size', () => {
  const pick = async (name: string) => {
    await userEvent.click(await screen.findByRole('button', { name: 'TypeScript' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Language' }));
    await userEvent.click(await dialog.findByRole('button', { name }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  };

  it('changes the colors, not the text, and keeps the language for this file', async () => {
    await openText('const a = 1;');
    await waitFor(async () => {
      expect(await colored()).toContain('const');
    });
    await pick('Plain Text');
    await waitFor(async () => {
      expect(await colored()).toEqual([]);
    });
    expect(await shownText()).toBe('const a = 1;');

    cleanup(); // The page loads again.
    render(<App client={client} />);
    expect(await screen.findByRole('button', { name: 'Plain Text' })).toBeDefined();
    expect(JSON.stringify(localStorage)).not.toContain('const');

    client.text.mockResolvedValue(textOf('b.ts', 'let b;'));
    await userEvent.click(button('Back'));
    await userEvent.click(await screen.findByRole('button', { name: 'b.ts' }));
    expect(await screen.findByRole('button', { name: 'TypeScript' })).toBeDefined();
  });

  it('finds a language by a part of its name', async () => {
    await openText('a');
    await userEvent.click(await screen.findByRole('button', { name: 'TypeScript' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Language' }));
    await dialog.findByRole('button', { name: 'Python' });
    await userEvent.type(dialog.getByLabelText('Find a Language'), 'type');
    const names = dialog.getAllByRole('listitem').map((item) => item.textContent);
    expect(names).toEqual(['TypeScript']);
    expect(dialog.getByRole('button', { name: 'TypeScript' }).getAttribute('aria-current')).toBe(
      'true',
    );
  });

  it('keeps wrap and size for all files', async () => {
    await openText('a');
    await userEvent.click(await screen.findByRole('button', { name: 'Wrap Long Lines' }));
    await userEvent.click(button('Large Text'));
    expect((await codeBox()).className).toContain('cm-lineWrapping');
    cleanup();
    entries.entries = [null];
    client.text.mockResolvedValue(textOf('b.ts', 'b'));
    await show(shop([tab('b.ts')]));
    await userEvent.click(button('b.ts'));
    const box = await screen.findByRole('textbox', { name: 'b.ts' });
    expect(box.className).toContain('cm-lineWrapping');
    expect(button('Wrap Long Lines').getAttribute('aria-pressed')).toBe('true');
    expect(button('Large Text').getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the current language in the list', async () => {
    const box = { x: 0, y: 0, left: 0, right: 0, width: 0, bottom: 0 };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const rect =
        this.className === 'languages' ? { top: 100, height: 400 } : { top: 5000, height: 56 };
      return { ...box, ...rect, toJSON: () => '' };
    });
    await openText('a');
    await userEvent.click(await screen.findByRole('button', { name: 'TypeScript' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Language' }));
    const list = (await dialog.findByRole('list')).parentElement;
    expect(list?.scrollTop).toBe(4728);
  });

  it('keeps the text when a language does not load, and tries again', async () => {
    await openText('const a = 1;');
    await waitFor(async () => {
      expect(await colored()).toContain('const');
    });
    const rust = languages.find(({ name }) => name === 'Rust');
    const load = vi.spyOn(rust as LanguageDescription, 'load').mockRejectedValueOnce(new Error());
    const reload = vi.spyOn(window.location, 'reload').mockReturnValue();
    await pick('Rust');
    expect(await screen.findByText(/^That did not work/)).toBeDefined();
    expect(await shownText()).toBe('const a = 1;');
    expect(load).toHaveBeenCalledTimes(1);
    // Only a new page can ask for the right name of the file.
    await userEvent.click(button('Try Again'));
    expect(reload).toHaveBeenCalledOnce();

    await userEvent.click(button('Rust'));
    await userEvent.click(
      await within(screen.getByRole('dialog')).findByRole('button', { name: 'Python' }),
    );
    await waitFor(() => {
      expect(screen.queryByText(/^That did not work/)).toBeNull();
    });
    expect(button('Python')).toBeDefined();
  });

  it('works when the browser keeps nothing', async () => {
    vi.stubGlobal('localStorage', {
      clear: () => undefined,
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    await openText('const a = 1;');
    await userEvent.click(await screen.findByRole('button', { name: 'Wrap Long Lines' }));
    expect((await codeBox()).className).toContain('cm-lineWrapping');
    await pick('Plain Text');
    expect(await screen.findByRole('button', { name: 'Plain Text' })).toBeDefined();
  });

  it('keeps the newest languages only', () => {
    let settings: ReaderSettings = {
      isWrapped: false,
      isLarge: false,
      isPreview: false,
      isWholeWidth: false,
      languages: [],
    };
    for (let index = 0; index <= MAX_FILES; index++) {
      settings = setLanguage(settings, `file ${index}`, 'Python');
    }
    expect(settings.languages).toHaveLength(MAX_FILES);
    expect(settings.languages[0]).toEqual(['file 1', 'Python']);
    settings = setLanguage(settings, 'file 1', 'Rust');
    expect(settings.languages.at(-1)).toEqual(['file 1', 'Rust']);
    expect(settings.languages).toHaveLength(MAX_FILES);
    // The language that the page picks itself needs no entry.
    expect(setLanguage(settings, 'file 1', undefined).languages).toHaveLength(MAX_FILES - 1);
  });
});

describe('a text that changes', () => {
  it('loads again and keeps the scroll place', async () => {
    const lines = Array.from({ length: 50 }, (_, index) => `line ${index}`);
    await openText(lines.join('\n'));
    const box = await codeBox();
    const scroller = box.closest('.cm-scroller') as HTMLElement;
    scroller.scrollTop = 40;
    client.text.mockResolvedValue(textOf('a.ts', ['new', ...lines.slice(1)].join('\n')));
    emitText('w1', 'id-a.ts');
    await waitFor(async () => {
      expect(await shownText()).toContain('new');
    });
    expect(await codeBox()).toBe(box);
    expect(scroller.scrollTop).toBe(40);
    expect(client.text).toHaveBeenCalledTimes(2);
  });

  it('makes no request for another tab, or for the same tab id in another window', async () => {
    await openText('a');
    await codeBox();
    emitText('w1', 'id-b.ts');
    emitText('w2', 'id-a.ts');
    await settle();
    expect(client.text).toHaveBeenCalledTimes(1);
  });

  it('loads once more when it changed during a request', async () => {
    await openText('a');
    await codeBox();
    emitText('w1', 'id-a.ts');
    emitText('w1', 'id-a.ts');
    emitText('w1', 'id-a.ts');
    await settle();
    expect(client.text).toHaveBeenCalledTimes(3);
  });

  it('loads again when the phone wakes up, also when an old request hangs', async () => {
    await openText('old');
    await codeBox();
    client.text.mockReturnValueOnce(new Promise(() => undefined));
    emitText('w1', 'id-a.ts');
    client.text.mockResolvedValue(textOf('a.ts', 'new'));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    await waitFor(async () => {
      expect(await shownText()).toBe('new');
    });
  });
});

describe('problems with a text', () => {
  it('says that the tab is closed, with a way back', async () => {
    client.text.mockRejectedValue(new RemoteRequestError('gone'));
    await show(shop([tab('a.ts')]));
    await userEvent.click(button('a.ts'));
    const message = await screen.findByText('This tab is closed.');
    await userEvent.click(
      within(message.parentElement as HTMLElement).getByRole('button', { name: 'Back' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'a.ts' })).toBeNull();
    });
  });

  it('sees that the tab was closed on the computer, and keeps the text', async () => {
    await openText('still here');
    await codeBox();
    client.page = { windows: [shop([tab('b.ts')])], cards: [] };
    client.text.mockRejectedValue(new RemoteRequestError('gone'));
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    expect(await screen.findByText('This tab is closed.')).toBeDefined();
    expect(await shownText()).toBe('still here');
    expect(screen.queryByRole('button', { name: 'Close Tab' })).toBeNull();
  });

  it('goes on when the tab comes back to the list, with its language and the focus', async () => {
    setItem({ languages: [['shop\n\na.ts', 'Python']] });
    await openText('old');
    const language = await screen.findByRole('button', { name: 'Python' });
    language.focus();
    client.page = { windows: [shop([tab('b.ts')])], cards: [] };
    client.text.mockRejectedValue(new RemoteRequestError('gone'));
    const emitTabs = (): void => {
      act(() => {
        client.emit({ kind: 'tabs' });
      });
    };
    emitTabs();
    await screen.findByText('This tab is closed.');
    expect(button('Python')).toBe(language);
    expect(language.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(language);

    client.page = { windows: [shop([tab('a.ts')])], cards: [] };
    client.text.mockResolvedValue(textOf('a.ts', 'new'));
    emitTabs();
    await waitFor(() => {
      expect(screen.queryByText('This tab is closed.')).toBeNull();
    });
    expect(await shownText()).toBe('new');
    expect(document.activeElement).toBe(language);
  });

  it('gives the focus to the title when "Close Tab" goes away', async () => {
    await openText('old');
    await codeBox();
    button('Close Tab').focus();
    client.page = { windows: [shop([tab('b.ts')])], cards: [] };
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'a.ts' }));
    });
  });

  it('says that the file was deleted, with a way back only', async () => {
    client.text.mockRejectedValue(new RemoteRequestError('not-found'));
    await show(shop([tab('a.ts')]));
    await userEvent.click(button('a.ts'));
    const message = await screen.findByText('This file or folder is not there any more.');
    expect(
      within(message.parentElement as HTMLElement)
        .getAllByRole('button')
        .map((item) => item.textContent),
    ).toEqual(['Back']);
  });

  it.each([
    ['no-answer', /^That did not work/],
    ['offline', /^No connection/],
  ] as const)('%s: keeps the shown text and tries again', async (error, message) => {
    await openText('old');
    await codeBox();
    client.text.mockRejectedValueOnce(new RemoteRequestError(error));
    emitText('w1', 'id-a.ts');
    expect(await screen.findByText(message)).toBeDefined();
    expect(await shownText()).toBe('old');
    client.text.mockResolvedValue(textOf('a.ts', 'new'));
    await userEvent.click(button('Try Again'));
    await waitFor(async () => {
      expect(await shownText()).toBe('new');
    });
    expect(screen.queryByText(message)).toBeNull();
  });

  it('tries again without a text too', async () => {
    client.text.mockRejectedValueOnce(new RemoteRequestError('no-answer'));
    await show(shop([tab('a.ts')]));
    await userEvent.click(button('a.ts'));
    await userEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    expect(await shownText()).toBe('one\ntwo');
  });

  it('shows the form when the session ended', async () => {
    client.text.mockRejectedValue(new SignedOutError());
    await show(shop([tab('a.ts')]));
    client.page = undefined;
    await userEvent.click(button('a.ts'));
    expect(await screen.findByLabelText('Password')).toBeDefined();
  });
});

describe('focus', () => {
  it('goes to the title, and after "Back" to the row of the tab', async () => {
    const other = { ...shop([tab('a.ts')]), id: 'w2', name: 'copy' };
    await show(shop([tab('a.ts')]), other);
    const row = () =>
      within(screen.getByRole('region', { name: 'copy' })).getByRole('button', { name: 'a.ts' });
    await userEvent.click(row());
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'a.ts' }));
    await userEvent.click(button('Back'));
    await waitFor(() => {
      expect(document.activeElement).toBe(row());
    });
  });

  it('goes to the title of the list when the tab was closed', async () => {
    await show(shop([tab('a.ts')]));
    await userEvent.click(button('a.ts'));
    client.close.mockImplementation(() => {
      client.page = { windows: [shop([])], cards: [] };
      act(() => {
        client.emit({ kind: 'tabs' });
      });
      return new Promise((resolve) => setTimeout(resolve, 5));
    });
    await userEvent.click(button('Close Tab'));
    await userEvent.click(within(screen.getByRole('dialog')).getByText('Close Tab'));
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Windows' }));
    });
  });
});

describe('files', () => {
  const folders: Record<string, FolderView['entries']> = {
    '0:': [
      { name: 'src', isFolder: true, isOpen: false },
      { name: 'README.md', isFolder: false, isOpen: true },
    ],
    '0:src': [{ name: 'Übung #1', isFolder: true, isOpen: false }],
    '0:src/Übung #1': [{ name: '50% neu.ts', isFolder: false, isOpen: false }],
    '1:': [{ name: 'index.html', isFolder: false, isOpen: false }],
  };
  const path = () =>
    within(screen.getByRole('navigation', { name: 'Folder' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
  const title = () => screen.getByRole('heading', { level: 1 }).textContent;

  beforeEach(() => {
    client.folder.mockImplementation((_windowId, folder, below) => {
      const found = folders[`${folder}:${below}`];
      return found
        ? Promise.resolve({ entries: found })
        : Promise.reject(new RemoteRequestError('not-found'));
    });
  });

  it('has no button for a window without a folder', async () => {
    await show({ ...shop([tab('a.ts')]), folders: [] });
    expect(screen.queryByRole('button', { name: 'Files of shop' })).toBeNull();
  });

  it('shows the folder path and goes back to a parent', async () => {
    await show(shop([tab('README.md')]));
    await userEvent.click(button('Files of shop'));
    expect(title()).toBe('Files');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Files' }));
    const open = await screen.findByRole('button', { name: /^README\.md/ });
    expect(within(open).getByText('Open')).toBeDefined();
    expect(within(button('src')).queryByText('Open')).toBeNull();
    await userEvent.click(button('src'));
    await userEvent.click(await screen.findByRole('button', { name: 'Übung #1' }));
    expect(await screen.findByRole('button', { name: '50% neu.ts' })).toBeDefined();
    expect(path()).toEqual(['shop', 'src', 'Übung #1']);
    expect(entries.entries).toHaveLength(4);

    await userEvent.click(button('shop'));
    await screen.findByRole('button', { name: /^README\.md/ });
    expect(path()).toEqual(['shop']);
    expect(entries.entries).toHaveLength(2);
    await userEvent.click(button('Back'));
    await waitFor(() => {
      expect(title()).toBe('Windows');
    });
    expect(document.activeElement).toBe(button('Files of shop'));
  });

  it('shows both folders of a window first', async () => {
    await show({
      ...shop([]),
      folders: [
        { name: 'web', path: '/p/web' },
        { name: 'api', path: '/p/api' },
      ],
    });
    await userEvent.click(button('Files of shop'));
    await userEvent.click(button('api'));
    expect(await screen.findByRole('button', { name: 'index.html' })).toBeDefined();
    expect(client.folder.mock.calls).toEqual([['w1', 1, '']]);
    expect(path()).toEqual(['shop', 'api']);
  });

  it('opens a file with special characters in the reader', async () => {
    const id = 'id-50% neu.ts';
    client.open.mockImplementation(() => {
      client.page = { windows: [shop([tab('50% neu.ts')])], cards: [] };
      return Promise.resolve({ tabId: id });
    });
    await show(shop([]));
    await userEvent.click(button('Files of shop'));
    await userEvent.click(await screen.findByRole('button', { name: 'src' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Übung #1' }));
    await userEvent.click(await screen.findByRole('button', { name: '50% neu.ts' }));
    expect(await screen.findByText('50% neu.ts is open in the window shop.')).toBeDefined();
    expect(await screen.findByRole('textbox', { name: '50% neu.ts' })).toBeDefined();
    expect(client.open.mock.calls).toEqual([['w1', 0, 'src/Übung #1/50% neu.ts']]);
    expect(client.text.mock.calls).toEqual([['w1', id]]);
    const reader = within(screen.getByRole('region', { name: '50% neu.ts' }));
    await userEvent.click(reader.getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(button('50% neu.ts'));
    });
  });

  it('has the message also when the new tab is in the list before the answer', async () => {
    client.open.mockImplementation(async () => {
      client.page = { windows: [shop([tab('README.md')])], cards: [] };
      act(() => {
        client.emit({ kind: 'tabs' });
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { tabId: 'id-README.md' };
    });
    await show(shop([]));
    await userEvent.click(button('Files of shop'));
    await userEvent.click(await screen.findByRole('button', { name: /^README\.md/ }));
    expect(await screen.findByText('README.md is open in the window shop.')).toBeDefined();
  });

  it.each([
    ['gone', 'This window is closed.', 'Windows'],
    ['not-found', 'This file or folder is not there any more.', 'Files'],
  ] as const)('%s: a clear message and only the way back', async (error, text, next) => {
    await show(shop([]));
    await userEvent.click(button('Files of shop'));
    const folder = await screen.findByRole('button', { name: 'src' });
    client.folder.mockRejectedValueOnce(new RemoteRequestError(error));
    await userEvent.click(folder);
    const message = await screen.findByText(text);
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
    await userEvent.click(
      within(message.parentElement as HTMLElement).getByRole('button', { name: 'Back' }),
    );
    await waitFor(() => {
      expect(screen.queryByText(text)).toBeNull();
    });
    expect(title()).toBe(next);
  });

  it('only shows a file that is open already', async () => {
    client.open.mockResolvedValue({ tabId: 'id-README.md' });
    await show(shop([tab('README.md')]));
    await userEvent.click(button('Files of shop'));
    await userEvent.click(await screen.findByRole('button', { name: /^README\.md/ }));
    expect(await screen.findByRole('textbox', { name: 'README.md' })).toBeDefined();
    expect(screen.queryByText(/is open in the window/)).toBeNull();
  });

  it('does not jump to a file when the user went on during the request', async () => {
    let finish = (): void => undefined;
    client.open.mockReturnValue(
      new Promise((resolve) => {
        finish = () => {
          resolve({ tabId: 'x' });
        };
      }),
    );
    await show(shop([]));
    await userEvent.click(button('Files of shop'));
    await userEvent.click(await screen.findByRole('button', { name: /^README\.md/ }));
    await userEvent.click(button(/^Agents/));
    finish();
    expect(await screen.findByText('README.md is open in the window shop.')).toBeDefined();
    expect(title()).toBe('Agents');
    expect(screen.queryByRole('heading', { name: 'README.md' })).toBeNull();
  });

  it('keeps the order of the history with an open tab beside the list', async () => {
    await show(shop([tab('a.ts')]));
    await userEvent.click(button('a.ts'));
    await userEvent.click(button('Files of shop'));
    await userEvent.click(await screen.findByRole('button', { name: 'src' }));
    await screen.findByRole('button', { name: 'Übung #1' });
    await userEvent.click(button(/^Agents/));
    expect([title(), entries.entries.length]).toEqual(['Agents', 5]);
    await userEvent.click(button('Windows'));
    await waitFor(() => {
      expect(title()).toBe('Files');
    });
    expect(path()).toEqual(['shop', 'src']);
    await userEvent.click(button('shop'));
    await waitFor(() => {
      expect(path()).toEqual(['shop']);
    });
    expect(screen.getByRole('heading', { name: 'a.ts' })).toBeDefined();
    await userEvent.click(button('Windows'));
    await waitFor(() => {
      expect(title()).toBe('Windows');
    });
    expect(screen.getByRole('heading', { name: 'a.ts' })).toBeDefined();
    expect(entries.entries).toHaveLength(2);
  });

  it('shows a problem with a folder and tries again', async () => {
    client.folder.mockRejectedValueOnce(new RemoteRequestError('no-answer'));
    await show(shop([]));
    await userEvent.click(button('Files of shop'));
    await userEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('button', { name: 'src' })).toBeDefined();
  });

  it('shows new "Open" marks when tabs change', async () => {
    await show(shop([]));
    await userEvent.click(button('Files of shop'));
    await screen.findByRole('button', { name: 'src' });
    client.folder.mockResolvedValue({
      entries: [{ name: 'src', isFolder: false, isOpen: true }],
    });
    act(() => {
      client.emit({ kind: 'tabs' });
    });
    expect(await screen.findByText('Open')).toBeDefined();
  });

  it('searches from 2 characters after 300 ms', async () => {
    await show(shop([]));
    await userEvent.click(button('Files of shop'));
    await screen.findByRole('button', { name: 'src' });
    vi.useFakeTimers();
    const wait = (ms: number): Promise<void> =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const type = (value: string): void => {
      fireEvent.change(field, { target: { value } });
    };
    const field = screen.getByLabelText('Find a File');
    client.find.mockResolvedValue([{ folder: 0, path: 'src/Übung #1/50% neu.ts' }]);
    type('n');
    await wait(1000);
    expect(client.find).not.toHaveBeenCalled();
    type('ne');
    await wait(299);
    type('neu');
    await wait(299);
    expect(client.find).not.toHaveBeenCalled();
    await wait(1);
    expect(client.find.mock.calls).toEqual([['w1', 'neu']]);
    const found = button(/^50% neu\.ts/);
    expect(within(found).getByText('src/Übung #1')).toBeDefined();

    client.find.mockResolvedValue([]);
    type('neux');
    await wait(300);
    expect(screen.getByText('No files found.')).toBeDefined();
    type('');
    await wait(300);
    expect(button('src')).toBeDefined();
  });
});
