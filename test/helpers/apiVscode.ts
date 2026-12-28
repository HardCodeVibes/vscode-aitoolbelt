// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fake VS Code of the API client: the one of the prompt form, with clipboard, save dialog and text editors.

import { vi } from 'vitest';

import { host, openDocument } from './boardVscode';
import type { FakeUri } from './fakeUri';
import { FakeEmitter } from './progressVscode';
import { fakeVscode as promptVscode } from './promptVscode';

export const api = {
  clipboard: vi.fn<(text: string) => Promise<void>>(),
  saveDialog: vi.fn<(options: { defaultUri?: FakeUri }) => Promise<FakeUri | undefined>>(),
  untitled: vi.fn<(options: { content: string; language: string }) => void>(),
  activeEditor: undefined as { document: unknown } | undefined,
  activeEditorChanged: new FakeEmitter(),
  foldersChanged: new FakeEmitter(),
  settingsChanged: new FakeEmitter(),
};

export function resetApi(): void {
  api.clipboard.mockReset().mockResolvedValue(undefined);
  api.saveDialog.mockReset().mockResolvedValue(undefined);
  api.untitled.mockReset();
  api.activeEditor = undefined;
  api.activeEditorChanged.dispose();
  api.foldersChanged.dispose();
  api.settingsChanged.dispose();
}

export function fakeVscode(): Record<string, unknown> {
  const base = promptVscode() as { window: object; workspace: object; env: object };
  // Not copies: the getters must stay getters.
  Object.defineProperty(base.window, 'activeTextEditor', { get: () => api.activeEditor });
  Object.assign(base.window, {
    onDidChangeActiveTextEditor: api.activeEditorChanged.event,
    showSaveDialog: api.saveDialog,
    showTextDocument: () => Promise.resolve(undefined),
  });
  Object.assign(base.workspace, {
    onDidChangeWorkspaceFolders: api.foldersChanged.event,
    onDidChangeConfiguration: api.settingsChanged.event,
    createFileSystemWatcher: () => {
      const listeners: { dispose: () => void }[] = [];
      const on = (listener: (value: unknown) => void): { dispose: () => void } => {
        const added = host.progress.watcher.event(listener);
        listeners.push(added);
        return added;
      };
      const dispose = (): void => {
        listeners.forEach((listener) => {
          listener.dispose();
        });
      };
      return { onDidCreate: on, onDidChange: on, onDidDelete: on, dispose };
    },
    openTextDocument: (target: FakeUri | { content: string; language: string }) => {
      if ('content' in target) {
        api.untitled(target);
        return Promise.resolve({});
      }
      return openDocument(target);
    },
  });
  return { ...base, env: { ...base.env, clipboard: { writeText: api.clipboard } } };
}

export { host };
