// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// A small VS Code for the tests of the progress and handover features. Files are real files.

import * as nodeFs from 'node:fs/promises';
import * as nodePath from 'node:path';

import { vi } from 'vitest';

import { FakeUri } from './fakeUri';

type Listener = (value: unknown) => void;

export class FakeEmitter {
  private readonly listeners = new Set<Listener>();
  readonly event = (listener: Listener): { dispose: () => void } => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };
  /** The number of listeners. */
  get count(): number {
    return this.listeners.size;
  }
  fire(value?: unknown): void {
    [...this.listeners].forEach((listener) => {
      listener(value);
    });
  }
  dispose(): void {
    this.listeners.clear();
  }
}

export interface FakeStatusBarItem {
  text: string;
  command: unknown;
  visible: boolean;
  show: () => void;
  hide: () => void;
  dispose: () => void;
}

export const host = {
  trusted: true,
  folders: [] as { uri: FakeUri; name: string }[],
  workspaceFile: undefined as FakeUri | undefined,
  focus: new FakeEmitter(),
  watcher: new FakeEmitter(),
  changeDocument: new FakeEmitter(),
  activeInput: undefined as unknown,
  statusItems: [] as FakeStatusBarItem[],
  providers: new Map<string, unknown>(),
  executeCommand: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  openExternal: vi.fn<(url: unknown) => Promise<boolean>>(),
  message: vi.fn<(kind: string, ...args: unknown[]) => Promise<unknown>>(),
};

export function resetHost(): void {
  host.trusted = true;
  host.folders = [];
  host.workspaceFile = undefined;
  host.activeInput = undefined;
  host.statusItems = [];
  host.providers.clear();
  host.focus.dispose();
  host.watcher.dispose();
  host.changeDocument.dispose();
  host.executeCommand.mockReset().mockResolvedValue(undefined);
  host.openExternal.mockReset().mockResolvedValue(true);
  host.message.mockReset().mockResolvedValue(undefined);
}

const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };

class TabInputTerminal {
  readonly kind = 'terminal';
}

export function fakeVscode(): Record<string, unknown> {
  const disposable = { dispose: (): void => undefined };
  return {
    FileType,
    ViewColumn: { Active: -1, Beside: -2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    Uri: FakeUri,
    EventEmitter: FakeEmitter,
    TabInputTerminal,
    RelativePattern: class {
      constructor(
        readonly base: FakeUri,
        readonly pattern: string,
      ) {}
    },
    ThemeColor: class {
      constructor(readonly id: string) {}
    },
    Disposable: { from: () => disposable },
    l10n: {
      t: (text: string, ...args: unknown[]) =>
        text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)])),
    },
    env: { language: 'en', openExternal: host.openExternal },
    commands: { executeCommand: host.executeCommand },
    workspace: {
      get isTrusted() {
        return host.trusted;
      },
      get workspaceFolders() {
        return host.folders;
      },
      get workspaceFile() {
        return host.workspaceFile;
      },
      createFileSystemWatcher: () => ({
        onDidCreate: host.watcher.event,
        onDidChange: host.watcher.event,
        onDidDelete: host.watcher.event,
        dispose: () => undefined,
      }),
      onDidChangeTextDocument: host.changeDocument.event,
      onDidChangeWorkspaceFolders: () => disposable,
      fs: {
        stat: async (uri: FakeUri) => {
          const link = (await nodeFs.lstat(uri.fsPath)).isSymbolicLink();
          const stat = await nodeFs.stat(uri.fsPath).catch(() => undefined);
          const type = stat?.isDirectory() === true ? FileType.Directory : FileType.File;
          return {
            type: link ? type | FileType.SymbolicLink : type,
            size: stat?.size ?? 0,
            mtime: stat?.mtimeMs ?? 0,
          };
        },
        readFile: (uri: FakeUri) => nodeFs.readFile(uri.fsPath),
        writeFile: (uri: FakeUri, data: Uint8Array) => nodeFs.writeFile(uri.fsPath, data),
        createDirectory: (uri: FakeUri) => nodeFs.mkdir(uri.fsPath, { recursive: true }),
        delete: (uri: FakeUri) => nodeFs.rm(uri.fsPath),
        readDirectory: async (uri: FakeUri) =>
          (await nodeFs.readdir(uri.fsPath, { withFileTypes: true })).map((entry) => [
            entry.name,
            entry.isDirectory() ? FileType.Directory : FileType.File,
          ]),
        rename: async (from: FakeUri, to: FakeUri, options?: { overwrite?: boolean }) => {
          const exists = await nodeFs.lstat(to.fsPath).then(
            () => true,
            () => false,
          );
          if (exists && options?.overwrite !== true) {
            throw new Error('FileExists');
          }
          await nodeFs.rename(from.fsPath, to.fsPath);
        },
      },
    },
    window: {
      tabGroups: {
        get activeTabGroup() {
          return { activeTab: { input: host.activeInput }, viewColumn: 1 };
        },
      },
      onDidChangeWindowState: host.focus.event,
      createStatusBarItem: () => {
        const item: FakeStatusBarItem = {
          text: '',
          command: undefined,
          visible: false,
          show: () => {
            item.visible = true;
          },
          hide: () => {
            item.visible = false;
          },
          dispose: () => undefined,
        };
        host.statusItems.push(item);
        return item;
      },
      registerWebviewViewProvider: (id: string, provider: unknown) => {
        host.providers.set(id, provider);
        return disposable;
      },
      registerCustomEditorProvider: (id: string, provider: unknown) => {
        host.providers.set(id, provider);
        return disposable;
      },
      showWarningMessage: (...args: unknown[]) => host.message('warning', ...args),
      showErrorMessage: (...args: unknown[]) => host.message('error', ...args),
      showInformationMessage: (...args: unknown[]) => host.message('info', ...args),
    },
  };
}

/** A folder as URI, for paths of the test. */
export const uriOf = (...parts: string[]): FakeUri => FakeUri.file(nodePath.join(...parts));
