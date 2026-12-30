// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/remoteVscode')>('./helpers/remoteVscode')
  ).fakeVscode(),
);

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, createHash: vi.fn(actual.createHash) };
});

import { closeTab, tabText, watchTabs, windowView } from '../src/remote/tabs';
import { MAX_TEXT_BYTES, type TabView } from '../src/remote/types';
import { ui } from './helpers/boardUiVscode';
import { host, uriOf } from './helpers/boardVscode';
import { FakeUri } from './helpers/fakeUri';
import {
  addCustomTab,
  addDiffTab,
  addTab,
  addTerminal,
  addTerminalTab,
  addTextTab,
  addUntitled,
  allTabs,
  changeTitle,
  openWithLanguage,
  remote,
  removeTab,
  resetRemote,
  TabInputNotebook,
  TabInputWebview,
  typeInto,
} from './helpers/remoteVscode';
import { tabEvents } from './helpers/tabsVscode';

let dir: string;
let shop: string;

beforeEach(async () => {
  resetRemote();
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt remote ')));
  shop = path.join(dir, 'shop');
  await fs.mkdir(path.join(shop, 'src'), { recursive: true });
  host.progress.folders = [{ uri: FakeUri.file(shop), name: 'shop' }];
});

afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(dir, { recursive: true, force: true });
});

async function file(name: string, content: string | Uint8Array): Promise<FakeUri> {
  await fs.writeFile(path.join(shop, name), content);
  return uriOf(shop, name);
}

const groups = (): TabView[][] => windowView('w1', 5).groups;
const views = (): TabView[] => groups().flat();

function onlyTab(): TabView {
  const [view, ...others] = views();
  if (view === undefined || others.length > 0) {
    throw new Error('There must be one tab.');
  }
  return view;
}

async function textOf(id = onlyTab().id): Promise<string | undefined> {
  const result = await tabText(id);
  return result.ok ? result.value.text : undefined;
}

describe('windowView', () => {
  it('has the name, the focus, the folders and the tabs in their groups', async () => {
    remote.name = 'shop';
    remote.isFocused = false;
    addTextTab(await file('src/a.ts', 'a'), { isActive: true });
    addTextTab(await file('README.md', 'b'), { column: 2 });
    expect(windowView('w1', 5)).toMatchObject({
      id: 'w1',
      name: 'shop',
      isFocused: false,
      focusedAt: 5,
      folders: [{ name: 'shop', path: uriOf(shop).fsPath }],
      groups: [
        [{ label: 'a.ts', description: 'src', icon: 'code', isActive: true }],
        [{ label: 'README.md', icon: 'text', isActive: false }],
      ],
    });
    expect(views()[1]).not.toHaveProperty('description');
  });

  it('works without a folder', () => {
    host.progress.folders = [];
    const view = windowView('w1', 5);
    expect(view.folders).toEqual([]);
    expect(view).not.toHaveProperty('name');
  });

  it('gives the name of the folder when there are several, and the path of a file outside', async () => {
    host.progress.folders.push({ uri: FakeUri.file(path.join(dir, 'other')), name: 'other' });
    addTextTab(await file('src/a.ts', ''));
    addTextTab(await file('b.ts', ''));
    addTextTab(uriOf(dir, 'notes', 'c.ts'));
    expect(views().map(({ description }) => description)).toEqual([
      'shop/src',
      'shop',
      uriOf(dir, 'notes').fsPath,
    ]);
  });

  it('gives ids of 16 hex characters that stay the same', async () => {
    addTextTab(await file('a.ts', ''));
    const { id } = onlyTab();
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(onlyTab().id).toBe(id);
  });

  it('gives a stale id of one of two equal tabs to no other tab', async () => {
    addTab(new TabInputWebview('chat'), 'Chat');
    addTab(new TabInputWebview('chat'), 'Chat');
    const ids = views().map(({ id }) => id);
    expect(new Set(ids).size).toBe(2);
    removeTab(allTabs()[0] ?? expect.fail());
    for (const id of ids) {
      expect(await closeTab(id, 'other')).toEqual({ ok: false, error: 'gone' });
    }
  });
});

describe('the kinds of tabs', () => {
  it('text file without changes', async () => {
    const uri = await file('a.ts', 'const a = 1;');
    addTextTab(uri);
    expect(onlyTab()).toMatchObject({ hasText: true, isUnsaved: false, close: 'saved' });
    expect(await tabText(onlyTab().id)).toEqual({
      ok: true,
      value: { label: 'a.ts', language: '', fileName: 'a.ts', text: 'const a = 1;', isCut: false },
    });
    await openWithLanguage(uri, 'typescript');
    expect(await tabText(onlyTab().id)).toMatchObject({ value: { language: 'typescript' } });
  });

  it('text file with unsaved changes: the text of the open document', async () => {
    const uri = await file('a.ts', 'old');
    await typeInto(uri, 'new');
    addTextTab(uri, { isDirty: true });
    expect(onlyTab()).toMatchObject({ hasText: true, isUnsaved: true, close: 'unsaved' });
    expect(await textOf()).toBe('new');
  });

  it('untitled, with and without text', async () => {
    addUntitled('Untitled-1', 'draft');
    expect(onlyTab()).toMatchObject({ hasText: true, close: 'untitled' });
    expect(onlyTab()).not.toHaveProperty('description');
    expect(await textOf()).toBe('draft');
    removeTab(allTabs()[0] ?? expect.fail());
    addUntitled('Untitled-2', '');
    expect(onlyTab()).toMatchObject({ hasText: true, close: 'saved' });
  });

  it('diff: the right side', async () => {
    addDiffTab(await file('old.ts', 'left'), await file('new.ts', 'right'));
    expect(onlyTab()).toMatchObject({ hasText: true, close: 'saved' });
    expect(await tabText(onlyTab().id)).toMatchObject({
      value: { label: 'old ↔ new', fileName: 'new.ts', text: 'right' },
    });
  });

  it('custom editor and notebook: the text of the file', async () => {
    addCustomTab(await file('a.ai-board', '{}'), 'aitoolbelt.board');
    addTab(new TabInputNotebook(await file('n.ipynb', '{"cells":[]}'), 'jupyter'), 'n.ipynb', {
      isDirty: true,
    });
    const [board, notebook] = views();
    expect(board).toMatchObject({ hasText: true, close: 'saved' });
    expect(notebook).toMatchObject({ hasText: true, close: 'unsaved' });
    expect(await textOf(board?.id)).toBe('{}');
    expect(await textOf(notebook?.id)).toBe('{"cells":[]}');
  });

  it('terminal, WebView, image and an unknown tab have no text', async () => {
    addTerminalTab('claude');
    addTab(new TabInputWebview('chat'), 'Chat');
    addCustomTab(await file('a.png', 'x'), 'imagePreview.previewEditor');
    addTab(undefined, 'Settings');
    expect(views().map(({ icon, hasText, close }) => [icon, hasText, close])).toEqual([
      ['terminal', false, 'terminal'],
      ['other', false, 'other'],
      ['other', false, 'other'],
      ['other', false, 'other'],
    ]);
    for (const { id } of views()) {
      expect(await tabText(id)).toEqual({ ok: false, error: 'no-text' });
    }
  });

  it('a file with the token of the bridge has no text', async () => {
    await fs.mkdir(path.join(shop, '.aitools', 'bridge'), { recursive: true });
    addTextTab(await file('.aitools/bridge/window-1.json', '{"token":"x"}'));
    expect(onlyTab()).toMatchObject({ hasText: false, close: 'saved' });
    expect(await tabText(onlyTab().id)).toEqual({ ok: false, error: 'no-text' });
  });
});

describe('tabText', () => {
  it('cuts a file of 2 MB + 1 byte without a broken character', async () => {
    addTextTab(await file('big.txt', 'a'.repeat(MAX_TEXT_BYTES - 1) + 'ü'));
    const result = await tabText(onlyTab().id);
    expect(result).toMatchObject({ ok: true, value: { isCut: true } });
    expect(await textOf()).toBe('a'.repeat(MAX_TEXT_BYTES - 1));
  });

  it('cuts the text of an open document in the same way, and not one of exactly 2 MB', async () => {
    const uri = await file('big.txt', '');
    await typeInto(uri, 'a'.repeat(MAX_TEXT_BYTES - 1) + 'ü');
    addTextTab(uri);
    expect(await tabText(onlyTab().id)).toMatchObject({ value: { isCut: true } });
    expect(await textOf()).toBe('a'.repeat(MAX_TEXT_BYTES - 1));
    await typeInto(uri, 'a'.repeat(MAX_TEXT_BYTES));
    expect(await tabText(onlyTab().id)).toMatchObject({ value: { isCut: false } });
  });

  it('refuses a file with a NUL byte and a file of more than 50 MB', async () => {
    addTextTab(await file('data.bin', 'a\0b'));
    const huge = await file('huge.log', '');
    await fs.truncate(huge.fsPath, 50 * 1024 * 1024 + 1);
    addTextTab(huge);
    host.beforeRead = undefined;
    const [binary, big] = views();
    expect(await tabText(binary?.id ?? '')).toEqual({ ok: false, error: 'no-text' });
    const read = vi.fn();
    host.beforeRead = read;
    expect(await tabText(big?.id ?? '')).toEqual({ ok: false, error: 'no-text' });
    expect(read).not.toHaveBeenCalled();
  });

  it('says "gone" for an unknown tab and "not-found" for a deleted file', async () => {
    expect(await tabText('0123456789abcdef')).toEqual({ ok: false, error: 'gone' });
    addTextTab(uriOf(shop, 'deleted.ts'));
    expect(await tabText(onlyTab().id)).toEqual({ ok: false, error: 'not-found' });
  });
});

describe('closeTab', () => {
  it('lists a file of two groups two times, and closing one leaves the other', async () => {
    const uri = await file('a.ts', '');
    addTextTab(uri);
    addTextTab(uri, { column: 2 });
    const [first, second] = views();
    expect(first?.id).not.toBe(second?.id);
    // The first group goes away then, and the other tab gets its number.
    expect(await closeTab(first?.id ?? '', 'saved')).toEqual({ ok: true, value: undefined });
    expect(views()).toHaveLength(1);
    expect(remote.calls).toEqual(['close']);
  });

  it('does nothing when the tab got unsaved changes after the warning', async () => {
    const tab = addTextTab(await file('a.ts', ''));
    const { id } = onlyTab();
    tab.isDirty = true;
    expect(await closeTab(id, 'saved')).toEqual({ ok: false, error: 'changed' });
    expect(remote.calls).toEqual([]);
  });

  it('saves, looks again and closes', async () => {
    const uri = await file('a.ts', 'old');
    await typeInto(uri, 'new');
    addTextTab(uri, { isDirty: true });
    expect(await closeTab(onlyTab().id, 'unsaved')).toEqual({ ok: true, value: undefined });
    expect(remote.calls).toEqual(['save', 'close']);
    expect(await fs.readFile(uri.fsPath, 'utf8')).toBe('new');
    expect(views()).toEqual([]);
  });

  it.each([
    ['the save fails', () => host.save.mockResolvedValue(false)],
    ['the save ends with an error', () => host.save.mockRejectedValue(new Error('No rights'))],
  ])('keeps the tab open when %s', async (_name, prepare) => {
    const uri = await file('a.ts', 'old');
    await typeInto(uri, 'new');
    addTextTab(uri, { isDirty: true });
    prepare();
    expect(await closeTab(onlyTab().id, 'unsaved')).toEqual({ ok: false, error: 'not-saved' });
    expect(remote.calls).toEqual(['save']);
    expect(views()).toHaveLength(1);
  });

  it('says "changed" when the tab is still there after the close', async () => {
    addTextTab(await file('a.ts', ''));
    const { id } = onlyTab();
    remote.close.mockResolvedValue(false);
    expect(await closeTab(id, 'saved')).toEqual({ ok: false, error: 'changed' });
    remote.close.mockRejectedValue(new Error('Tab close: Invalid tab not found!'));
    expect(await closeTab(id, 'saved')).toEqual({ ok: false, error: 'changed' });
  });

  it('never closes an untitled tab with text', async () => {
    addUntitled('Untitled-1', 'draft');
    expect(await closeTab(onlyTab().id, 'untitled')).toEqual({
      ok: false,
      error: 'ask-on-computer',
    });
    expect(remote.calls).toEqual([]);
  });

  it('closes other tabs, but not with unsaved changes: VS Code would ask on the computer', async () => {
    addTab(undefined, 'Settings');
    expect(await closeTab(onlyTab().id, 'other')).toEqual({ ok: true, value: undefined });
    addTab(undefined, 'Merge', { isDirty: true });
    expect(await closeTab(onlyTab().id, 'other')).toEqual({ ok: false, error: 'ask-on-computer' });
    expect(remote.calls).toEqual(['close']);
  });

  it('stops the only terminal with this name', async () => {
    addTerminal('zsh');
    addTerminalTab('claude');
    expect(await closeTab(onlyTab().id, 'terminal')).toEqual({ ok: true, value: undefined });
    expect(remote.calls).toEqual(['dispose']);
    expect(remote.terminals.map(({ name }) => name)).toEqual(['zsh']);
    expect(views()).toEqual([]);
  });

  it('does not guess between two terminals with this name, or without one', async () => {
    addTerminalTab('claude');
    addTerminal('claude');
    const { id } = onlyTab();
    expect(await closeTab(id, 'terminal')).toEqual({ ok: false, error: 'ask-on-computer' });
    remote.terminals.length = 0;
    expect(await closeTab(id, 'terminal')).toEqual({ ok: false, error: 'ask-on-computer' });
    expect(remote.calls).toEqual([]);
  });
});

describe('terminals of agents', () => {
  it('closes the right terminal when its title changed after the list', async () => {
    addTerminalTab('zsh');
    addTerminalTab('* Fix the cart');
    const [, agent] = views();
    changeTitle('* Fix the cart', '+ Fix the cart');
    expect(views()[1]).toMatchObject({ id: agent?.id, label: '+ Fix the cart' });
    expect(await closeTab(agent?.id ?? '', 'terminal')).toEqual({ ok: true, value: undefined });
    expect(remote.calls).toEqual(['dispose']);
    expect(remote.terminals.map(({ name }) => name)).toEqual(['zsh']);
    expect(views().map(({ label }) => label)).toEqual(['zsh']);
  });

  it('sees that the tab is gone when the title changes during the close', async () => {
    addTerminalTab('claude');
    const closing = closeTab(onlyTab().id, 'terminal');
    changeTitle('claude', 'bye');
    expect(await closing).toEqual({ ok: true, value: undefined });
  });

  it('gives two tabs with the same title different ids, and closes none of them', async () => {
    addTerminalTab('claude');
    addTerminalTab('claude');
    const ids = views().map(({ id }) => id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(await closeTab(id, 'terminal')).toEqual({ ok: false, error: 'ask-on-computer' });
    }
    expect(remote.calls).toEqual([]);
  });

  it('gives a new terminal with the same name a new id', async () => {
    addTerminalTab('claude');
    const old = onlyTab().id;
    await closeTab(old, 'terminal');
    addTerminalTab('claude');
    expect(onlyTab().id).not.toBe(old);
    expect(await closeTab(old, 'terminal')).toEqual({ ok: false, error: 'gone' });
    expect(remote.terminals).toHaveLength(1);
  });

  it('says "changed" when the terminal ended but its tab stays', async () => {
    vi.useFakeTimers();
    addTerminalTab('claude');
    const terminal = remote.terminals[0] ?? expect.fail();
    terminal.dispose = () => {
      remote.terminals.length = 0;
      remote.closedTerminal.fire(terminal);
    };
    const closing = closeTab(onlyTab().id, 'terminal');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await closing).toEqual({ ok: false, error: 'changed' });
  });
});

describe('watchTabs', () => {
  function watch(): { events: unknown[]; watcher: vscode.Disposable } {
    vi.useFakeTimers();
    const events: unknown[] = [];
    return { events, watcher: watchTabs((event) => events.push(event)) };
  }

  it('joins the changes of tabs, groups, focus and folders within 100 ms', () => {
    const { events, watcher } = watch();
    tabEvents.tabs.fire({});
    tabEvents.groups.fire({});
    vi.advanceTimersByTime(60);
    host.progress.focus.fire({});
    ui.folders.fire({});
    expect(events).toEqual([]);
    vi.advanceTimersByTime(40);
    expect(events).toEqual([{ kind: 'tabs' }]);
    vi.advanceTimersByTime(1000);
    expect(events).toHaveLength(1);
    host.progress.focus.fire({});
    vi.advanceTimersByTime(100);
    expect(events).toHaveLength(2);
    watcher.dispose();
  });

  it('sends at most one text event per 500 ms, and never loses the last change', async () => {
    const uri = await file('a.ts', '');
    addTextTab(uri);
    const { id } = onlyTab();
    await typeInto(uri, '1');
    const { events, watcher } = watch();
    const change = (): void => {
      host.progress.changeDocument.fire({ document: { uri }, contentChanges: [{}] });
    };
    change();
    change();
    change();
    expect(events).toEqual([{ kind: 'text', tabId: id }]);
    vi.advanceTimersByTime(499);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(events).toHaveLength(2);
    vi.advanceTimersByTime(5000);
    expect(events).toHaveLength(2);
    change();
    expect(events).toHaveLength(3);
    watcher.dispose();
  });

  it('sends a text event for each tab of the file, and none for other files or without a change', async () => {
    const uri = await file('a.ts', '');
    addTextTab(uri);
    addTextTab(uri, { column: 2 });
    const { events, watcher } = watch();
    host.progress.changeDocument.fire({ document: { uri }, contentChanges: [] });
    host.progress.changeDocument.fire({
      document: { uri: uriOf(shop, 'b.ts') },
      contentChanges: [{}],
    });
    expect(events).toEqual([]);
    host.progress.changeDocument.fire({ document: { uri }, contentChanges: [{}] });
    expect(events).toEqual(views().map(({ id }) => ({ kind: 'text', tabId: id })));
    watcher.dispose();
  });

  it('sees a change of a file that VS Code has not loaded', async () => {
    const uri = await file('n.ipynb', '{}');
    addTab(new TabInputNotebook(uri, 'jupyter'), 'n.ipynb');
    const { events, watcher } = watch();
    host.progress.watcher.fire(uri);
    expect(events).toEqual([{ kind: 'text', tabId: onlyTab().id }]);
    watcher.dispose();
  });

  it('makes no ids for a changed file without a tab', async () => {
    addTextTab(await file('a.ts', ''));
    const { events, watcher } = watch();
    vi.mocked(createHash).mockClear();
    host.progress.watcher.fire(uriOf(shop, 'node_modules', 'b.js'));
    expect(createHash).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    watcher.dispose();
  });

  it('is silent after dispose', async () => {
    const uri = await file('a.ts', '');
    addTextTab(uri);
    const { events, watcher } = watch();
    host.progress.watcher.fire(uri);
    host.progress.watcher.fire(uri);
    tabEvents.tabs.fire({});
    watcher.dispose();
    host.progress.watcher.fire(uri);
    vi.advanceTimersByTime(5000);
    expect(events).toHaveLength(1);
  });
});
