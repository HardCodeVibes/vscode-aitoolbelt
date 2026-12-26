// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fake VS Code of the boards, with the window parts that the editor and the commands use.

import { vi } from 'vitest';

import type { FakeUri } from './fakeUri';
import { fakeVscode as boardVscode } from './boardVscode';
import { FakeEmitter, host as progress } from './progressVscode';

export class TabInputText {
  constructor(readonly uri: FakeUri) {}
}

export class TabInputCustom {
  constructor(
    readonly uri: FakeUri,
    readonly viewType: string,
  ) {}
}

export const ui = {
  quickPick: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  openDialog: vi.fn<(...args: unknown[]) => Promise<FakeUri[] | undefined>>(),
  inputBox: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  trust: new FakeEmitter(),
  folders: new FakeEmitter(),
};

export function resetUi(): void {
  ui.trust.dispose();
  ui.folders.dispose();
  ui.quickPick.mockReset().mockResolvedValue(undefined);
  ui.openDialog.mockReset().mockResolvedValue(undefined);
  ui.inputBox.mockReset().mockResolvedValue(undefined);
}

export function fakeVscode(): Record<string, unknown> {
  const base = boardVscode() as { window: object; workspace: object } & Record<string, unknown>;
  // Not a copy: the getters of "workspace" must stay getters.
  Object.assign(base.workspace, {
    createFileSystemWatcher: () => ({
      onDidCreate: progress.watcher.event,
      onDidChange: progress.watcher.event,
      onDidDelete: progress.watcher.event,
      dispose: () => undefined,
    }),
    onDidGrantWorkspaceTrust: ui.trust.event,
    onDidChangeWorkspaceFolders: ui.folders.event,
  });
  Object.assign(base.window, {
    tabGroups: {
      get activeTabGroup() {
        return { activeTab: { input: progress.activeInput }, viewColumn: 1 };
      },
    },
    registerCustomEditorProvider: (id: string, provider: unknown) => {
      progress.providers.set(id, provider);
      return { dispose: () => undefined };
    },
    showInformationMessage: (...args: unknown[]) => progress.message('info', ...args),
    showWarningMessage: (...args: unknown[]) => progress.message('warning', ...args),
    showErrorMessage: (...args: unknown[]) => progress.message('error', ...args),
    showQuickPick: ui.quickPick,
    showOpenDialog: ui.openDialog,
    showInputBox: ui.inputBox,
  });
  return { ...base, TabInputText, TabInputCustom };
}
