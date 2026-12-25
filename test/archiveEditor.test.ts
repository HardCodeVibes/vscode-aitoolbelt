// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The provider with a small VS Code. It counts edits and save points like
// MainThreadCustomEditorModel in the source of VS Code, because our dirty state depends on it.

import { chmod, mkdir, readFile, rm, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import process from 'node:process';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

type Listener = (value: unknown) => void;
type Answer = string | undefined;

const mocks = vi.hoisted(() => ({
  providers: new Map<string, unknown>(),
  watchers: [] as { base: string; fire: (file: string) => void }[],
  trustListeners: [] as (() => void)[],
  willRename: [] as ((event: unknown) => void)[],
  didRename: [] as ((event: unknown) => void)[],
  didDelete: [] as ((event: unknown) => void)[],
  saveUri: undefined as ((uri: unknown) => Promise<unknown>) | undefined,
  openWith: undefined as ((uri: unknown, viewType: string) => Promise<void>) | undefined,
  state: { trusted: true, autoSave: 'off', focused: true },
  commands: [] as unknown[][],
  onCommand: undefined as (() => void) | undefined,
  message: vi.fn<(kind: string, text: string, ...more: unknown[]) => Promise<string | undefined>>(),
  openDialog: vi.fn<() => Promise<unknown>>(),
  inputBox: vi.fn<() => Promise<string | undefined>>(),
  reports: [] as string[],
}));

vi.mock('vscode', async () => {
  const { FakeUri } = await import('./helpers/fakeUri.js');
  const nodeFs = await import('node:fs/promises');
  class Disposable {
    constructor(readonly dispose: () => void) {}
  }
  class EventEmitter {
    private readonly listeners: Listener[] = [];
    readonly event = (listener: Listener): Disposable => {
      this.listeners.push(listener);
      return new Disposable(() => undefined);
    };
    fire(value: unknown): void {
      this.listeners.forEach((listener) => {
        listener(value);
      });
    }
  }
  const collect =
    (listeners: ((event: unknown) => void)[]) =>
    (listener: (event: unknown) => void): Disposable => {
      listeners.push(listener);
      return new Disposable(() => undefined);
    };
  const message =
    (kind: string) =>
    (text: string, ...more: unknown[]): Promise<Answer> =>
      mocks.message(kind, text, ...more);
  return {
    ...{ Uri: FakeUri, Disposable, EventEmitter },
    CancellationError: class extends Error {},
    RelativePattern: class {
      constructor(
        readonly base: FakeUri,
        readonly pattern: string,
      ) {}
    },
    ProgressLocation: { Notification: 15 },
    l10n: {
      t: (text: string, ...args: unknown[]) =>
        text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)])),
    },
    env: { language: 'en', remoteName: undefined },
    commands: {
      executeCommand: (...args: unknown[]) => {
        mocks.commands.push(args);
        if (args[0] === 'vscode.openWith') {
          return mocks.openWith?.(args[1], String(args[2])) ?? Promise.resolve();
        }
        mocks.onCommand?.();
        return Promise.resolve();
      },
    },
    workspace: {
      get isTrusted() {
        return mocks.state.trusted;
      },
      onDidGrantWorkspaceTrust: (listener: () => void) => {
        mocks.trustListeners.push(listener);
        return new Disposable(() => undefined);
      },
      save: (uri: unknown) => mocks.saveUri?.(uri) ?? Promise.resolve(undefined),
      onWillRenameFiles: collect(mocks.willRename),
      onDidRenameFiles: collect(mocks.didRename),
      onDidDeleteFiles: collect(mocks.didDelete),
      getConfiguration: () => ({ get: () => mocks.state.autoSave }),
      openTextDocument: ({ content }: { content: string }) => {
        mocks.reports.push(content);
        return Promise.resolve({});
      },
      createFileSystemWatcher: ({ base }: { base: FakeUri }) => {
        const listeners: Listener[] = [];
        const event = (listener: Listener): Disposable => {
          listeners.push(listener);
          return new Disposable(() => undefined);
        };
        mocks.watchers.push({
          base: base.fsPath,
          fire: (file) => {
            listeners[0]?.(FakeUri.file(file));
          },
        });
        const dispose = (): void => undefined;
        return { onDidChange: event, onDidCreate: event, onDidDelete: event, dispose };
      },
      fs: { copy: (from: FakeUri, to: FakeUri) => nodeFs.copyFile(from.fsPath, to.fsPath) },
    },
    window: {
      registerCustomEditorProvider: (viewType: string, provider: unknown) => {
        mocks.providers.set(viewType, provider);
        return new Disposable(() => undefined);
      },
      get state() {
        return { focused: mocks.state.focused };
      },
      showWarningMessage: message('warning'),
      showErrorMessage: message('error'),
      showInformationMessage: message('info'),
      showOpenDialog: mocks.openDialog,
      showInputBox: mocks.inputBox,
      showTextDocument: () => Promise.resolve({}),
      withProgress: (_options: unknown, task: (...args: unknown[]) => unknown) =>
        task({ report: () => undefined }, { onCancellationRequested: () => undefined }),
    },
  };
});
vi.mock('../src/archives/engine/client', async (original) => ({
  ...(await original<object>()),
  createEngine: () => testEngine,
}));

import * as vscode from 'vscode';

import { type ArchiveRegistry, registerArchiveEditor } from '../src/archives/archiveEditor';
import { addJob } from '../src/archives/commands';
import type { ArchiveView, ReadyArchiveView } from '../src/archives/protocol';
import { openArchive } from '../src/archives/reader';
import type { FakeUri } from './helpers/fakeUri';
import { tempDir, testEngine } from './helpers/sevenZip';

interface Edit {
  undo?: () => Promise<void>;
  redo?: () => Promise<void>;
  label?: string;
  document: vscode.CustomDocument;
}
type Provider = vscode.CustomEditorProvider & {
  onDidChangeCustomDocument: (listener: (event: Edit) => void) => vscode.Disposable;
};

const token = {
  isCancellationRequested: false,
  onCancellationRequested: () => ({ dispose: () => undefined }),
} as unknown as vscode.CancellationToken;

/** One tab, with the dirty state of VS Code. */
class HostTab {
  readonly views: ArchiveView[] = [];
  edits: Edit[] = [];
  index = -1;
  savePoint = -1;
  isContentChanged = false;
  backup: vscode.CustomDocumentBackup | undefined;
  isActive = true;
  isClosed = false;
  private send: Listener = () => undefined;
  private readonly panelListeners: (() => void)[] = [];

  private constructor(
    readonly provider: Provider,
    readonly document: vscode.CustomDocument,
    private fromBackup: boolean,
  ) {}

  /** The tabs that the extension opened itself. */
  static readonly shown: HostTab[] = [];

  static readonly all: HostTab[] = [];

  static async open(file: vscode.Uri, backupId?: string): Promise<HostTab> {
    const provider = mocks.providers.get('aitoolbelt.archive') as Provider;
    const context = { backupId, untitledDocumentData: undefined };
    const document = await provider.openCustomDocument(file, context, token);
    const tab = new HostTab(provider, document, backupId !== undefined);
    provider.onDidChangeCustomDocument((event) => {
      if (event.document === document) {
        tab.onEdit(event);
      }
    });
    HostTab.all.push(tab);
    let page = '';
    const panel = {
      visible: true,
      get active() {
        return tab.isActive;
      },
      webview: {
        get html() {
          return page;
        },
        set html(value: string) {
          // A new page loads, and says when it is ready.
          if (page !== '') {
            setTimeout(() => {
              tab.post({ type: 'ready' });
            }, 1);
          }
          page = value;
        },
        cspSource: 'src',
        asWebviewUri: (uri: unknown) => uri,
        postMessage: ({ view }: { view: ArchiveView }) => {
          tab.views.push(view);
          return Promise.resolve(true);
        },
        onDidReceiveMessage: (listener: Listener) => {
          tab.send = listener;
          return { dispose: () => undefined };
        },
      },
      onDidChangeViewState: () => ({ dispose: () => undefined }),
      onDidDispose: (listener: () => void) => {
        tab.panelListeners.push(listener);
        return { dispose: () => undefined };
      },
    };
    await provider.resolveCustomEditor(document, panel as unknown as vscode.WebviewPanel, token);
    tab.post({ type: 'ready' });
    return tab;
  }

  private onEdit(event: Edit): void {
    if (event.undo === undefined) {
      this.isContentChanged = true;
      return;
    }
    this.index += 1;
    this.edits = [...this.edits.slice(0, this.index), event];
  }

  get isDirty(): boolean {
    if (this.isContentChanged) {
      return true;
    }
    return this.edits.length > 0 ? this.savePoint !== this.index : this.fromBackup;
  }

  private settle(): void {
    this.isContentChanged = false;
    this.fromBackup = false;
  }

  post(message: unknown): void {
    this.send(message);
  }

  get view(): ArchiveView | undefined {
    return this.views.at(-1);
  }

  async ready(check: (view: ReadyArchiveView) => boolean = () => true): Promise<ReadyArchiveView> {
    return vi.waitFor(() => {
      const { view } = this;
      if (view?.kind !== 'ready' || !check(view)) {
        throw new Error('Not yet: ' + JSON.stringify(view));
      }
      return view;
    }, 5000);
  }

  async write(): Promise<void> {
    await this.ready();
    this.post({ type: 'setWrite', write: true });
    await this.ready((view) => view.write);
  }

  async remove(...paths: string[]): Promise<void> {
    const before = this.edits.length;
    const { index } = this;
    this.post({ type: 'delete', paths });
    await vi.waitFor(() => {
      expect(this.index).toBe(index + 1);
    });
    expect(this.edits.length).toBeGreaterThanOrEqual(Math.min(before, index + 2));
  }

  async undo(): Promise<void> {
    const edit = this.edits[this.index];
    this.index -= 1;
    await edit?.undo?.();
  }

  async save(): Promise<void> {
    await this.provider.saveCustomDocument(this.document, token);
    this.savePoint = this.index;
    this.settle();
  }

  async hotExit(): Promise<string> {
    const context = { destination: vscode.Uri.file('/not-used') };
    this.backup = await this.provider.backupCustomDocument(this.document, context, token);
    return this.backup.id;
  }

  /** VS Code does this in a rename or delete, and does not tell the extension. */
  softRevert(): void {
    this.index = this.savePoint;
    this.edits = this.edits.slice(0, this.index + 1);
    this.settle();
  }

  close(): void {
    this.isClosed = true;
    this.panelListeners.forEach((listener) => {
      listener();
    });
    this.document.dispose();
  }

  async revertFile(): Promise<void> {
    this.softRevert();
    await this.provider.revertCustomDocument(this.document, token);
  }

  /** "Don't Save". VS Code does not wait for the revert. */
  async discard(): Promise<void> {
    const reverting = this.revertFile();
    this.close();
    await reverting;
  }
}

let registry: ArchiveRegistry;
let storage: string;

async function start(): Promise<void> {
  const context = {
    extensionUri: vscode.Uri.file('/ext'),
    globalStorageUri: vscode.Uri.file(storage),
    subscriptions: [],
  };
  registry = registerArchiveEditor(context as unknown as vscode.ExtensionContext);
  const started = registry;
  onTestFinished(() => started.shutdown());
  await Promise.resolve();
}

async function pack(name: string, texts: Record<string, string>, password = ''): Promise<string> {
  const file = path.join(await tempDir(), name);
  const copies = await tempDir();
  const items = await Promise.all(
    Object.entries(texts).map(async ([entry, text], index) => {
      const copy = path.join(copies, String(index));
      await writeFile(copy, text);
      return { path: entry, copy };
    }),
  );
  expect((await testEngine(addJob(file, 'zip', items, password, true))).code).toBe(0);
  return file;
}

async function namesIn(file: string): Promise<string[]> {
  const options = { file, workDir: await tempDir(), password: '' };
  return (await openArchive(testEngine, options)).entries.map((entry) => entry.path).sort();
}

const open = (file: string, backupId?: string): Promise<HostTab> =>
  HostTab.open(vscode.Uri.file(file), backupId);

const listStorage = (name: string): Promise<string[]> =>
  readdir(path.join(storage, name)).catch(() => []);

const messages = (): string[] => mocks.message.mock.calls.map(([, text]) => text);

const names = (view: ReadyArchiveView): string[] => view.rows.map((row) => row.path);

type RenameOrder =
  'new tab, old tab, event' | 'old tab, new tab, event' | 'event, old tab, new tab';
const RENAME_ORDERS: RenameOrder[] = [
  ...(['new tab, old tab, event', 'old tab, new tab, event'] as const),
  'event, old tab, new tab',
];

/** Before the rename: the event, the backup, and the silent revert of a changed tab. */
async function beginRename(tabs: HostTab[], from: string, to: string): Promise<unknown> {
  const files = [{ oldUri: vscode.Uri.file(from), newUri: vscode.Uri.file(to) }];
  const waits: unknown[] = [];
  const waitUntil = (wait: unknown): void => {
    waits.push(wait);
  };
  mocks.willRename.forEach((listener) => {
    listener({ files, waitUntil });
  });
  await Promise.all(waits);
  for (const tab of tabs.filter((found) => found.isDirty)) {
    await tab.hotExit();
    tab.softRevert();
  }
  return { files };
}

/** Like WorkingCopyFileService.move and EditorService.handleMovedFile. from and to can be folders. */
async function renameInVsCode(
  tab: HostTab,
  folders: [string, string],
  file: string,
  order: RenameOrder,
): Promise<HostTab> {
  const [found] = await renameTabs([[tab, file]], folders, order);
  if (found === undefined) {
    throw new Error('There is no new tab.');
  }
  return found;
}

/** tabs: each tab with its new path. */
async function renameTabs(
  tabs: [HostTab, string][],
  [from, to]: [string, string],
  order: RenameOrder,
): Promise<HostTab[]> {
  const event = await beginRename(
    tabs.map(([tab]) => tab),
    from,
    to,
  );
  await rename(from, to);
  const found: HostTab[] = [];
  for (const step of order.split(', ')) {
    if (step === 'old tab') {
      tabs.forEach(([tab]) => {
        tab.close();
      });
    } else if (step === 'new tab') {
      for (const [, file] of tabs) {
        // There is no backup ID: VS Code does not find the backup of the old tab.
        found.push(await open(file));
      }
    } else {
      mocks.didRename.forEach((listener) => {
        listener(event);
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    // VS Code never closes the document of an old tab that is marked as changed again.
    expect(tabs.some(([tab]) => tab.isDirty)).toBe(false);
  }
  return found;
}

beforeEach(async () => {
  mocks.willRename.length = 0;
  mocks.didRename.length = 0;
  mocks.didDelete.length = 0;
  HostTab.shown.length = 0;
  HostTab.all.length = 0;
  mocks.saveUri = async (uri) => {
    const found = HostTab.all.find(
      (tab) => !tab.isClosed && tab.document.uri.toString() === (uri as vscode.Uri).toString(),
    );
    await found?.save();
    return found === undefined ? undefined : uri;
  };
  mocks.openWith = async (uri) => {
    HostTab.shown.push(await HostTab.open(uri as vscode.Uri));
  };
  mocks.providers.clear();
  mocks.watchers.length = 0;
  mocks.commands.length = 0;
  mocks.reports.length = 0;
  mocks.trustListeners.length = 0;
  mocks.onCommand = undefined;
  mocks.state = { trusted: true, autoSave: 'off', focused: true };
  mocks.message.mockReset().mockResolvedValue(undefined);
  mocks.openDialog.mockReset().mockResolvedValue(undefined);
  mocks.inputBox.mockReset().mockResolvedValue(undefined);
  storage = await tempDir();
  await start();
});

describe('the view', () => {
  it('shows folders, and answers every search with its text', async () => {
    const tab = await open(await pack('a.zip', { 'd/a.txt': 'a', b: 'b' }));
    expect(names(await tab.ready())).toEqual(['d', 'b']);
    tab.post({ type: 'search', text: 'A.t' });
    expect(tab.view).toMatchObject({ search: 'A.t' });
    expect(names(await tab.ready())).toEqual(['d/a.txt']);
    tab.post({ type: 'openFolder', path: 'd' });
    expect(tab.view).toMatchObject({ search: '', folder: 'd' });
    const count = tab.views.length;
    tab.post({ type: 'nonsense' });
    expect(tab.views).toHaveLength(count);
  });

  it('refuses Write in an untrusted workspace until the user trusts it', async () => {
    mocks.state.trusted = false;
    const tab = await open(await pack('a.zip', { a: 'a' }));
    expect((await tab.ready()).readOnlyReason).toBe('untrusted');
    tab.post({ type: 'setWrite', write: true });
    expect(mocks.message).toHaveBeenCalledTimes(1);
    expect(tab.view).toMatchObject({ write: false });
    mocks.state.trusted = true;
    mocks.trustListeners.forEach((listener) => {
      listener();
    });
    expect(await tab.ready()).not.toHaveProperty('readOnlyReason');
    await tab.write();
  });

  it('asks before Write with auto save, and keeps Write while there are changes', async () => {
    mocks.state.autoSave = 'afterDelay';
    const tab = await open(await pack('a.zip', { a: 'a', b: 'b' }));
    await tab.ready();
    tab.post({ type: 'setWrite', write: true });
    await vi.waitFor(() => {
      expect(mocks.message).toHaveBeenCalledTimes(1);
    });
    expect(tab.view).toMatchObject({ write: false });
    mocks.message.mockResolvedValue('Write Anyway');
    await tab.write();
    await tab.remove('a');
    tab.post({ type: 'setWrite', write: false });
    await vi.waitFor(() => {
      expect(messages()).toContain('Save or discard your changes first.');
    });
    expect(tab.view).toMatchObject({ write: true });
  });
});

describe('unsaved changes', () => {
  it('saves, and removes the backup', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await open(file);
    await tab.write();
    await tab.remove('a');
    expect(tab.isDirty).toBe(true);
    await tab.hotExit();
    expect(await listStorage('archive-backups')).toHaveLength(1);
    await tab.save();
    expect(tab.isDirty).toBe(false);
    expect(await namesIn(file)).toEqual(['b']);
    await vi.waitFor(async () => {
      expect(await listStorage('archive-backups')).toHaveLength(0);
    });
  });

  it('never looks saved while there are changes: save, undo, new edit', async () => {
    const tab = await open(await pack('a.zip', { a: 'a', b: 'b', c: 'c' }));
    await tab.write();
    await tab.remove('a');
    await tab.save();
    await tab.undo();
    expect(tab.isDirty).toBe(true);
    await tab.remove('b');
    // By its own count, VS Code is at the save point here.
    expect(tab.index).toBe(tab.savePoint);
    expect(tab.isDirty).toBe(true);
    await tab.save();
    expect(tab.isDirty).toBe(false);
  });

  it('gives a change that waits for a save only after VS Code knows the save', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await open(file);
    await tab.write();
    await tab.remove('a');
    let isKnown = false;
    let isEarly = false;
    tab.provider.onDidChangeCustomDocument(() => {
      isEarly ||= !isKnown;
    });
    mocks.onCommand = () => {
      isKnown = tab.savePoint === 0;
    };
    const saving = tab.save();
    const removing = tab.remove('b');
    await Promise.all([saving, removing]);
    expect(isEarly).toBe(false);
    expect(tab.isDirty).toBe(true);
    expect(await namesIn(file)).toEqual(['b']);
  });

  it('shows an undo while a save runs as a change', async () => {
    const tab = await open(await pack('a.zip', { a: 'a', b: 'b' }));
    await tab.write();
    await tab.remove('a');
    await Promise.all([tab.save(), tab.undo()]);
    await tab.ready((view) => view.changeCount === 1);
    expect(tab.isDirty).toBe(true);
  });

  it('shares one document between two tabs of the same file', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const link = path.join(await tempDir(), 'link.zip');
    await symlink(file, link);
    const [first, second] = [await open(file), await open(link)];
    expect(await registry.get(vscode.Uri.file(link))).toBe(registry.find(vscode.Uri.file(file)));
    await first.write();
    await second.remove('a');
    expect(names(await first.ready())).toHaveLength(2);
    expect([first.isDirty, second.isDirty]).toEqual([false, true]);
    // The other tab must take over the unsaved changes.
    second.document.dispose();
    expect(first.isDirty).toBe(true);
    await first.save();
    expect(await namesIn(file)).toEqual(['b']);
  });

  it('drops the changes and the work folder after "Don\'t Save"', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await open(file);
    await tab.write();
    await tab.remove('a');
    await tab.hotExit();
    await tab.discard();
    await vi.waitFor(async () => {
      expect(await listStorage('archives')).toEqual([]);
      expect(await listStorage('archive-backups')).toEqual([]);
    });
    expect(registry.find(vscode.Uri.file(file))).toBeUndefined();
    expect(await namesIn(file)).toEqual(['a', 'b']);
  });

  it('gives a short text when a save fails', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await open(file);
    await tab.write();
    await tab.remove('a');
    await rename(file, file + '.old');
    await expect(tab.save()).rejects.toThrow('does not exist');
    expect(tab.isDirty).toBe(true);
  });
});

describe('hot exit', () => {
  it('keeps changes over a restart, also when VS Code closes the documents', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const source = path.join(await tempDir(), 'new.txt');
    await writeFile(source, 'new');
    const tab = await open(file);
    await tab.write();
    mocks.openDialog.mockResolvedValue([vscode.Uri.file(source)]);
    tab.post({ type: 'addFiles' });
    const added = await tab.ready((view) => view.changeCount === 1);
    expect(added.select).toEqual({ id: 1, paths: ['new.txt'] });
    const id = await tab.hotExit();
    const ending = registry.shutdown();
    tab.backup?.delete();
    tab.document.dispose();
    await ending;

    await start();
    const restored = await open(file, id);
    expect((await restored.ready()).changeCount).toBe(1);
    expect(restored.isDirty).toBe(true);
    // An edit and its undo: VS Code would think that nothing is left.
    await restored.remove('a');
    await restored.undo();
    expect(restored.isDirty).toBe(true);
    await restored.save();
    expect(await namesIn(file)).toEqual(['a', 'b', 'new.txt']);
  });

  it('says when the changes do not fit anymore, and keeps the copied files', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await open(file);
    await tab.write();
    await tab.remove('a');
    const id = await tab.hotExit();
    await registry.shutdown();
    const [kept] = await listStorage('archives');
    await writeFile(file, await readFile(await pack('b.zip', { other: 'x' })));

    await start();
    const restored = await open(file, id);
    expect((await restored.ready()).note).toContain('do not fit');
    await vi.waitFor(() => {
      expect(messages().join()).toContain(kept);
    });
    expect(restored.isDirty).toBe(true);
    await restored.discard();
    await registry.shutdown();
    expect(await listStorage('archives')).toContain(kept);
  });
});

describe('rename and delete in VS Code', () => {
  /** An archive with one deleted and one added file. */
  async function changedTab(file: string): Promise<HostTab> {
    const source = path.join(await tempDir(), 'new.txt');
    await writeFile(source, 'new');
    const tab = await open(file);
    await tab.write();
    await tab.remove('a');
    mocks.openDialog.mockResolvedValue([vscode.Uri.file(source)]);
    tab.post({ type: 'addFiles' });
    await tab.ready((view) => view.changeCount === 2);
    return tab;
  }

  it.each(RENAME_ORDERS)('keeps the changes after a rename: %s', async (order) => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const old = await changedTab(file);
    const renamed = path.join(path.dirname(file), 'b.zip');
    const tab = await renameInVsCode(old, [file, renamed], renamed, order);
    const view = await tab.ready((found) => found.changeCount === 2);
    expect(view).toMatchObject({ write: true, fileName: 'b.zip' });
    expect(tab.isDirty).toBe(true);
    // The work folder of the old document must still be there.
    await tab.save();
    expect(tab.isDirty).toBe(false);
    expect(await namesIn(renamed)).toEqual(['b', 'new.txt']);
    expect(registry.find(vscode.Uri.file(file))).toBeUndefined();
    expect(HostTab.shown).toEqual([]);
    tab.close();
    await vi.waitFor(async () => {
      expect(await listStorage('archives')).toEqual([]);
      expect(await listStorage('archive-backups')).toEqual([]);
    });
  });

  it('keeps the changes and the password when a parent folder gets a new name', async () => {
    const file = await pack('a.zip', { a: 'secret', b: 'b' }, 'geheim');
    const root = path.dirname(file);
    await mkdir(path.join(root, 'one', 'two'), { recursive: true });
    const inside = path.join(root, 'one', 'two', 'a.zip');
    await rename(file, inside);
    const old = await open(inside);
    await old.write();
    expect(await registry.find(vscode.Uri.file(inside))?.unlock('geheim')).toBe(true);
    await old.remove('b');
    const folders: [string, string] = [path.join(root, 'one'), path.join(root, 'new')];
    const renamed = path.join(root, 'new', 'two', 'a.zip');
    const tab = await renameInVsCode(old, folders, renamed, 'old tab, new tab, event');
    await tab.ready((view) => view.changeCount === 1);
    expect(tab.isDirty).toBe(true);
    const content = await registry.find(vscode.Uri.file(renamed))?.readContent('a');
    expect(Buffer.from(content ?? []).toString()).toBe('secret');
  });

  it.each(RENAME_ORDERS)('keeps the changes when a symbolic link is renamed: %s', async (order) => {
    // The real file stays the same, so the new tab must not get the old document.
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const link = path.join(await tempDir(), 'link.zip');
    await symlink(file, link);
    const old = await changedTab(link);
    const renamed = path.join(path.dirname(link), 'new.zip');
    const tab = await renameInVsCode(old, [link, renamed], renamed, order);
    await tab.ready((view) => view.changeCount === 2 && view.fileName === 'new.zip');
    expect(tab.isDirty).toBe(true);
    await tab.save();
    expect(await namesIn(file)).toEqual(['b', 'new.txt']);
  });

  it.each([
    ...RENAME_ORDERS.map((order) => ['the file', order] as const),
    ...RENAME_ORDERS.map((order) => ['its folder', order] as const),
    ['the file below a linked folder', 'old tab, new tab, event'] as const,
  ])(
    'keeps the changes when another program wrote the file before: %s, %s',
    async (what, order) => {
      const root = path.dirname(await pack('unused.zip', { x: 'x' }));
      await mkdir(path.join(root, 'one'));
      await symlink('one', path.join(root, 'alias'));
      const shown = path.join(root, what === 'the file below a linked folder' ? 'alias' : 'one');
      const file = path.join(shown, 'a.zip');
      await rename(await pack('a.zip', { a: 'a', b: 'b' }), file);
      const old = await changedTab(file);
      // Another program: other content, and another size.
      const outside = { a: 'a', b: 'b', outside: 'a longer text from another program' };
      await writeFile(file, await readFile(await pack('b.zip', outside)));
      const isFolder = what === 'its folder';
      const renamed = isFolder ? path.join(root, 'two', 'a.zip') : path.join(shown, 'b.zip');
      const paths: [string, string] = isFolder ? [shown, path.join(root, 'two')] : [file, renamed];
      const tab = await renameInVsCode(old, paths, renamed, order);

      const view = await tab.ready((found) => found.changeCount === 2 && found.note !== undefined);
      expect(view.note).toContain('Another program changed this file');
      expect(tab.isDirty).toBe(true);
      expect(registry.find(vscode.Uri.file(file))).toBeUndefined();
      mocks.message.mockResolvedValue('Save Anyway');
      await tab.save();
      expect(messages().join()).toContain('Another program changed the file');
      expect(await namesIn(renamed)).toEqual(['b', 'new.txt', 'outside']);
      // Longer than the time after which changes without a tab get one.
      await new Promise((resolve) => setTimeout(resolve, 2300));
      expect(HostTab.shown).toEqual([]);
    },
    15_000,
  );

  it('keeps the mode of an archive without changes', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const old = await open(file);
    await old.write();
    const renamed = path.join(path.dirname(file), 'b.zip');
    const tab = await renameInVsCode(old, [file, renamed], renamed, 'old tab, new tab, event');
    await tab.ready((view) => view.write);
    expect(tab.isDirty).toBe(false);
  });

  it('marks the tab as changed again after a failed rename', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await changedTab(file);
    await beginRename([tab], file, path.join(path.dirname(file), 'b.zip'));
    expect(tab.isDirty).toBe(false);
    await vi.waitFor(
      () => {
        expect(tab.isDirty).toBe(true);
      },
      { timeout: 8000, interval: 100 },
    );
    await tab.save();
    expect(await namesIn(file)).toEqual(['b', 'new.txt']);
  }, 12_000);

  it('keeps the changes in the tab after a rename outside of VS Code', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await changedTab(file);
    await rename(file, file + '.old');
    mocks.watchers.forEach((watcher) => {
      watcher.fire(file);
    });
    expect((await tab.ready((view) => view.note !== undefined)).note).toContain('deleted or moved');
    expect(tab.isDirty).toBe(true);
    await rename(file + '.old', file);
    await tab.save();
    expect(await namesIn(file)).toEqual(['b', 'new.txt']);
  });

  it('opens the tab again when it closes with changes and without a question', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await changedTab(file);
    tab.softRevert();
    tab.close();
    await vi.waitFor(
      () => {
        expect(HostTab.shown[0]?.isDirty).toBe(true);
      },
      { timeout: 5000, interval: 50 },
    );
    await HostTab.shown[0]?.save();
    expect(await namesIn(file)).toEqual(['b', 'new.txt']);
  });

  it('does not open the tab again after a delete in VS Code', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await changedTab(file);
    tab.softRevert();
    tab.close();
    expect(registry.find(vscode.Uri.file(file))).toBeDefined();
    mocks.didDelete.forEach((listener) => {
      listener({ files: [vscode.Uri.file(path.dirname(file))] });
    });
    expect(registry.find(vscode.Uri.file(file))).toBeUndefined();
    await vi.waitFor(async () => {
      expect(await listStorage('archives')).toEqual([]);
    });
  });
});

describe('two tabs of one archive', () => {
  async function twoTabs(): Promise<{ file: string; first: HostTab; second: HostTab }> {
    const file = await pack('a.zip', { a: 'a', b: 'b', c: 'c' });
    const link = path.join(await tempDir(), 'link.zip');
    await symlink(file, link);
    const [first, second] = [await open(file), await open(link)];
    await first.write();
    await first.remove('a');
    return { file, first, second };
  }

  it('keeps the changes for the other tab when the user does not choose', async () => {
    const { file, first, second } = await twoTabs();
    await first.hotExit();
    await first.discard();
    expect(messages()).toHaveLength(1);
    expect(second.isDirty).toBe(true);
    expect((await second.ready()).changeCount).toBe(1);
    await second.save();
    expect(second.isDirty).toBe(false);
    expect(await namesIn(file)).toEqual(['b', 'c']);
  });

  it('stays correct when both tabs stay open', async () => {
    const { file, first, second } = await twoTabs();
    await first.revertFile();
    expect([first.isDirty, second.isDirty]).toEqual([false, true]);
    await first.remove('b');
    await first.save();
    expect(await namesIn(file)).toEqual(['c']);
  });

  it('discards the changes in all tabs', async () => {
    const { file, first, second } = await twoTabs();
    mocks.message.mockResolvedValue('Discard in All Tabs');
    await first.discard();
    expect((await second.ready()).changeCount).toBe(0);
    expect(second.isDirty).toBe(false);
    expect(await namesIn(file)).toEqual(['a', 'b', 'c']);
  });
});

describe('rename and delete with two tabs of one archive', () => {
  const uri = (file: string): vscode.Uri => vscode.Uri.file(file);

  interface Two {
    root: string;
    file: string;
    link: string;
    fileTab: HostTab;
    linkTab: HostTab;
  }

  /** <root>/one/a.zip and <root>/one/link.zip. target: what the link holds. */
  async function twoTabs(target?: string): Promise<Two> {
    const file = await pack('a.zip', { a: 'a', b: 'b', c: 'c' });
    const root = path.dirname(file);
    await mkdir(path.join(root, 'one'));
    const inside = path.join(root, 'one', 'a.zip');
    await rename(file, inside);
    const link = path.join(root, 'one', 'link.zip');
    await symlink(target ?? inside, link);
    const [fileTab, linkTab] = [await open(inside), await open(link)];
    await fileTab.ready();
    await linkTab.ready();
    return { root, file: inside, link, fileTab, linkTab };
  }

  const errorOf = (tab: HostTab): Promise<string> =>
    vi.waitFor(() => {
      const { view } = tab;
      if (view?.kind !== 'error') {
        throw new Error('No error: ' + JSON.stringify(view));
      }
      return view.message;
    }, 5000);

  it.each(RENAME_ORDERS)(
    'keeps the file tab correct after the link is renamed: %s',
    async (order) => {
      const { file, link, fileTab, linkTab } = await twoTabs();
      const document = registry.find(uri(file));
      const renamed = path.join(path.dirname(link), 'new.zip');
      const [newTab] = await renameTabs([[linkTab, renamed]], [link, renamed], order);
      expect(registry.find(uri(file))).toBe(document);
      expect(registry.find(uri(renamed))).toBe(document);
      expect(registry.find(uri(link))).toBeUndefined();
      await fileTab.write();
      await fileTab.remove('a');
      await fileTab.save();
      await fileTab.undo();
      await fileTab.remove('b');
      // The step of the first report: VS Code closed this tab without a question.
      expect(fileTab.isDirty).toBe(true);
      expect((await newTab?.ready((view) => view.changeCount === 2))?.write).toBe(true);
      await fileTab.save();
      expect(await namesIn(file)).toEqual(['a', 'c']);
      // The other tab still works too.
      await newTab?.remove('a');
      await newTab?.save();
      expect(await namesIn(file)).toEqual(['c']);
    },
  );

  it('marks the file tab when the changes came from the renamed link tab', async () => {
    const { file, link, fileTab, linkTab } = await twoTabs();
    await linkTab.write();
    await linkTab.remove('a');
    expect(fileTab.isDirty).toBe(false);
    const renamed = path.join(path.dirname(link), 'new.zip');
    await renameTabs([[linkTab, renamed]], [link, renamed], 'event, old tab, new tab');
    expect(fileTab.isDirty).toBe(true);
    await fileTab.save();
    expect(await namesIn(file)).toEqual(['b', 'c']);
  });

  it.each(RENAME_ORDERS)(
    'shows an error in the link tab when its file is renamed: %s',
    async (order) => {
      const { file, link, fileTab, linkTab } = await twoTabs();
      const document = registry.find(uri(file));
      await linkTab.write();
      await linkTab.remove('a');
      await fileTab.remove('b');
      const renamed = path.join(path.dirname(file), 'new.zip');
      const [newTab] = await renameTabs([[fileTab, renamed]], [file, renamed], order);
      expect((await newTab?.ready())?.changeCount).toBe(2);
      expect(newTab?.isDirty).toBe(true);
      expect(registry.find(uri(renamed))).toBe(document);

      expect(await errorOf(linkTab)).toBe('The file or its folder does not exist.');
      await vi.waitFor(() => {
        expect(linkTab.isDirty).toBe(false);
      });
      expect(registry.find(uri(link))).not.toBe(document);
      expect(registry.find(uri(link))?.hasUnsavedChanges).toBe(false);
      // An old undo step of this tab must not change the archive of the other tab.
      await linkTab.undo();
      expect(document?.model?.changeCount()).toBe(2);
      await newTab?.save();
      expect(await namesIn(renamed)).toEqual(['c']);

      // The link leads to the file again: one document for both.
      await rm(link);
      await symlink(renamed, link);
      linkTab.post({ type: 'retry' });
      expect(names(await linkTab.ready())).toEqual(['c']);
      expect(registry.find(uri(link))).toBe(document);
    },
  );

  it.each(RENAME_ORDERS)(
    'follows both when their folder is renamed: %s',
    async (order) => {
      // The first link is relative, so it still leads to the file.
      for (const isRelative of [true, false]) {
        const { root, fileTab, linkTab } = await twoTabs(isRelative ? 'a.zip' : undefined);
        await fileTab.write();
        await fileTab.remove('a');
        const [file, link] = [path.join(root, 'two', 'a.zip'), path.join(root, 'two', 'link.zip')];
        const [newFileTab, newLinkTab] = await renameTabs(
          [
            [fileTab, file],
            [linkTab, link],
          ],
          [path.join(root, 'one'), path.join(root, 'two')],
          order,
        );
        if (newFileTab === undefined || newLinkTab === undefined) {
          throw new Error('A tab is missing.');
        }
        expect((await newFileTab.ready()).changeCount).toBe(1);
        const document = registry.find(uri(file));
        if (isRelative) {
          expect((await newLinkTab.ready()).changeCount).toBe(1);
          expect(registry.find(uri(link))).toBe(document);
          expect(newFileTab.isDirty || newLinkTab.isDirty).toBe(true);
        } else {
          await errorOf(newLinkTab);
          expect(newFileTab.isDirty).toBe(true);
          expect(newLinkTab.isDirty).toBe(false);
        }
        await newFileTab.save();
        expect(await namesIn(file)).toEqual(['b', 'c']);
      }
    },
    15_000,
  );

  it('does not use old undo steps when the link leads to another archive now', async () => {
    const { file, link, fileTab, linkTab } = await twoTabs();
    const document = registry.find(uri(file));
    await linkTab.write();
    await linkTab.remove('a');
    // The mark cannot be removed here, so VS Code keeps the undo steps.
    mocks.saveUri = undefined;
    const renamed = path.join(path.dirname(file), 'new.zip');
    await renameTabs([[fileTab, renamed]], [file, renamed], 'event, old tab, new tab');
    await errorOf(linkTab);
    await rm(link);
    await symlink(await pack('b.zip', { other: 'x' }), link);
    linkTab.post({ type: 'retry' });
    expect(names(await linkTab.ready())).toEqual(['other']);
    await linkTab.undo();
    expect(messages().join()).toContain('cannot be undone');
    expect(document?.model?.changeCount()).toBe(1);
  });

  it('keeps one document when the other tab still leads to the file', async () => {
    const { root, file, fileTab, linkTab } = await twoTabs();
    const document = registry.find(uri(file));
    // A folder that is a link itself. Its rename does not move the file.
    await symlink(path.join(root, 'one'), path.join(root, 'alias'));
    const aliasTab = await open(path.join(root, 'alias', 'a.zip'));
    await aliasTab.write();
    await aliasTab.remove('a');
    const renamed = path.join(root, 'other', 'a.zip');
    const folders: [string, string] = [path.join(root, 'alias'), path.join(root, 'other')];
    const newTab = await renameInVsCode(aliasTab, folders, renamed, 'old tab, new tab, event');
    expect(registry.find(uri(renamed))).toBe(document);
    expect(registry.find(uri(file))).toBe(document);
    expect((await linkTab.ready()).changeCount).toBe(1);
    expect(fileTab.isDirty || linkTab.isDirty || newTab.isDirty).toBe(true);
  });

  // Windows has no such rights for a folder.
  it.runIf(process.platform !== 'win32')(
    'keeps the changes when no new work folder can be made',
    async () => {
      const { file, fileTab, linkTab } = await twoTabs();
      await fileTab.write();
      await fileTab.remove('a');
      const renamed = path.join(path.dirname(file), 'new.zip');
      const folder = path.join(storage, 'archives');
      await chmod(folder, 0o500);
      onTestFinished(() => chmod(folder, 0o700));
      const order = 'old tab, new tab, event';
      const [newTab] = await renameTabs([[fileTab, renamed]], [file, renamed], order);
      expect((await newTab?.ready())?.changeCount).toBe(1);
      // The link tab cannot get a document, so it stays at the changes.
      expect((await linkTab.ready()).changeCount).toBe(1);
      await newTab?.save();
      expect(await namesIn(renamed)).toEqual(['b', 'c']);
    },
  );

  it('gives the changes to the open archive that is replaced', async () => {
    const { root, file, fileTab, linkTab } = await twoTabs();
    const target = path.join(root, 'b.zip');
    await writeFile(target, await readFile(await pack('b.zip', { other: 'x' })));
    const targetTab = await open(target);
    await targetTab.write();
    await targetTab.remove('other');
    await fileTab.write();
    await fileTab.remove('a');
    const event = await beginRename([fileTab, targetTab], file, target);
    await rename(file, target);
    fileTab.close();
    mocks.didRename.forEach((listener) => {
      listener(event);
    });
    const view = await targetTab.ready((found) => found.fileCount === 2);
    expect(names(view)).toContain('b');
    await vi.waitFor(() => {
      expect(targetTab.isDirty).toBe(true);
    });
    await errorOf(linkTab);
    await targetTab.save();
    expect(await namesIn(target)).toEqual(['b', 'c']);
  });

  it('keeps the file tab correct after a delete of the link', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const link = path.join(path.dirname(file), 'link.zip');
    await symlink(file, link);
    // The document knows the archive by the link, because this tab came first.
    const [linkTab, fileTab] = [await open(link), await open(file)];
    await linkTab.write();
    await linkTab.remove('a');
    linkTab.softRevert();
    await rm(link);
    linkTab.close();
    mocks.didDelete.forEach((listener) => {
      listener({ files: [uri(link)] });
    });
    expect(fileTab.isDirty).toBe(true);
    await vi.waitFor(() => {
      expect(registry.find(uri(file))?.file).toBe(file);
    });
    await fileTab.save();
    expect(await namesIn(file)).toEqual(['b']);
    expect(registry.find(uri(link))).toBeUndefined();
  });
});

describe('auto save', () => {
  const questions = (): number =>
    messages().filter((text) => text.includes('Auto save is on')).length;

  async function changed(): Promise<{ file: string; tab: HostTab }> {
    const file = await pack('a.zip', { a: 'a', b: 'b', c: 'c' });
    const tab = await open(file);
    await tab.write();
    await tab.remove('a');
    return { file, tab };
  }

  it('asks when the user turned it on later, and again only after a new change', async () => {
    const { file, tab } = await changed();
    mocks.state.autoSave = 'onFocusChange';
    tab.isActive = false;
    await expect(tab.save()).rejects.toBeInstanceOf(vscode.CancellationError);
    await expect(tab.save()).rejects.toBeInstanceOf(vscode.CancellationError);
    expect(questions()).toBe(1);
    expect(tab.isDirty).toBe(true);
    expect(await namesIn(file)).toEqual(['a', 'b', 'c']);
    await tab.remove('b');
    await expect(tab.save()).rejects.toBeInstanceOf(vscode.CancellationError);
    expect(questions()).toBe(2);
    // The user is in the tab, so this is a save by hand.
    tab.isActive = true;
    mocks.message.mockResolvedValue('Write Anyway');
    await tab.save();
    expect(questions()).toBe(3);
    expect(await namesIn(file)).toEqual(['c']);
    await tab.undo();
    await tab.save();
    expect(questions()).toBe(3);
  });

  it('says that a refused save did nothing, and offers to save', async () => {
    const { file, tab } = await changed();
    mocks.state.autoSave = 'onFocusChange';
    tab.isActive = false;
    await expect(tab.save()).rejects.toBeInstanceOf(vscode.CancellationError);
    const hints = (): unknown[][] =>
      mocks.message.mock.calls.filter(([, text]) => text.includes('was not saved'));
    expect(hints()).toHaveLength(0);
    let answer: (button: string) => void = () => undefined;
    mocks.message.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    // For example "Save All" from another tab.
    await expect(tab.save()).rejects.toBeInstanceOf(vscode.CancellationError);
    await expect(tab.save()).rejects.toBeInstanceOf(vscode.CancellationError);
    // Not modal, and only one at a time.
    expect(hints()).toEqual([['warning', expect.stringContaining('a.zip'), 'Save...']]);
    expect(questions()).toBe(1);
    mocks.message.mockResolvedValue('Write Anyway');
    answer('Save...');
    await vi.waitFor(() => {
      expect(tab.isDirty).toBe(false);
    });
    expect(questions()).toBe(2);
    expect(await namesIn(file)).toEqual(['b', 'c']);
  });

  it('asks after a restart', async () => {
    const { file, tab } = await changed();
    const id = await tab.hotExit();
    await registry.shutdown();
    await start();
    mocks.state.autoSave = 'afterDelay';
    const restored = await open(file, id);
    await restored.ready();
    await expect(restored.save()).rejects.toBeInstanceOf(vscode.CancellationError);
    expect(await namesIn(file)).toEqual(['a', 'b', 'c']);
    mocks.message.mockResolvedValue('Write Anyway');
    await Promise.all([restored.save(), restored.save()]);
    expect(questions()).toBe(2);
    expect(await namesIn(file)).toEqual(['b', 'c']);
  });
});

describe('extract', () => {
  it('asks for the password of encrypted files, and shows the result', async () => {
    const file = await pack('a.zip', { 'd/a.txt': 'text' }, 'geheim');
    const target = await tempDir();
    const tab = await open(file);
    await tab.ready();
    mocks.openDialog.mockResolvedValue([vscode.Uri.file(target)]);
    mocks.inputBox.mockResolvedValueOnce('wrong').mockResolvedValueOnce('geheim');
    tab.post({ type: 'extract', paths: [] });
    await vi.waitFor(() => {
      expect(messages()).toContain('Extracted 1 file.');
    });
    expect(await readFile(path.join(target, 'd', 'a.txt'), 'utf8')).toBe('text');
    expect(messages().join()).not.toContain('geheim');
  });

  it('asks for existing files, and lists the skipped ones', async () => {
    const target = await tempDir();
    await writeFile(path.join(target, 'a.txt'), 'old');
    const tab = await open(await pack('a.zip', { 'd/a.txt': 'text', 'd/b.txt': 'b' }));
    await tab.ready();
    tab.post({ type: 'openFolder', path: 'd' });
    mocks.openDialog.mockResolvedValue([vscode.Uri.file(target)]);
    mocks.message.mockResolvedValueOnce('Skip Existing').mockResolvedValueOnce('Show Skipped');
    tab.post({ type: 'extract', paths: ['d/a.txt', 'd/b.txt'] });
    await vi.waitFor(() => {
      expect(mocks.reports).toHaveLength(1);
    });
    expect(mocks.reports[0]).toContain('a.txt');
    expect(await readFile(path.join(target, 'a.txt'), 'utf8')).toBe('old');
    expect((await readdir(target)).sort()).toEqual(['a.txt', 'b.txt']);
  });
});

describe('other cases', () => {
  it('reads the file again when another program changed it', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const tab = await open(file);
    await tab.ready();
    await writeFile(file, await readFile(await pack('b.zip', { other: 'x', more: 'y' })));
    mocks.watchers.forEach((watcher) => {
      watcher.fire(file);
    });
    expect(names(await tab.ready((view) => view.fileCount === 2))).toEqual(['more', 'other']);
  });

  it('opens a file of another file system as a read-only copy', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const tab = await HostTab.open(vscode.Uri.file(file).with({ scheme: 'memfs' }));
    const view = await tab.ready();
    expect(view).toMatchObject({ readOnlyReason: 'nested', fileName: 'a.zip' });
    const copy = path.join(await tempDir(), 'copy.zip');
    await tab.provider.saveCustomDocumentAs(tab.document, vscode.Uri.file(copy), token);
    expect(await readFile(copy)).toEqual(await readFile(file));
  });

  it('closes a document that has no tab', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const uri = vscode.Uri.file(await pack('a.zip', { a: 'a' }));
    const document = await registry.get(uri);
    expect(registry.find(uri)).toBe(document);
    vi.advanceTimersByTime(61_000);
    expect(registry.find(uri)).toBeUndefined();
    expect(await registry.get(uri)).not.toBe(document);
  });

  it('keeps a document while a file tab has unsaved text, and shows its change in a tab', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const uri = vscode.Uri.file(file);
    const tab = await open(file);
    await tab.write();
    let unsaved = ['a'];
    registry.unsavedTabs = (archive) => (archive.toString() === uri.toString() ? unsaved : []);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const document = registry.find(uri);
    tab.close();
    vi.advanceTimersByTime(200_000);
    expect(registry.find(uri)).toBe(document);
    await document?.writeContent('a', Buffer.from('changed'));
    unsaved = [];
    vi.advanceTimersByTime(1);
    vi.useRealTimers();
    await vi.waitFor(() => {
      expect(HostTab.shown).toHaveLength(1);
    });
    const shown = HostTab.shown[0];
    expect(shown?.isDirty).toBe(true);
    await shown?.save();
    expect(await namesIn(file)).toEqual(['a', 'b']);
    const saved = await registry.get(uri);
    expect(Buffer.from(await saved.readContent('a')).toString()).toBe('changed');
  });

  it('does not close a document with changes and without a tab', async () => {
    const uri = vscode.Uri.file(await pack('a.zip', { a: 'a', b: 'b' }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mocks.openWith = () => Promise.reject(new Error('No tab.'));
    const document = await registry.get(uri);
    expect(document.setWrite(true)).toBe(true);
    await document.change('Delete', (model) => model.remove(['a']));
    vi.advanceTimersByTime(200_000);
    expect(registry.find(uri)).toBe(document);
    expect(document.hasUnsavedChanges).toBe(true);
  });
});
