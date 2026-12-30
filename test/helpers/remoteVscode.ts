// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fake VS Code of the tabs, with the parts that only the remote control uses: labels, unsaved tabs,
// terminals, and the calls that save, close and find.

import * as nodeFs from 'node:fs/promises';
import * as path from 'node:path';

import { vi } from 'vitest';
import type * as vscode from 'vscode';

import { globToRegExp } from '../../src/remote/paths';
import { TabInputCustom, TabInputText } from './boardUiVscode';
import { host, openDocument } from './boardVscode';
import { FakeUri } from './fakeUri';
import { FakeEmitter } from './progressVscode';
import {
  fakeVscode as tabsVscode,
  openInput,
  resetTabs,
  tabEvents,
  TabInputTextDiff,
} from './tabsVscode';

export class TabInputNotebook {
  constructor(
    readonly uri: FakeUri,
    readonly notebookType: string,
  ) {}
}

export class TabInputNotebookDiff {
  constructor(
    readonly original: FakeUri,
    readonly modified: FakeUri,
    readonly notebookType: string,
  ) {}
}

export class TabInputWebview {
  constructor(readonly viewType: string) {}
}

class Disposable {
  constructor(readonly dispose: () => void) {}
}

export interface RemoteTab {
  input: unknown;
  label: string;
  isDirty: boolean;
  isActive: boolean;
}

export interface FakeTerminal {
  name: string;
  dispose: () => void;
}

const base = tabsVscode() as {
  window: { tabGroups: { all: { viewColumn: number; tabs: RemoteTab[] }[] } };
  workspace: object;
  TabInputTerminal: new () => object;
} & Record<string, unknown>;
const groups = base.window.tabGroups.all;

export const remote = {
  /** The calls in their order: "save", "close", "dispose". */
  calls: [] as string[],
  name: undefined as string | undefined,
  isFocused: true,
  terminals: [] as FakeTerminal[],
  closedTerminal: new FakeEmitter(),
  save: vi.fn<(uri: FakeUri) => Promise<unknown>>(),
  close: vi.fn<(tab: RemoteTab, preserveFocus?: boolean) => Promise<boolean>>(),
  findFiles: vi.fn<(include: string, exclude?: string, max?: number) => Promise<FakeUri[]>>(),
};

export function allTabs(): RemoteTab[] {
  return groups.flatMap(({ tabs }) => tabs);
}

export function addTab(
  input: unknown,
  label: string,
  { column = 1, isDirty = false, isActive = false } = {},
): RemoteTab {
  openInput(input, column);
  const tab = groups.find(({ viewColumn }) => viewColumn === column)?.tabs.at(-1);
  if (tab === undefined) {
    throw new Error('The tab is missing.');
  }
  return Object.assign(tab, { label, isDirty, isActive });
}

export function addTextTab(uri: FakeUri, options?: Parameters<typeof addTab>[2]): RemoteTab {
  return addTab(new TabInputText(uri), path.posix.basename(uri.path), options);
}

export function addCustomTab(
  uri: FakeUri,
  viewType: string,
  options?: Parameters<typeof addTab>[2],
): RemoteTab {
  return addTab(new TabInputCustom(uri, viewType), path.posix.basename(uri.path), options);
}

export function addDiffTab(original: FakeUri, modified: FakeUri): RemoteTab {
  return addTab(
    new TabInputTextDiff(...([original, modified] as unknown as [vscode.Uri, vscode.Uri])),
    'old ↔ new',
  );
}

export function addTerminalTab(name: string): void {
  addTerminal(name);
  addTab(new base.TabInputTerminal(), name);
}

/** A terminal in the panel, or one more for a tab. */
export function addTerminal(name: string): void {
  const terminal: FakeTerminal = {
    name,
    dispose: () => {
      remote.calls.push('dispose');
      // Like VS Code: the terminal is gone a bit later.
      setTimeout(() => {
        remote.terminals.splice(remote.terminals.indexOf(terminal), 1);
        const tab = allTabs().find(
          ({ input, label }) => input instanceof base.TabInputTerminal && label === terminal.name,
        );
        if (tab !== undefined) {
          removeTab(tab);
        }
        remote.closedTerminal.fire(terminal);
      }, 5);
    },
  };
  remote.terminals.push(terminal);
}

/** The program in the terminal sends a new title. */
export function changeTitle(name: string, title: string): void {
  const terminal = remote.terminals.find((item) => item.name === name);
  const tab = allTabs().find(({ label }) => label === name);
  if (terminal === undefined || tab === undefined) {
    throw new Error('There is no such terminal.');
  }
  terminal.name = title;
  tab.label = title;
  tabEvents.tabs.fire({ opened: [], closed: [], changed: [tab] });
}

/** Like VS Code: without tabs a group goes away, and the groups after it get new numbers. */
export function removeTab(tab: RemoteTab): void {
  const group = groups.find(({ tabs }) => tabs.includes(tab));
  if (group === undefined) {
    throw new Error('This tab is not open.');
  }
  group.tabs.splice(group.tabs.indexOf(tab), 1);
  if (group.tabs.length === 0) {
    groups.splice(groups.indexOf(group), 1);
    groups.forEach((other, index) => {
      other.viewColumn = index + 1;
    });
  }
  tabEvents.tabs.fire({ opened: [], closed: [tab], changed: [] });
}

/** The document of a file with unsaved text. */
export async function typeInto(uri: FakeUri, text: string): Promise<void> {
  const document = await openDocument(uri);
  document.type(text);
}

export function openWithLanguage(uri: FakeUri, languageId: string): Promise<unknown> {
  return openDocument(uri).then((document) => Object.assign(document, { languageId }));
}

export function addUntitled(name: string, text: string): RemoteTab {
  const uri = FakeUri.from({ scheme: 'untitled', path: name });
  host.documents.set(uri.toString(), {
    uri,
    languageId: 'plaintext',
    isClosed: false,
    isDirty: text !== '',
    getText: () => text,
  } as never);
  return addTextTab(uri, { isDirty: text !== '' });
}

async function filesBelow(folder: FakeUri, parts: string[] = []): Promise<string[]> {
  const entries = await nodeFs.readdir(path.join(folder.fsPath, ...parts), { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) =>
      entry.isDirectory()
        ? await filesBelow(folder, [...parts, entry.name])
        : [[...parts, entry.name].join('/')],
    ),
  );
  return found.flat();
}

export function resetRemote(): void {
  resetTabs();
  remote.calls.length = 0;
  remote.name = undefined;
  remote.isFocused = true;
  remote.terminals.length = 0;
  remote.closedTerminal.dispose();
  remote.save.mockReset().mockImplementation(async (uri) => {
    remote.calls.push('save');
    const isSaved = (await host.documents.get(uri.toString())?.save()) ?? true;
    for (const tab of allTabs()) {
      const input = tab.input as { uri?: FakeUri; modified?: FakeUri };
      if (isSaved && (input.uri ?? input.modified)?.toString() === uri.toString()) {
        tab.isDirty = false;
      }
    }
    return isSaved ? uri : undefined;
  });
  remote.close.mockReset().mockImplementation((tab) => {
    remote.calls.push('close');
    removeTab(tab);
    return Promise.resolve(true);
  });
  // Like VS Code on Linux: the pattern looks at the letter case.
  remote.findFiles.mockReset().mockImplementation(async (include, _exclude, max) => {
    const pattern = globToRegExp(include);
    const found: FakeUri[] = [];
    for (const { uri } of host.progress.folders) {
      const files = await filesBelow(uri);
      found.push(
        ...files.filter((file) => pattern?.test(file)).map((file) => FakeUri.joinPath(uri, file)),
      );
    }
    return found.slice(0, max);
  });
}

export function fakeVscode(): Record<string, unknown> {
  Object.assign(base.window.tabGroups, { close: remote.close });
  Object.defineProperties(base.window, {
    state: { get: () => ({ focused: remote.isFocused, active: true }) },
    terminals: { get: () => remote.terminals },
  });
  Object.assign(base.window, {
    onDidChangeWindowState: host.progress.focus.event,
    onDidCloseTerminal: remote.closedTerminal.event,
  });
  Object.defineProperty(base.workspace, 'name', { get: () => remote.name });
  Object.assign(base.workspace, { save: remote.save, findFiles: remote.findFiles });
  return { ...base, Disposable, TabInputNotebook, TabInputNotebookDiff, TabInputWebview };
}
