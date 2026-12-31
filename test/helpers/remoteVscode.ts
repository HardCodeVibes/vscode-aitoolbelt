// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fake VS Code of the tabs, with the parts that only the remote control uses: labels, unsaved tabs,
// terminals, and the calls that save, close and find.

import * as nodeFs from 'node:fs/promises';
import * as path from 'node:path';

import { type Mock, vi } from 'vitest';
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
  readonly creationOptions: Record<string, unknown>;
  readonly processId: Promise<number | undefined>;
  /** Only with shell integration. */
  shellIntegration: object | undefined;
  exitStatus: { code: number | undefined; reason: number } | undefined;
  sendText: Mock<(text: string, shouldExecute?: boolean) => void>;
  show: Mock<() => void>;
  dispose: () => void;
  /** Closes it for another reason than `dispose`. */
  end: (reason: number) => void;
}

/** The same numbers as in VS Code. */
export const TerminalExitReason = { Unknown: 0, Shutdown: 1, Process: 2, User: 3, Extension: 4 };

export interface FakeTerminalOptions {
  creationOptions?: Record<string, unknown>;
  processId?: number | Promise<number | undefined>;
  hasShellIntegration?: boolean;
}

/** A command that runs in a shell with shell integration. */
export interface FakeCommand {
  write: (data: string) => void;
  /** Like VS Code: first the output ends, then comes the event. */
  end: (exitCode?: number) => Promise<void>;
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
  openedTerminal: new FakeEmitter(),
  closedTerminal: new FakeEmitter(),
  changedIntegration: new FakeEmitter(),
  startedCommand: new FakeEmitter(),
  endedCommand: new FakeEmitter(),
  startedTask: new FakeEmitter(),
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

export function addTerminalTab(name: string, column = 1): void {
  addTerminal(name);
  addTab(new base.TabInputTerminal(), name, { column });
}

/** A terminal in the panel, or one more for a tab. */
export function addTerminal(name: string, options: FakeTerminalOptions = {}): FakeTerminal {
  const terminal: FakeTerminal = {
    name,
    creationOptions: options.creationOptions ?? { shellPath: '/bin/zsh' },
    processId: Promise.resolve(options.processId),
    shellIntegration: options.hasShellIntegration === true ? {} : undefined,
    exitStatus: undefined,
    sendText: vi.fn<(text: string, shouldExecute?: boolean) => void>(),
    show: vi.fn<() => void>(),
    dispose: () => {
      remote.calls.push('dispose');
      terminal.end(TerminalExitReason.Extension);
    },
    end: (reason) => {
      // Like VS Code: the terminal is gone a bit later.
      setTimeout(() => {
        remote.terminals.splice(remote.terminals.indexOf(terminal), 1);
        terminal.exitStatus = { code: undefined, reason };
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
  remote.openedTerminal.fire(terminal);
  return terminal;
}

/** The shell of the terminal tells VS Code about its commands from now on. */
export function startIntegration(terminal: FakeTerminal): void {
  terminal.shellIntegration = {};
  remote.changedIntegration.fire({ terminal, shellIntegration: terminal.shellIntegration });
}

/** Like VS Code: output that comes before the first call of `read` is lost. */
export function startCommand(terminal: FakeTerminal, commandLine: string): FakeCommand {
  const waiting: string[] = [];
  let isRead = false;
  let isOver = false;
  let wake = (): void => undefined;
  async function* stream(): AsyncGenerator<string> {
    for (;;) {
      const data = waiting.shift();
      if (data !== undefined) {
        yield data;
      } else if (isOver) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    }
  }
  const execution = {
    commandLine: { value: commandLine, isTrusted: true, confidence: 2 },
    cwd: undefined,
    read: () => {
      isRead = true;
      return stream();
    },
  };
  const { shellIntegration } = terminal;
  remote.startedCommand.fire({ terminal, shellIntegration, execution });
  return {
    write: (data) => {
      if (isRead) {
        waiting.push(data);
        wake();
      }
    },
    end: async (exitCode = 0) => {
      isOver = true;
      wake();
      await Promise.resolve();
      remote.endedCommand.fire({ terminal, shellIntegration, execution, exitCode });
    },
  };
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
  remote.openedTerminal.dispose();
  remote.closedTerminal.dispose();
  remote.changedIntegration.dispose();
  remote.startedCommand.dispose();
  remote.endedCommand.dispose();
  remote.startedTask.dispose();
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
    onDidOpenTerminal: remote.openedTerminal.event,
    onDidCloseTerminal: remote.closedTerminal.event,
    onDidChangeTerminalShellIntegration: remote.changedIntegration.event,
    onDidStartTerminalShellExecution: remote.startedCommand.event,
    onDidEndTerminalShellExecution: remote.endedCommand.event,
  });
  Object.defineProperty(base.workspace, 'name', { get: () => remote.name });
  Object.assign(base.workspace, { save: remote.save, findFiles: remote.findFiles });
  const tasks = { onDidStartTaskProcess: remote.startedTask.event };
  return {
    ...base,
    tasks,
    Disposable,
    TabInputNotebook,
    TabInputNotebookDiff,
    TabInputWebview,
    TerminalExitReason,
  };
}
