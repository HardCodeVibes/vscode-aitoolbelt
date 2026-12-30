// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The tabs of this window for the phone. The id of a tab and the kind of a close come from the network.

import { createHash, randomUUID } from 'node:crypto';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { isOnDisk } from '../utils/folders';
import { isBridgePath } from './paths';
import {
  type CloseKind,
  MAX_TEXT_BYTES,
  type RemoteError,
  type Result,
  type TabText,
  type TabView,
  type WindowView,
} from './types';

const TABS_DELAY_MS = 100;
const TEXT_PAUSE_MS = 500;
/** VS Code tells its extensions a moment later that a tab opened or closed. */
const WAIT_MS = 2000;
/** vscode.workspace.fs can only read whole files. */
const MAX_READ_BYTES = 50 * 1024 * 1024;

/** The built-in views of pictures, sound and videos. */
const MEDIA_VIEWS = ['imagePreview.previewEditor', 'vscode.audioPreview', 'vscode.videoPreview'];
const TEXT_ENDINGS = ['', '.adoc', '.csv', '.log', '.markdown', '.md', '.rst', '.tsv', '.txt'];

interface Content {
  kind: string;
  /** Tells tabs of the same kind apart. For some terminals it is empty. */
  address: string;
  /** The file of the tab. In a diff it is the right side. */
  uri?: vscode.Uri;
}

interface OpenTab extends Content {
  id: string;
  tab: vscode.Tab;
}

function failed(error: RemoteError): { ok: false; error: RemoteError } {
  return { ok: false, error };
}

/** Random, so an id of an earlier session never names a terminal of this one. */
const terminalIds = new WeakMap<vscode.Terminal, string>();

/** The terminal of a tab. VS Code does not tell it, so only a name that is there once is safe. */
function terminalOf(tab: vscode.Tab): vscode.Terminal | undefined {
  const [terminal, ...others] = vscode.window.terminals.filter(({ name }) => name === tab.label);
  return others.length === 0 ? terminal : undefined;
}

function terminalAddress(tab: vscode.Tab): string {
  const terminal = terminalOf(tab);
  if (terminal === undefined) {
    return '';
  }
  const known = terminalIds.get(terminal) ?? randomUUID();
  terminalIds.set(terminal, known);
  return known;
}

function contentOf(tab: vscode.Tab): Content {
  const { input } = tab;
  if (input instanceof vscode.TabInputText) {
    return { kind: 'text', address: input.uri.toString(), uri: input.uri };
  }
  if (input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff) {
    const address = `${input.original.toString()} ${input.modified.toString()}`;
    return { kind: 'diff', address, uri: input.modified };
  }
  if (input instanceof vscode.TabInputCustom) {
    return {
      kind: MEDIA_VIEWS.includes(input.viewType) ? 'media' : 'custom',
      address: `${input.viewType} ${input.uri.toString()}`,
      uri: input.uri,
    };
  }
  if (input instanceof vscode.TabInputNotebook) {
    return { kind: 'notebook', address: input.uri.toString(), uri: input.uri };
  }
  if (input instanceof vscode.TabInputTerminal) {
    return { kind: 'terminal', address: terminalAddress(tab) };
  }
  return {
    kind: 'other',
    address: input instanceof vscode.TabInputWebview ? input.viewType : '',
  };
}

const allTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs);

/** The same text for tabs that show the same, in all groups. */
function sameKey(tab: vscode.Tab): string {
  const { kind, address } = contentOf(tab);
  // Agents change the title of their terminal all the time while they work.
  const hasStableAddress = kind === 'terminal' && address !== '';
  return JSON.stringify(hasStableAddress ? [kind, address] : [kind, address, tab.label]);
}

const countSame = (key: string): number => allTabs().filter((tab) => sameKey(tab) === key).length;

function openTabs(): OpenTab[][] {
  return vscode.window.tabGroups.all.map(({ tabs, viewColumn }) => {
    const keys = tabs.map(sameKey);
    return tabs.map((tab, index) => {
      const key = keys[index];
      const number = keys.slice(0, index).filter((other) => other === key).length;
      // With the count: after a close, an old id must not name the next equal tab.
      const count = keys.filter((other) => other === key).length;
      const id = createHash('sha256')
        .update(JSON.stringify([viewColumn, key, number, count]))
        .digest('hex')
        .slice(0, 16);
      return { ...contentOf(tab), id, tab };
    });
  });
}

const findTab = (id: string): OpenTab | undefined =>
  openTabs()
    .flat()
    .find((open) => open.id === id);

/** The ids of the tabs that show a whole file, by the address of the file. No diffs. */
export function openFiles(): Map<string, string> {
  const found = new Map<string, string>();
  for (const { id, kind, uri } of openTabs().flat()) {
    const address = uri?.toString();
    if (address !== undefined && kind !== 'diff' && !found.has(address)) {
      found.set(address, id);
    }
  }
  return found;
}

/** The file with the text of the tab, if there can be one. */
function textUriOf({ kind, uri }: Content): vscode.Uri | undefined {
  return uri && kind !== 'media' && !isBridgePath(uri.path) ? uri : undefined;
}

/** The file whose text the tab shows. */
export function fileOfTab(tabId: string): Result<vscode.Uri> {
  const open = findTab(tabId);
  if (open === undefined) {
    return failed('gone');
  }
  const uri = textUriOf(open);
  return uri && isOnDisk(uri) ? { ok: true, value: uri } : failed('not-found');
}

function documentOf(uri: vscode.Uri): vscode.TextDocument | undefined {
  const address = uri.toString();
  return vscode.workspace.textDocuments.find(
    (document) => !document.isClosed && document.uri.toString() === address,
  );
}

function closeKindOf({ kind, tab, uri }: OpenTab): CloseKind {
  if (kind === 'terminal') {
    return 'terminal';
  }
  if (uri === undefined || kind === 'media') {
    return 'other';
  }
  if (uri.scheme === 'untitled') {
    return tab.isDirty || documentOf(uri)?.getText() ? 'untitled' : 'saved';
  }
  return tab.isDirty ? 'unsaved' : 'saved';
}

function iconOf(open: OpenTab): TabView['icon'] {
  if (open.kind === 'terminal') {
    return 'terminal';
  }
  const uri = textUriOf(open);
  if (uri === undefined) {
    return 'other';
  }
  return TEXT_ENDINGS.includes(path.posix.extname(uri.path).toLowerCase()) ? 'text' : 'code';
}

function descriptionOf(uri: vscode.Uri | undefined): string | undefined {
  if (uri === undefined || !isOnDisk(uri)) {
    return undefined;
  }
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (folder === undefined) {
    return path.dirname(uri.fsPath);
  }
  const inside = path.posix.relative(folder.uri.path, path.posix.dirname(uri.path));
  const hasSeveral = (vscode.workspace.workspaceFolders ?? []).length > 1;
  return (hasSeveral ? path.posix.join(folder.name, inside) : inside) || undefined;
}

function toView(open: OpenTab): TabView {
  const { id, tab, uri } = open;
  const description = descriptionOf(uri);
  return {
    id,
    label: tab.label,
    ...(description !== undefined && { description }),
    icon: iconOf(open),
    hasText: textUriOf(open) !== undefined,
    isUnsaved: tab.isDirty,
    isActive: tab.isActive,
    close: closeKindOf(open),
  };
}

export function windowView(id: string, focusedAt: number): WindowView {
  const { name, workspaceFolders = [] } = vscode.workspace;
  return {
    id,
    ...(name !== undefined && { name }),
    isFocused: vscode.window.state.focused,
    focusedAt,
    folders: workspaceFolders.map((folder) => ({ name: folder.name, path: folder.uri.fsPath })),
    groups: openTabs().map((tabs) => tabs.map(toView)),
  };
}

function cutText(bytes: Uint8Array): Pick<TabText, 'text' | 'isCut'> {
  const isCut = bytes.byteLength > MAX_TEXT_BYTES;
  // "stream" leaves out a character that the cut has split.
  const text = new TextDecoder().decode(bytes.subarray(0, MAX_TEXT_BYTES), { stream: isCut });
  return { text, isCut };
}

async function readBytes(uri: vscode.Uri): Promise<Result<Uint8Array>> {
  try {
    const { size, type } = await vscode.workspace.fs.stat(uri);
    if ((type & vscode.FileType.File) === 0 || size > MAX_READ_BYTES) {
      return failed('no-text');
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    return bytes.includes(0) ? failed('no-text') : { ok: true, value: bytes };
  } catch {
    // Other addresses can be without files, for example the output of a program.
    return failed(isOnDisk(uri) ? 'not-found' : 'no-text');
  }
}

export async function tabText(tabId: string): Promise<Result<TabText>> {
  const open = findTab(tabId);
  if (open === undefined) {
    return failed('gone');
  }
  const uri = textUriOf(open);
  if (uri === undefined) {
    return failed('no-text');
  }
  const { label } = open.tab;
  const document = documentOf(uri);
  const bytes: Result<Uint8Array> = document
    ? { ok: true, value: Buffer.from(document.getText()) }
    : await readBytes(uri);
  if (!bytes.ok) {
    return bytes;
  }
  return {
    ok: true,
    value: {
      label,
      language: document?.languageId ?? '',
      fileName: path.posix.basename(uri.path),
      ...cutText(bytes.value),
    },
  };
}

/** Looks now and after each event, but not for ever. */
function waitFor(isDone: () => boolean, events: vscode.Event<unknown>[]): Promise<boolean> {
  if (isDone()) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const finish = (result: boolean): void => {
      clearTimeout(timer);
      listeners.forEach((listener) => {
        listener.dispose();
      });
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish(isDone());
    }, WAIT_MS);
    const listeners = events.map((event) =>
      event(() => {
        if (isDone()) {
          finish(true);
        }
      }),
    );
  });
}

/** The id of the tab with this file, as soon as VS Code has it. */
export async function waitForFile(uri: vscode.Uri): Promise<string | undefined> {
  const idOf = (): string | undefined => openFiles().get(uri.toString());
  await waitFor(() => idOf() !== undefined, [vscode.window.tabGroups.onDidChangeTabs]);
  return idOf();
}

/** Only for tabs without unsaved changes: else VS Code opens a dialog on the computer. */
async function closeSaved(tab: vscode.Tab): Promise<Result<void>> {
  // Not by the id: when the group goes away, the same file in the next group can get this id.
  const key = sameKey(tab);
  const before = countSame(key);
  const isGone = (): boolean => countSame(key) < before;
  let isClosed = false;
  try {
    isClosed = await vscode.window.tabGroups.close(tab, true);
  } catch {
    // VS Code does not know this tab any more.
  }
  const { onDidChangeTabs, onDidChangeTabGroups } = vscode.window.tabGroups;
  const isDone = isClosed
    ? await waitFor(isGone, [onDidChangeTabs, onDidChangeTabGroups])
    : isGone();
  return isDone ? { ok: true, value: undefined } : failed('changed');
}

async function saveAndClose(id: string, uri: vscode.Uri): Promise<Result<void>> {
  try {
    await vscode.workspace.save(uri);
  } catch {
    // The next look tells if it worked.
  }
  const open = findTab(id);
  if (open === undefined) {
    return failed('changed');
  }
  return open.tab.isDirty ? failed('not-saved') : closeSaved(open.tab);
}

/** "tabGroups.close" would ask on the computer when a program runs in the terminal. */
async function stopTerminal(tab: vscode.Tab): Promise<Result<void>> {
  const terminal = terminalOf(tab);
  if (terminal === undefined) {
    return failed('ask-on-computer');
  }
  // Not by the key: without its terminal, a tab that is still there has another one.
  const countTerminals = (): number =>
    allTabs().filter(({ input }) => input instanceof vscode.TabInputTerminal).length;
  const before = countTerminals();
  terminal.dispose();
  const isGone = await waitFor(
    () => !vscode.window.terminals.includes(terminal) && countTerminals() < before,
    [vscode.window.onDidCloseTerminal, vscode.window.tabGroups.onDidChangeTabs],
  );
  return isGone ? { ok: true, value: undefined } : failed('changed');
}

export async function closeTab(tabId: string, expected: CloseKind): Promise<Result<void>> {
  const open = findTab(tabId);
  if (open === undefined) {
    return failed('gone');
  }
  const { tab, uri } = open;
  const kind = closeKindOf(open);
  if (kind !== expected) {
    return failed('changed');
  }
  if (kind === 'terminal') {
    return stopTerminal(tab);
  }
  if (kind === 'unsaved' && uri !== undefined) {
    return saveAndClose(tabId, uri);
  }
  // For example a merge editor with changes: there is no file that we can save for it.
  return kind === 'untitled' || tab.isDirty ? failed('ask-on-computer') : closeSaved(tab);
}

/** kind "text": the unsaved or saved text of a tab changed. At most 2 per second and tab. */
export function watchTabs(
  changed: (event: { kind: 'tabs' } | { kind: 'text'; tabId: string }) => void,
): vscode.Disposable {
  let tabsTimer: NodeJS.Timeout | undefined;
  /** Files with an event in the last 500 ms, and if there was one more change since then. */
  const pauses = new Map<string, { timer: NodeJS.Timeout; hasChange: boolean }>();

  const tabsChanged = (): void => {
    tabsTimer ??= setTimeout(() => {
      tabsTimer = undefined;
      changed({ kind: 'tabs' });
    }, TABS_DELAY_MS);
  };

  const idsOf = (address: string): string[] => {
    const isOfFile = (content: Content): boolean => textUriOf(content)?.toString() === address;
    // An install changes many files without a tab: make no ids for them.
    return allTabs().some((tab) => isOfFile(contentOf(tab)))
      ? openTabs()
          .flat()
          .filter(isOfFile)
          .map(({ id }) => id)
      : [];
  };

  const sendText = (address: string): void => {
    const ids = idsOf(address);
    if (ids.length === 0) {
      return;
    }
    const timer = setTimeout(() => {
      const hasChange = pauses.get(address)?.hasChange;
      pauses.delete(address);
      if (hasChange) {
        sendText(address);
      }
    }, TEXT_PAUSE_MS);
    pauses.set(address, { timer, hasChange: false });
    ids.forEach((tabId) => {
      changed({ kind: 'text', tabId });
    });
  };

  const textChanged = (uri: vscode.Uri): void => {
    const address = uri.toString();
    const pause = pauses.get(address);
    if (pause) {
      pause.hasChange = true;
    } else {
      sendText(address);
    }
  };

  // For files without an open document: notebooks, and tabs that were not visible since the start.
  const files = vscode.workspace.createFileSystemWatcher('**/*', false, false, true);
  const listeners = [
    files,
    files.onDidChange(textChanged),
    files.onDidCreate(textChanged),
    vscode.workspace.onDidChangeTextDocument(({ contentChanges, document }) => {
      // Without a change, only the unsaved state is new.
      if (contentChanges.length > 0) {
        textChanged(document.uri);
      }
    }),
    vscode.window.tabGroups.onDidChangeTabs(tabsChanged),
    vscode.window.tabGroups.onDidChangeTabGroups(tabsChanged),
    vscode.window.onDidChangeWindowState(tabsChanged),
    vscode.workspace.onDidChangeWorkspaceFolders(tabsChanged),
  ];
  return new vscode.Disposable(() => {
    listeners.forEach((listener) => {
      listener.dispose();
    });
    clearTimeout(tabsTimer);
    pauses.forEach(({ timer }) => {
      clearTimeout(timer);
    });
    pauses.clear();
  });
}
