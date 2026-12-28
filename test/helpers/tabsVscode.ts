// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fake VS Code of the board editor, with tabs that a test opens and closes.

import type * as vscode from 'vscode';

import {
  fakeVscode as boardUiVscode,
  resetUi,
  TabInputCustom,
  TabInputText,
} from './boardUiVscode';
import { resetHost, uriOf } from './boardVscode';
import { FakeUri } from './fakeUri';
import { FakeEmitter } from './progressVscode';

export class TabInputTextDiff {
  constructor(
    readonly original: vscode.Uri,
    readonly modified: vscode.Uri,
  ) {}
}

interface FakeTab {
  input: unknown;
  isPreview: boolean;
  isDirty: boolean;
}

/**
 * The URI of a file as the code gives it after it was stored as text: on Windows with "c:", also when the
 * temp folder starts with "C:".
 */
export function storedUri(...parts: Parameters<typeof uriOf>): vscode.Uri {
  return FakeUri.parse(uriOf(...parts).toString()) as unknown as vscode.Uri;
}

/** The same array for the whole test file: the code can keep it. */
const groups: { viewColumn: number; tabs: FakeTab[] }[] = [];

export const tabEvents = {
  tabs: new FakeEmitter(),
  groups: new FakeEmitter(),
  renamed: new FakeEmitter(),
  settings: new FakeEmitter(),
};

/** The settings that differ from their defaults, with the full name. */
export const settings = new Map<string, unknown>();
/** What the code wrote into the settings: name, value and target. */
export const settingUpdates: unknown[][] = [];

/** Like a change by the user, with the event. */
export function changeSetting(name: string, value: unknown): void {
  settings.set(name, value);
  tabEvents.settings.fire({
    affectsConfiguration: (section: string) => name === section || name.startsWith(section + '.'),
  });
}

export function openInput(input: unknown, column = 1, isPreview = false): void {
  let group = groups.find(({ viewColumn }) => viewColumn === column);
  if (group === undefined) {
    group = { viewColumn: column, tabs: [] };
    groups.push(group);
    tabEvents.groups.fire({ opened: [group], closed: [], changed: [] });
  }
  const tab = { input, isPreview, isDirty: false };
  group.tabs.push(tab);
  tabEvents.tabs.fire({ opened: [tab], closed: [], changed: [] });
}

/** With "viewType" the tab has a custom editor, else the text editor. */
export function openTab(
  uri: vscode.Uri,
  {
    viewType,
    column = 1,
    isPreview = false,
  }: { viewType?: string; column?: number; isPreview?: boolean } = {},
): void {
  const file = uri as unknown as FakeUri;
  const input =
    viewType === undefined ? new TabInputText(file) : new TabInputCustom(file, viewType);
  openInput(input, column, isPreview);
}

/** Closes all tabs of the file in this column. A column without a tab goes away. */
export function closeTab(uri: vscode.Uri, column = 1): void {
  const group = groups.find(({ viewColumn }) => viewColumn === column);
  const closed = (group?.tabs ?? []).filter(
    ({ input }) =>
      (input instanceof TabInputText || input instanceof TabInputCustom) &&
      input.uri.toString() === uri.toString(),
  );
  if (group === undefined || closed.length === 0) {
    throw new Error('This tab is not open.');
  }
  group.tabs = group.tabs.filter((tab) => !closed.includes(tab));
  tabEvents.tabs.fire({ opened: [], closed, changed: [] });
  if (group.tabs.length === 0) {
    groups.splice(groups.indexOf(group), 1);
    tabEvents.groups.fire({ opened: [], closed: [group], changed: [] });
  }
}

/** An empty state of the workspace. */
export function memento(): vscode.Memento {
  const values = new Map<string, unknown>();
  return {
    keys: () => [...values.keys()],
    get: (key: string) => values.get(key),
    update: (key: string, value: unknown) => {
      values.set(key, value);
      return Promise.resolve();
    },
  } as vscode.Memento;
}

/** Removes all tabs, listeners and settings, and resets the VS Code below. */
export function resetTabs(): void {
  resetHost();
  resetUi();
  groups.length = 0;
  settings.clear();
  settingUpdates.length = 0;
  for (const event of Object.values(tabEvents)) {
    event.dispose();
  }
}

export function fakeVscode(): Record<string, unknown> {
  const base = boardUiVscode() as {
    window: { tabGroups: object };
    workspace: object;
  } & Record<string, unknown>;
  Object.assign(base.window.tabGroups, {
    all: groups,
    onDidChangeTabs: tabEvents.tabs.event,
    onDidChangeTabGroups: tabEvents.groups.event,
  });
  Object.assign(base.workspace, {
    onDidRenameFiles: tabEvents.renamed.event,
    onDidChangeConfiguration: tabEvents.settings.event,
    getConfiguration: (section: string) => ({
      get: (key: string, fallback: unknown) => settings.get(`${section}.${key}`) ?? fallback,
      update: (key: string, value: unknown, target: unknown) => {
        settingUpdates.push([`${section}.${key}`, value, target]);
        return Promise.resolve();
      },
    }),
  });
  return { ...base, TabInputTextDiff, ConfigurationTarget: { Global: 1 } };
}
