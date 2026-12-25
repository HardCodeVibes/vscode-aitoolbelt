// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The file system for files in archives, with the real registry and a small VS Code.

import { copyFile, rename, stat as statFile, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import { gzipSync } from 'node:zlib';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

type Listener = (value: unknown) => void;
interface FakeTab {
  input: unknown;
  isDirty: boolean;
}

const mocks = vi.hoisted(() => {
  const files: { provider?: unknown; options?: unknown } = {};
  return {
    editors: new Map<string, unknown>(),
    files,
    willRename: [] as Listener[],
    didRename: [] as Listener[],
    trustListeners: [] as Listener[],
    tabListeners: [] as Listener[],
    tabs: [] as { input: unknown; isDirty: boolean }[],
    isTrusted: true,
    opened: [] as unknown[],
    shown: [] as unknown[],
    /** What VS Code does with "vscode.openWith". */
    openWith: undefined as ((uri: unknown) => Promise<void>) | undefined,
    /** Runs for each other command. */
    onCommand: undefined as (() => void) | undefined,
    /** Every address that the extension reads. */
    touched: [] as string[],
    workspaceFolder: '',
    status: [] as string[],
    message:
      vi.fn<(kind: string, text: string, ...more: unknown[]) => Promise<string | undefined>>(),
    inputBox: vi.fn<() => Promise<string | undefined>>(),
  };
});

vi.mock('vscode', async () => {
  const { FakeUri } = await import('./helpers/fakeUri.js');
  const nodeFs = await import('node:fs/promises');
  class Disposable {
    constructor(readonly dispose: () => void) {}
  }
  class EventEmitter {
    private readonly listeners = new Set<Listener>();
    readonly event = (listener: Listener): Disposable => {
      this.listeners.add(listener);
      return new Disposable(() => this.listeners.delete(listener));
    };
    fire(value: unknown): void {
      this.listeners.forEach((listener) => {
        listener(value);
      });
    }
  }
  class FileSystemError extends Error {
    constructor(
      message: unknown,
      readonly code: string,
    ) {
      super(String(message));
    }
  }
  const errors = Object.fromEntries(
    [
      ...['FileNotFound', 'FileExists', 'FileNotADirectory', 'FileIsADirectory'],
      ...['NoPermissions', 'Unavailable'],
    ].map((code) => [code, (message: unknown) => new FileSystemError(message, code)]),
  );
  class TabInput {
    constructor(readonly uri: unknown) {}
  }
  class TabInputDiff {
    constructor(
      readonly original: unknown,
      readonly modified: unknown,
    ) {}
  }
  const collect =
    (listeners: Listener[]) =>
    (listener: Listener): Disposable => {
      listeners.push(listener);
      return new Disposable(() => undefined);
    };
  const message =
    (kind: string) =>
    (text: string, ...more: unknown[]): Promise<string | undefined> =>
      mocks.message(kind, text, ...more);
  type Uri = InstanceType<typeof FakeUri>;
  interface Provider {
    stat: (uri: Uri) => Promise<unknown>;
    readFile: (uri: Uri) => Promise<Uint8Array>;
  }
  const event = (): Disposable => new Disposable(() => undefined);
  return {
    ...{ Uri: FakeUri, Disposable, EventEmitter },
    FileSystemError: Object.assign(FileSystemError, errors),
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
    FilePermission: { Readonly: 1 },
    TabInputText: class extends TabInput {},
    TabInputCustom: class extends TabInput {},
    TabInputNotebook: class extends TabInput {},
    TabInputTextDiff: class extends TabInputDiff {},
    TabInputNotebookDiff: class extends TabInputDiff {},
    CancellationError: class extends Error {},
    RelativePattern: class {
      readonly isFake = true;
    },
    ProgressLocation: { Notification: 15 },
    l10n: {
      t: (text: string, ...args: unknown[]) =>
        text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)])),
    },
    env: { language: 'en', remoteName: undefined },
    commands: {
      executeCommand: (command: string, uri: unknown) => {
        if (command === 'vscode.open') {
          mocks.opened.push(uri);
        } else if (command === 'vscode.openWith') {
          mocks.shown.push(uri);
          return mocks.openWith?.(uri) ?? Promise.resolve();
        } else {
          mocks.onCommand?.();
        }
        return Promise.resolve();
      },
    },
    workspace: {
      get isTrusted() {
        return mocks.isTrusted;
      },
      onDidGrantWorkspaceTrust: collect(mocks.trustListeners),
      onWillRenameFiles: collect(mocks.willRename),
      onDidRenameFiles: collect(mocks.didRename),
      onDidDeleteFiles: event,
      save: () => Promise.resolve(undefined),
      getConfiguration: () => ({ get: () => 'off' }),
      getWorkspaceFolder: (uri: Uri) =>
        mocks.workspaceFolder !== '' && uri.toString().startsWith(mocks.workspaceFolder + '/')
          ? {}
          : undefined,
      createFileSystemWatcher: () => ({
        ...{ onDidChange: event, onDidCreate: event, onDidDelete: event },
        dispose: () => undefined,
      }),
      registerFileSystemProvider: (_scheme: string, provider: unknown, options: unknown) => {
        mocks.files.provider = provider;
        mocks.files.options = options;
        return new Disposable(() => undefined);
      },
      fs: {
        stat: async (uri: Uri) => {
          mocks.touched.push(uri.toString());
          if (uri.scheme === 'aitoolbelt-archive') {
            return (mocks.files.provider as Provider).stat(uri);
          }
          const stats = await nodeFs.stat(uri.fsPath);
          return { type: stats.isFile() ? 1 : stats.isDirectory() ? 2 : 0 };
        },
        copy: async (from: Uri, to: Uri) => {
          mocks.touched.push(from.toString());
          const { readFile } =
            from.scheme === 'aitoolbelt-archive'
              ? (mocks.files.provider as Provider)
              : { readFile: ({ fsPath }: Uri) => nodeFs.readFile(fsPath) };
          await nodeFs.writeFile(to.fsPath, await readFile.call(mocks.files.provider, from));
        },
      },
    },
    window: {
      registerCustomEditorProvider: (viewType: string, provider: unknown) => {
        mocks.editors.set(viewType, provider);
        return new Disposable(() => undefined);
      },
      tabGroups: {
        get all() {
          return [{ tabs: mocks.tabs }];
        },
        onDidChangeTabs: collect(mocks.tabListeners),
      },
      state: { focused: true },
      showWarningMessage: message('warning'),
      showErrorMessage: message('error'),
      showInformationMessage: message('info'),
      showInputBox: mocks.inputBox,
      setStatusBarMessage: (text: string) => {
        mocks.status.push(text);
        return new Disposable(() => undefined);
      },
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
import { registerArchiveFileSystem } from '../src/archives/archiveFileSystem';
import { archiveId, entryAddress } from '../src/archives/archiveUri';
import { addJob } from '../src/archives/commands';
import type { ArchiveView, ReadyArchiveView } from '../src/archives/protocol';
import type { WorkQueue } from '../src/archives/workQueue';
import { type TarEntry, buildTar, tempDir, testEngine } from './helpers/sevenZip';

const { Changed, Created, Deleted } = vscode.FileChangeType;
const { File, Directory, SymbolicLink } = vscode.FileType;
const WRITE = { create: true, overwrite: true };

let registry: ArchiveRegistry;
let files: vscode.FileSystemProvider;
let storage: string;
let events: [string, vscode.FileChangeType][];

/** Like the start of VS Code. */
function start(): void {
  const context = {
    extensionUri: vscode.Uri.file('/ext'),
    globalStorageUri: vscode.Uri.file(storage),
    subscriptions: [],
  } as unknown as vscode.ExtensionContext;
  for (const listeners of [mocks.willRename, mocks.didRename, mocks.trustListeners]) {
    listeners.length = 0;
  }
  mocks.tabListeners.length = 0;
  registry = registerArchiveEditor(context);
  registerArchiveFileSystem(context, registry);
  files = mocks.files.provider as vscode.FileSystemProvider;
  events = [];
  files.onDidChangeFile((changes) => {
    events.push(
      ...changes.map(({ uri, type }): [string, vscode.FileChangeType] => [uri.toString(), type]),
    );
  });
  const started = registry;
  onTestFinished(() => started.shutdown());
}

async function pack(
  name: string,
  texts: Record<string, string | Uint8Array>,
  password = '',
  hideNames = false,
): Promise<string> {
  const file = path.join(await tempDir(), name);
  const copies = await tempDir();
  const items = await Promise.all(
    Object.entries(texts).map(async ([entry, text], index) => {
      const copy = path.join(copies, String(index));
      await writeFile(copy, text);
      return { path: entry, copy };
    }),
  );
  const type = name.endsWith('.7z') ? '7z' : 'zip';
  expect((await testEngine(addJob(file, type, items, password, true, hideNames))).code).toBe(0);
  return file;
}

async function packTar(entries: TarEntry[]): Promise<string> {
  const file = path.join(await tempDir(), 'a.tar');
  await writeFile(file, buildTar(entries));
  return file;
}

function uriOf(archive: string | vscode.Uri, entry: string): vscode.Uri {
  const address = entryAddress(entry);
  if (address === undefined) {
    throw new Error('No address: ' + entry);
  }
  const uri = typeof archive === 'string' ? vscode.Uri.file(archive) : archive;
  return vscode.Uri.from({
    ...{ scheme: 'aitoolbelt-archive', authority: archiveId(uri.toString()) },
    ...address,
  });
}

const read = async (uri: vscode.Uri): Promise<string> =>
  Buffer.from(await files.readFile(uri)).toString();

const save = async (uri: vscode.Uri, text: string): Promise<void> => {
  await files.writeFile(uri, Buffer.from(text), WRITE);
};

async function errorOf(work: unknown): Promise<{ code: string; message: string }> {
  try {
    await work;
  } catch (error) {
    return error as { code: string; message: string };
  }
  throw new Error('No error.');
}

const codeOf = async (work: unknown): Promise<string> => (await errorOf(work)).code;

const messages = (): string[] => mocks.message.mock.calls.map(([, text]) => text);

/** A file tab. Without a value for isDirty it is saved. */
function fileTab(uri: vscode.Uri, isDirty = false): FakeTab {
  const tab = { input: new vscode.TabInputText(uri), isDirty };
  mocks.tabs.push(tab);
  return tab;
}

function tabsChanged(): void {
  mocks.tabListeners.forEach((listener) => {
    listener({});
  });
}

interface Edit {
  document: vscode.CustomDocument;
  label?: string;
  undo?: () => Promise<void>;
}

/** The tab of an archive. */
class ArchiveTab {
  /** The tabs that the extension opened itself. */
  static readonly shown: ArchiveTab[] = [];

  readonly edits: Edit[] = [];
  readonly views: ArchiveView[] = [];
  private send: Listener = () => undefined;
  private onClose: (() => void)[] = [];
  private constructor(readonly document: vscode.CustomDocument) {}

  static async open(uri: vscode.Uri, backupId?: string): Promise<ArchiveTab> {
    const provider = mocks.editors.get('aitoolbelt.archive') as vscode.CustomEditorProvider;
    const token = {} as vscode.CancellationToken;
    const document = await provider.openCustomDocument(
      uri,
      { backupId, untitledDocumentData: undefined },
      token,
    );
    const tab = new ArchiveTab(document);
    provider.onDidChangeCustomDocument((event) => {
      if (event.document === document) {
        tab.edits.push(event);
      }
    });
    const nothing = { dispose: () => undefined };
    const panel = {
      ...{ visible: true, active: true },
      webview: {
        ...{ html: '', cspSource: 'src', asWebviewUri: (value: unknown) => value },
        postMessage: ({ view }: { view: ArchiveView }) => {
          tab.views.push(view);
          return Promise.resolve(true);
        },
        onDidReceiveMessage: (listener: Listener) => {
          tab.send = listener;
          return nothing;
        },
      },
      onDidChangeViewState: () => nothing,
      onDidDispose: (listener: () => void) => {
        tab.onClose.push(listener);
        return nothing;
      },
    };
    await provider.resolveCustomEditor(document, panel as unknown as vscode.WebviewPanel, token);
    tab.post({ type: 'ready' });
    return tab;
  }

  post(message: unknown): void {
    this.send(message);
  }

  async ready(check: (view: ReadyArchiveView) => boolean = () => true): Promise<ReadyArchiveView> {
    return vi.waitFor(() => {
      const view = this.views.at(-1);
      if (view?.kind !== 'ready' || !check(view)) {
        throw new Error('Not yet: ' + JSON.stringify(view));
      }
      return view;
    }, 5000);
  }

  close(): void {
    this.onClose.forEach((listener) => {
      listener();
    });
    this.document.dispose();
  }
}

async function openWrite(file: string): Promise<ArchiveTab> {
  const tab = await ArchiveTab.open(vscode.Uri.file(file));
  await tab.ready();
  tab.post({ type: 'setWrite', write: true });
  await tab.ready((view) => view.write);
  return tab;
}

const markOf = (view: ReadyArchiveView, entry: string): string | undefined =>
  view.rows.find((row) => row.path === entry)?.mark;

function useFakeTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/** A rename in the Explorer. */
async function renameFile(from: string, to: string, server = ''): Promise<void> {
  const event = {
    files: [
      {
        oldUri: vscode.Uri.file(from).with({ authority: server }),
        newUri: vscode.Uri.file(to).with({ authority: server }),
      },
    ],
  };
  const waits: unknown[] = [];
  const waitUntil = (wait: unknown): void => {
    waits.push(wait);
  };
  mocks.willRename.forEach((listener) => {
    listener({ ...event, waitUntil });
  });
  await Promise.all(waits);
  await rename(from, to);
  mocks.didRename.forEach((listener) => {
    listener(event);
  });
}

/** For an archive that is open. VS Code opens the archive tab again when it was there. */
async function renameArchive(from: string, to: string, archive = to): Promise<void> {
  await renameFile(from, to);
  await vi.waitFor(() => {
    expect(registry.find(vscode.Uri.file(archive))).toBeDefined();
    expect(registry.currentUri(vscode.Uri.file(from)).toString()).toBe(
      vscode.Uri.file(archive).toString(),
    );
  });
}

beforeEach(async () => {
  mocks.editors.clear();
  mocks.tabs.length = 0;
  mocks.opened.length = 0;
  mocks.shown.length = 0;
  ArchiveTab.shown.length = 0;
  mocks.openWith = async (uri) => {
    ArchiveTab.shown.push(await ArchiveTab.open(uri as vscode.Uri));
  };
  mocks.onCommand = undefined;
  mocks.touched.length = 0;
  mocks.workspaceFolder = '';
  mocks.status.length = 0;
  mocks.isTrusted = true;
  mocks.message.mockReset().mockResolvedValue(undefined);
  mocks.inputBox.mockReset().mockResolvedValue(undefined);
  storage = await tempDir();
  start();
});

describe('reading', () => {
  it('lists folders without folder entries', async () => {
    const file = await pack('a.zip', { 'src/lib/main.ts': 'main', 'readme.md': 'r' });
    expect(await files.readDirectory(uriOf(file, ''))).toEqual(
      expect.arrayContaining([
        ['src', Directory],
        ['readme.md', File],
      ]),
    );
    expect(await files.readDirectory(uriOf(file, 'src'))).toEqual([['lib', Directory]]);
    expect(await files.stat(uriOf(file, 'src'))).toMatchObject({ type: Directory });
    expect(await read(uriOf(file, 'src/lib/main.ts'))).toBe('main');
    expect(mocks.files.options).toEqual({ isCaseSensitive: true });
  });

  it('gives size and time', async () => {
    const file = await packTar([{ name: 'a.txt', text: 'hello' }]);
    expect(await files.stat(uriOf(file, 'a.txt'))).toEqual({
      ...{ type: File, size: 5, ctime: 1_700_000_000_000, mtime: 1_700_000_000_000 },
      permissions: vscode.FilePermission.Readonly,
    });
  });

  it('gives the right error for each case', async () => {
    const file = await pack('a.zip', { 'src/a.ts': 'a' });
    expect(await codeOf(files.stat(uriOf(file, 'src/b.ts')))).toBe('FileNotFound');
    expect(await codeOf(files.stat(uriOf(file, 'src/A.ts')))).toBe('FileNotFound');
    expect(await codeOf(files.readFile(uriOf(file, 'b')))).toBe('FileNotFound');
    expect(await codeOf(files.readFile(uriOf(file, 'src')))).toBe('FileIsADirectory');
    expect(await codeOf(files.readDirectory(uriOf(file, 'src/a.ts')))).toBe('FileNotADirectory');
    expect(await codeOf(files.readDirectory(uriOf(file, 'b')))).toBe('FileNotFound');
  });

  it('refuses addresses that lead to no archive', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const missing = await errorOf(files.stat(uriOf(file + '.gone', 'a')));
    expect(missing.code).toBe('Unavailable');
    expect(missing.message).toContain('a.zip.gone');
    expect(await codeOf(files.stat(uriOf(path.dirname(file), 'a')))).toBe('Unavailable');
    // On Windows, only a path with a drive can be an archive.
    const device = process.platform === 'win32' ? 'FileNotFound' : 'Unavailable';
    expect(await codeOf(files.stat(uriOf('/dev/zero', 'a')))).toBe(device);
    const text = path.join(await tempDir(), 'text.zip');
    await writeFile(text, 'no archive');
    expect(await codeOf(files.stat(uriOf(text, 'a')))).toBe('Unavailable');
    const good = uriOf(file, 'a');
    for (const uri of [
      good.with({ authority: 'zz' }),
      good.with({ authority: archiveId('no uri') }),
      good.with({ path: '/../a' }),
      good.with({ path: '//a' }),
    ]) {
      expect(await codeOf(files.stat(uri)), uri.toString()).toBe('FileNotFound');
    }
  });

  it('does not touch an address that only another extension knows', async () => {
    const at = (text: string): vscode.Uri => uriOf(vscode.Uri.parse(text), 'a');
    const evil = at('vscode-vfs://github/evil/x.zip');
    for (const uri of [
      ...[evil, uriOf(evil, 'a'), uriOf(uriOf(evil, 'b.zip'), 'a')],
      ...[at('https://example.com/x.zip'), at('file://server/share/x.zip')],
    ]) {
      expect(await codeOf(files.stat(uri)), uri.toString()).toBe('FileNotFound');
      expect(await codeOf(files.readFile(uri)), uri.toString()).toBe('FileNotFound');
      expect(await codeOf(save(uri, 'x')), uri.toString()).toBe('FileNotFound');
    }
    expect(mocks.touched).toEqual([]);
    mocks.workspaceFolder = 'file://server/share';
    expect(await codeOf(files.stat(at('file://server/share/x.zip')))).not.toBe('FileNotFound');
  });

  it('reads an archive of another place when it is open in a tab', async () => {
    const inner = await pack('inner.zip', { 'deep.txt': 'deep' });
    const { readFile } = await import('node:fs/promises');
    const file = await pack('a.zip', { a: 'a', 'inner.zip': await readFile(inner) });
    const archive = vscode.Uri.from({ scheme: 'memfs', path: file });
    const uri = uriOf(archive, 'a');
    fileTab(uri);
    expect(await codeOf(files.stat(uri))).toBe('FileNotFound');
    const tab = await ArchiveTab.open(archive);
    await tab.ready();
    // VS Code shows the file as deleted until this event.
    expect(events).toContainEqual([uri.toString(), Created]);
    expect(await read(uri)).toBe('a');
    expect(await read(uriOf(uriOf(archive, 'inner.zip'), 'deep.txt'))).toBe('deep');
  });

  it('keeps strange names', async () => {
    const names = ['d/a#b?c%20.txt', 'd/ü b.txt', 'd/back\\slash.txt', '/etc/passwd', 'etc/passwd'];
    const file = await packTar(names.map((name) => ({ name, text: name })));
    for (const name of names) {
      expect(await read(vscode.Uri.parse(uriOf(file, name).toString())), name).toBe(name);
    }
    const folder = uriOf(file, 'd');
    for (const [name] of await files.readDirectory(folder)) {
      expect(await read(vscode.Uri.joinPath(folder, name))).toBe('d/' + name);
    }
    expect(await files.readDirectory(uriOf(file, ''))).toEqual([
      ['d', Directory],
      ['etc', Directory],
    ]);
    expect(await files.readDirectory(uriOf(file, '/etc'))).toEqual([['passwd', File]]);
  });

  it('follows links only inside the archive', async () => {
    const file = await packTar([
      { name: 'd/real.txt', text: 'real' },
      { name: 'd/link.txt', link: 'real.txt' },
      { name: 'folder', link: 'd' },
      { name: 'out', link: '../../etc/passwd' },
      { name: 'abs', link: '/etc/passwd' },
      { name: 'loop1', link: 'loop2' },
      { name: 'loop2', link: 'loop1' },
    ]);
    const link = uriOf(file, 'd/link.txt');
    expect(await files.stat(link)).toMatchObject({ type: SymbolicLink | File, size: 4 });
    expect(await read(link)).toBe('real');
    expect(await files.stat(uriOf(file, 'folder'))).toMatchObject({
      type: SymbolicLink | Directory,
    });
    expect(await read(uriOf(file, 'folder/real.txt'))).toBe('real');
    expect(await files.stat(uriOf(file, 'folder/real.txt'))).toMatchObject({ type: File, size: 4 });
    expect(await files.readDirectory(uriOf(file, 'folder'))).toEqual([
      ['real.txt', File],
      ['link.txt', SymbolicLink | File],
    ]);
    for (const name of ['out', 'abs', 'loop1']) {
      expect(await files.stat(uriOf(file, name)), name).toMatchObject({ type: SymbolicLink });
      expect(await codeOf(files.readFile(uriOf(file, name))), name).toBe('NoPermissions');
    }
    const absolute = await packTar([
      { name: '/etc/real', text: 'real' },
      { name: '/etc/link', link: 'real' },
      { name: '/etc/out', link: '../../real' },
    ]);
    expect(await read(uriOf(absolute, '/etc/link'))).toBe('real');
    expect(await codeOf(files.readFile(uriOf(absolute, '/etc/out')))).toBe('NoPermissions');
    await openWrite(file);
    expect(await files.stat(link)).toHaveProperty('permissions');
    expect(await codeOf(save(link, 'x'))).toBe('NoPermissions');
  });

  it('asks to open the archive first', async () => {
    const text =
      'This archive needs a password. Open the archive first, then open the file from there.';
    const hidden = await pack('a.7z', { a: 'secret' }, 'pw', true);
    const error = await errorOf(files.stat(uriOf(hidden, 'a')));
    expect(error).toMatchObject({ code: 'Unavailable', message: text });
    const visible = await pack('b.zip', { a: 'secret' }, 'pw');
    expect(await files.stat(uriOf(visible, 'a'))).toMatchObject({ size: 6 });
    expect(await errorOf(files.readFile(uriOf(visible, 'a')))).toMatchObject({
      ...{ code: 'Unavailable', message: text },
    });
    expect(mocks.inputBox).not.toHaveBeenCalled();
  });

  it('does not disturb the password field of an open tab', async () => {
    const file = await pack('a.7z', { a: 'secret' }, 'pw', true);
    const tab = await ArchiveTab.open(vscode.Uri.file(file));
    await vi.waitFor(() => {
      expect(tab.views.at(-1)?.kind).toBe('password');
    });
    const count = tab.views.length;
    expect(await codeOf(files.stat(uriOf(file, 'a')))).toBe('Unavailable');
    expect(tab.views).toHaveLength(count);
    fileTab(uriOf(file, 'a'));
    tab.post({ type: 'password', value: 'pw' });
    await tab.ready();
    expect(await read(uriOf(file, 'a'))).toBe('secret');
    // VS Code tries again to show the file.
    expect(events).toContainEqual([uriOf(file, 'a').toString(), Changed]);
  });

  it('does not keep a document open for a reader', async () => {
    const file = await pack('a.zip', { a: 'a' });
    useFakeTimers();
    await read(uriOf(file, 'a'));
    expect(registry.find(vscode.Uri.file(file))).toBeDefined();
    events.length = 0;
    vi.advanceTimersByTime(61_000);
    expect(registry.find(vscode.Uri.file(file))).toBeUndefined();
    // An event would make VS Code open it again, forever.
    expect(events).toEqual([]);
  });
});

describe('changes', () => {
  it('is read-only without Write mode', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const uri = uriOf(file, 'a');
    expect(await files.stat(uri)).toMatchObject({ permissions: vscode.FilePermission.Readonly });
    const refused = await errorOf(save(uri, 'x'));
    expect(refused.code).toBe('NoPermissions');
    expect(refused.message).toContain('Read-only');
    await openWrite(file);
    expect(await files.stat(uri)).not.toHaveProperty('permissions');
    expect(await read(uri)).toBe('a');
  });

  it('shows unsaved content', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const tab = await openWrite(file);
    await registry.find(vscode.Uri.file(file))?.writeContent('a', Buffer.from('new text'));
    expect(await read(uriOf(file, 'a'))).toBe('new text');
    expect(await files.stat(uriOf(file, 'a'))).toMatchObject({ size: 8 });
    expect(tab.edits).toHaveLength(1);
  });

  it('turns a save into one change', async () => {
    const file = await pack('release.zip', { 'main.ts': 'old', b: 'b' });
    const tab = await openWrite(file);
    const uri = uriOf(file, 'main.ts');
    const before = await files.stat(uri);
    await save(uri, 'new');
    expect(markOf(await tab.ready(({ changeCount }) => changeCount === 1), 'main.ts')).toBe('M');
    expect(tab.edits.map(({ label }) => label)).toEqual(['Edit main.ts']);
    expect(mocks.status).toEqual(['Changed in release.zip. Save the archive to write it.']);
    expect((await files.stat(uri)).mtime).toBeGreaterThan(before.mtime);
    // VS Code also writes when the user saves a file without changes.
    await save(uri, 'new');
    expect(tab.edits).toHaveLength(1);
  });

  it('refuses create, delete and rename', async () => {
    const file = await pack('a.zip', { 'd/a': 'a' });
    const tab = await openWrite(file);
    const uri = uriOf(file, 'd/a');
    expect(await codeOf(save(uriOf(file, 'd/new'), 'x'))).toBe('NoPermissions');
    expect(await codeOf(save(uriOf(file, 'd'), 'x'))).toBe('FileIsADirectory');
    const works = [
      (async () => files.delete(uri, { recursive: false }))(),
      (async () => files.rename(uri, uriOf(file, 'd/b'), { overwrite: false }))(),
      (async () => files.createDirectory(uriOf(file, 'e')))(),
    ];
    for (const work of works) {
      expect(await codeOf(work)).toBe('NoPermissions');
    }
    expect(tab.edits).toEqual([]);
  });

  it('does not find deleted entries', async () => {
    const file = await pack('a.zip', { 'd/a': 'a', b: 'b' });
    const tab = await openWrite(file);
    tab.post({ type: 'delete', paths: ['d'] });
    await tab.ready(({ changeCount }) => changeCount === 1);
    expect(await codeOf(files.stat(uriOf(file, 'd/a')))).toBe('FileNotFound');
    expect(await codeOf(files.readFile(uriOf(file, 'd/a')))).toBe('FileNotFound');
    expect(await codeOf(files.readDirectory(uriOf(file, 'd')))).toBe('FileNotFound');
    expect(await codeOf(save(uriOf(file, 'd/a'), 'x'))).toBe('NoPermissions');
  });

  it('sends change events', async () => {
    const file = await pack('a.zip', { 'd/a': 'a', 'd/b': 'b', c: 'c' });
    const uri = uriOf(file, 'd/a');
    const text = uri.toString();
    const parents: [string, vscode.FileChangeType][] = [
      [uriOf(file, 'd').toString(), Changed],
      [uriOf(file, '').toString(), Changed],
    ];
    const watching = files.watch(uri, { recursive: false, excludes: [] });
    const tab = await openWrite(file);
    expect(events).toContainEqual([text, Changed]);

    events.length = 0;
    await save(uri, 'changed');
    expect(events).toEqual([[text, Changed], ...parents]);
    const { mtime } = await files.stat(uri);
    const folder = await files.stat(uriOf(file, 'd'));
    events.length = 0;
    await tab.edits[0]?.undo?.();
    expect(events).toEqual([[text, Changed], ...parents]);
    expect((await files.stat(uri)).mtime).toBeGreaterThan(mtime);
    expect((await files.stat(uriOf(file, 'd'))).mtime).toBeGreaterThan(folder.mtime);
    expect(await read(uri)).toBe('a');

    events.length = 0;
    tab.post({ type: 'delete', paths: ['d/a'] });
    await tab.ready(({ changeCount }) => changeCount === 1);
    expect(events).toEqual([[text, Deleted], ...parents]);
    events.length = 0;
    await tab.edits[1]?.undo?.();
    expect(events).toEqual([[text, Created], ...parents]);

    events.length = 0;
    tab.post({ type: 'setWrite', write: false });
    await tab.ready(({ write }) => !write);
    expect(events).toEqual([[text, Changed]]);
    events.length = 0;
    watching.dispose();
    tab.post({ type: 'setWrite', write: true });
    await tab.ready(({ write }) => write);
    expect(events).toEqual([]);
  });

  it('makes open files read-only when the archive tab closes', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const tab = await openWrite(file);
    const uri = uriOf(file, 'a');
    await save(uri, 'changed');
    const { mtime } = await files.stat(uri);
    await tab.edits[0]?.undo?.();
    fileTab(uri);
    events.length = 0;
    tab.close();
    expect(events).toEqual([[uri.toString(), Changed]]);
    const after = await files.stat(uri);
    expect(after).toMatchObject({ permissions: vscode.FilePermission.Readonly });
    expect(after.mtime).toBeGreaterThan(mtime);
  });
});

describe('an archive without a tab', () => {
  it('closes without an event, so VS Code does not open it again and again', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const uri = uriOf(file, 'a');
    fileTab(uri);
    useFakeTimers();
    expect(await read(uri)).toBe('a');
    expect(registry.find(vscode.Uri.file(file))).toBeDefined();
    events.length = 0;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(registry.find(vscode.Uri.file(file))).toBeUndefined();
    expect(events).toEqual([]);
  });
});

describe('unsaved file tabs', () => {
  it('blocks the archive tab, and opens it again after a save', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const tab = await openWrite(file);
    const uri = uriOf(file, 'a');
    const saved = fileTab(uriOf(file, 'b'));
    const unsaved = fileTab(uri, true);
    tab.post({ type: 'delete', paths: ['a'] });
    await vi.waitFor(() => {
      expect(messages().join()).toContain('"a" has unsaved text');
    });
    tab.post({ type: 'setWrite', write: false });
    await vi.waitFor(() => {
      expect(messages()).toContain('Save or discard your changes first.');
    });
    const document = registry.find(vscode.Uri.file(file));
    tab.close();
    expect(registry.find(vscode.Uri.file(file))).toBe(document);
    // Only the file that the user has changed can be written without an archive tab.
    expect(saved.isDirty).toBe(false);
    expect(await codeOf(save(uriOf(file, 'b'), 'x'))).toBe('NoPermissions');
    await save(uri, 'changed');
    unsaved.isDirty = false;
    expect(mocks.shown.map(String)).toEqual([vscode.Uri.file(file).toString()]);
    const [again] = ArchiveTab.shown;
    // VS Code knows the change before the save ends.
    expect(again?.edits.map(({ label }) => label)).toEqual(['Edit a']);
    await vi.waitFor(async () => {
      expect(again && markOf(await again.ready(), 'a')).toBe('M');
    });
  });

  it('ends a save only after the archive tab is there', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const tab = await openWrite(file);
    fileTab(uriOf(file, 'a'), true);
    tab.close();
    let show: () => void = () => undefined;
    mocks.openWith = async (uri) => {
      await new Promise<void>((resolve) => {
        show = resolve;
      });
      ArchiveTab.shown.push(await ArchiveTab.open(uri as vscode.Uri));
    };
    let isSaved = false;
    const saving = save(uriOf(file, 'a'), 'changed').then(() => {
      isSaved = true;
    });
    await vi.waitFor(() => {
      expect(mocks.shown).toHaveLength(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isSaved).toBe(false);
    show();
    await saving;
    expect(ArchiveTab.shown[0]?.edits).toHaveLength(1);
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges).toBe(true);
  });

  it('refuses a save when another archive takes the place during the wait for the tab', async () => {
    const file = await pack('a.zip', { a: 'old' });
    const other = await pack('b.zip', { a: 'other' });
    const tab = await openWrite(file);
    const uri = uriOf(file, 'a');
    fileTab(uri, true);
    tab.close();
    const { openWith } = mocks;
    let show: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      show = resolve;
    });
    mocks.openWith = async (shown) => {
      await wait;
      await openWith?.(shown);
    };
    const refusing = errorOf(save(uri, 'old text'));
    await vi.waitFor(() => {
      expect(mocks.shown).toHaveLength(1);
    });
    await renameFile(other, file);
    show();
    const refused = await refusing;
    expect(refused.code).toBe('NoPermissions');
    expect(refused.message).toContain('was replaced');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges ?? false).toBe(false);
    expect(await read(uri)).toBe('other');
  });

  it('refuses a save when another archive takes the place while the change waits', async () => {
    const file = await pack('a.zip', { a: 'old' });
    const other = await pack('b.zip', { a: 'other' });
    await openWrite(file);
    const uri = uriOf(file, 'a');
    fileTab(uri, true);
    const document = registry.find(vscode.Uri.file(file));
    if (document === undefined) {
      throw new Error('The archive is not open.');
    }
    // Other work on the archive, for example a save, starts directly before the change.
    let finish: () => void = () => undefined;
    const work = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { queue } = document as unknown as { queue: WorkQueue };
    const writeContent = document.writeContent.bind(document);
    const writing = vi.spyOn(document, 'writeContent').mockImplementation((...args) => {
      void queue.change(() => work);
      return writeContent(...args);
    });
    const refusing = errorOf(save(uri, 'old text'));
    await vi.waitFor(() => {
      expect(writing).toHaveBeenCalled();
    });
    const renaming = renameFile(other, file);
    await new Promise((resolve) => setTimeout(resolve, 200));
    finish();
    await renaming;
    const refused = await refusing;
    expect(refused.code).toBe('NoPermissions');
    expect(refused.message).toContain('was replaced');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges ?? false).toBe(false);
    expect(await read(uri)).toBe('other');
  });

  it('refuses a save when the archive tab does not come', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const tab = await openWrite(file);
    const uri = uriOf(file, 'a');
    fileTab(uri, true);
    tab.close();
    const { openWith } = mocks;
    mocks.openWith = undefined;
    useFakeTimers();
    const refusing = errorOf(save(uri, 'changed'));
    await vi.waitFor(() => {
      expect(mocks.shown.length).toBeGreaterThan(0);
    });
    await vi.advanceTimersByTimeAsync(11_000);
    const refused = await refusing;
    expect(refused.code).toBe('NoPermissions');
    expect(refused.message).toContain('"a.zip"');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges).toBe(false);
    expect(mocks.status).toEqual([]);
    vi.useRealTimers();
    mocks.openWith = openWith;
    await save(uri, 'changed');
    expect(await read(uri)).toBe('changed');
  });

  it('takes the change back when the archive tab closes during the save', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const tab = await openWrite(file);
    const uri = uriOf(file, 'a');
    fileTab(uri, true);
    mocks.openWith = undefined;
    let isChanged = false;
    mocks.onCommand = () => {
      mocks.onCommand = undefined;
      isChanged = registry.find(vscode.Uri.file(file))?.hasUnsavedChanges === true;
      tab.close();
    };
    useFakeTimers();
    const refusing = errorOf(save(uri, 'changed'));
    await vi.waitFor(() => {
      expect(isChanged).toBe(true);
    });
    await vi.advanceTimersByTimeAsync(11_000);
    expect((await refusing).code).toBe('NoPermissions');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges).toBe(false);
    expect(await read(uri)).toBe('a');
  });

  it('starts in Write mode after a restart', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    const other = await pack('other.zip', { a: 'a' });
    fileTab(uriOf(file, 'a'), true);
    fileTab(uriOf(other, 'a'));
    start();
    await vi.waitFor(() => {
      expect(registry.find(vscode.Uri.file(file))?.write).toBe(true);
    });
    expect(registry.find(vscode.Uri.file(other))).toBeUndefined();
    await save(uriOf(file, 'a'), 'text of the last session');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges).toBe(true);
  });

  it('finds restored text that VS Code reports later, but not text of this session', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const other = await pack('other.zip', { a: 'a' });
    const restored = fileTab(uriOf(file, 'a'));
    const forced = fileTab(uriOf(other, 'a'));
    start();
    // VS Code reads only files without restored text.
    await read(uriOf(other, 'a'));
    restored.isDirty = true;
    // "Set Active Editor Writeable in Session"
    forced.isDirty = true;
    tabsChanged();
    await vi.waitFor(() => {
      expect(registry.find(vscode.Uri.file(file))?.write).toBe(true);
    });
    expect(registry.find(vscode.Uri.file(other))?.write).toBe(false);
    // Without the read-only flag, so that VS Code calls us and shows our text.
    expect(await files.stat(uriOf(other, 'a'))).not.toHaveProperty('permissions');
    expect((await errorOf(save(uriOf(other, 'a'), 'x'))).message).toContain('Read-only');
  });

  it('never writes in an untrusted workspace', async () => {
    const file = await pack('a.zip', { a: 'a' });
    fileTab(uriOf(file, 'a'), true);
    mocks.isTrusted = false;
    start();
    const refused = await errorOf(save(uriOf(file, 'a'), 'x'));
    expect(refused.code).toBe('NoPermissions');
    expect(refused.message).toContain('not trusted');
    mocks.isTrusted = true;
    mocks.trustListeners.forEach((listener) => {
      listener(undefined);
    });
    await save(uriOf(file, 'a'), 'x');
    expect(await read(uriOf(file, 'a'))).toBe('x');
  });
});

describe('rename of the archive', () => {
  it('saves text of an old tab to the renamed archive', async () => {
    const file = await pack('a.zip', { a: 'a', b: 'b' });
    await openWrite(file);
    const uri = uriOf(file, 'a');
    const unsaved = fileTab(uri, true);
    const first = path.join(path.dirname(file), 'first.zip');
    const second = path.join(path.dirname(file), 'second.zip');
    await renameArchive(file, first);
    await renameArchive(first, second);
    const document = registry.find(vscode.Uri.file(second));
    expect(registry.unsavedTabs(vscode.Uri.file(second))).toEqual(['a']);
    expect(document?.setWrite(false)).toBe(false);
    expect(await read(uri)).toBe('a');
    events.length = 0;
    await save(uri, 'changed');
    unsaved.isDirty = false;
    expect(document?.hasUnsavedChanges).toBe(true);
    expect(await read(uriOf(second, 'a'))).toBe('changed');
    expect(mocks.status).toEqual(['Changed in second.zip. Save the archive to write it.']);
    // Tabs with an old and with the new address.
    for (const archive of [file, first, second]) {
      expect(events).toContainEqual([uriOf(archive, 'a').toString(), Changed]);
    }
  });

  it('never saves old text to another archive at the old place', async () => {
    const file = await pack('a.zip', { a: 'old', b: 'old' });
    const other = await pack('a.zip', { a: 'other', b: 'other' });
    await openWrite(file);
    const uri = uriOf(file, 'a');
    const unsaved = fileTab(uri, true);
    fileTab(uriOf(file, 'b'));
    const target = path.join(path.dirname(file), 'renamed.zip');
    await renameArchive(file, target);
    await copyFile(other, file);
    await openWrite(file);

    const refused = await errorOf(save(uri, 'my text'));
    expect(refused.code).toBe('NoPermissions');
    expect(refused.message).toContain('"renamed.zip"');
    // VS Code must call us, or the user sees no text.
    expect(await files.stat(uri)).not.toHaveProperty('permissions');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges).toBe(false);
    expect(registry.find(vscode.Uri.file(target))?.hasUnsavedChanges).toBe(false);
    // The saved tab shows the new archive.
    expect(events).toContainEqual([uriOf(file, 'b').toString(), Changed]);
    expect(await read(uriOf(file, 'b'))).toBe('other');

    // The user gives up the text. The address belongs to the new archive now.
    unsaved.isDirty = false;
    events.length = 0;
    tabsChanged();
    expect(events).toContainEqual([uri.toString(), Changed]);
    expect(await read(uri)).toBe('other');
    await save(uri, 'new text');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges).toBe(true);
  });

  it('never saves old text when another renamed archive takes the old place', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const other = await pack('c.zip', { a: 'other' });
    await openWrite(file);
    await openWrite(other);
    fileTab(uriOf(file, 'a'), true);
    const target = path.join(path.dirname(file), 'b.zip');
    await renameArchive(file, target);
    await renameArchive(other, file);
    const refused = await errorOf(save(uriOf(file, 'a'), 'my text'));
    expect(refused.message).toContain('"b.zip"');
    expect(await read(uriOf(other, 'a'))).toBe('other');
    expect(await read(uriOf(target, 'a'))).toBe('a');
  });

  it('follows a renamed archive on a server', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const target = path.join(path.dirname(file), 'b.zip');
    // The small VS Code reads the same path without the server.
    const at = (name: string): vscode.Uri => vscode.Uri.file(name).with({ authority: 'server' });
    await ArchiveTab.open(at(file));
    const uri = uriOf(at(file), 'a');
    expect(await read(uri)).toBe('a');
    await renameFile(file, target, 'server');
    await vi.waitFor(() => {
      expect(registry.currentUri(at(file)).toString()).toBe(at(target).toString());
    });
    expect(await read(uri)).toBe('a');
  });

  it('never saves text of an archive that was replaced', async () => {
    const file = await pack('a.zip', { a: 'new' });
    const target = await pack('b.zip', { a: 'old' });
    await openWrite(file);
    await openWrite(target);
    fileTab(uriOf(file, 'a'), true);
    fileTab(uriOf(target, 'a'), true);
    await renameArchive(file, target);
    const refused = await errorOf(save(uriOf(target, 'a'), 'old text'));
    expect(refused.code).toBe('NoPermissions');
    expect(refused.message).toContain('was replaced');
    // The text of the renamed archive still gets there.
    await vi.waitFor(async () => {
      await save(uriOf(file, 'a'), 'new text');
    });
    expect(await read(uriOf(file, 'a'))).toBe('new text');
  });

  it('never saves text of an archive that a closed archive replaced', async () => {
    const file = await pack('a.zip', { a: 'new' });
    const target = await pack('b.zip', { a: 'old' });
    await openWrite(target);
    fileTab(uriOf(target, 'a'), true);
    await renameFile(file, target);
    await vi.waitFor(async () => {
      const refused = await errorOf(save(uriOf(target, 'a'), 'old text'));
      expect(refused.message).toContain('was replaced');
    });
  });

  it('follows a renamed link that leads to nothing now', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const link = path.join(path.dirname(file), 'link.zip');
    await symlink('a.zip', link);
    await openWrite(link);
    fileTab(uriOf(link, 'a'), true);
    const folder = await tempDir();
    await renameArchive(link, path.join(folder, 'link.zip'), file);
    await save(uriOf(link, 'a'), 'changed');
    expect(await read(uriOf(file, 'a'))).toBe('changed');
  });

  it('reaches the open archive after a rename outside of VS Code', async () => {
    const file = await pack('a.zip', { a: 'a' });
    await openWrite(file);
    fileTab(uriOf(file, 'a'), true);
    await rename(file, file + '.moved');
    await save(uriOf(file, 'a'), 'changed');
    expect(registry.find(vscode.Uri.file(file))?.hasUnsavedChanges).toBe(true);
  });

  it('knows the way back', async () => {
    const file = await pack('a.zip', { a: 'a' });
    await openWrite(file);
    const target = path.join(path.dirname(file), 'b.zip');
    await renameArchive(file, target);
    await renameArchive(target, file);
    fileTab(uriOf(target, 'a'), true);
    await save(uriOf(target, 'a'), 'changed');
    expect(await read(uriOf(file, 'a'))).toBe('changed');
  });

  it('keeps the text when the archive is gone', async () => {
    const file = await pack('a.zip', { a: 'a' });
    const uri = uriOf(file, 'a');
    fileTab(uri, true);
    await rename(file, file + '.moved');
    start();
    const refused = await errorOf(save(uri, 'text'));
    expect(refused.code).toBe('Unavailable');
    expect(refused.message).toContain('a.zip');
    expect((await statFile(file + '.moved')).isFile()).toBe(true);
  });
});

describe('open a file from the archive tab', () => {
  it('opens it in VS Code', async () => {
    const file = await pack('a.zip', { 'd/a#1.txt': 'a' });
    const tab = await ArchiveTab.open(vscode.Uri.file(file));
    await tab.ready();
    tab.post({ type: 'openFile', path: 'd/a#1.txt' });
    await vi.waitFor(() => {
      expect(mocks.opened.map(String)).toEqual([uriOf(file, 'd/a#1.txt').toString()]);
    });
    tab.post({ type: 'openFile', path: 'gone' });
    await vi.waitFor(() => {
      expect(messages()).toHaveLength(1);
    });
    expect(mocks.opened).toHaveLength(1);
  });

  it('opens the target of a link', async () => {
    const file = await packTar([
      { name: 'd/real.txt', text: 'real' },
      { name: 'link', link: 'd/real.txt' },
      { name: 'folder', link: 'd' },
      { name: 'out', link: '../x' },
      { name: '../up.txt', text: 'up' },
    ]);
    const tab = await ArchiveTab.open(vscode.Uri.file(file));
    await tab.ready();
    tab.post({ type: 'openFile', path: 'link' });
    await vi.waitFor(() => {
      expect(mocks.opened.map(String)).toEqual([uriOf(file, 'd/real.txt').toString()]);
    });
    tab.post({ type: 'openFile', path: 'folder' });
    await tab.ready(({ folder }) => folder === 'd');
    tab.post({ type: 'openFile', path: 'out' });
    tab.post({ type: 'openFile', path: '../up.txt' });
    await vi.waitFor(() => {
      expect(messages()).toHaveLength(2);
    });
    expect(mocks.opened).toHaveLength(1);
  });

  it('asks before it opens a large file', async () => {
    const limit = 52_428_800;
    const file = await pack('a.zip', {
      'max.bin': new Uint8Array(limit),
      'large.bin': new Uint8Array(limit + 1),
    });
    const tab = await ArchiveTab.open(vscode.Uri.file(file));
    await tab.ready();
    tab.post({ type: 'openFile', path: 'max.bin' });
    await vi.waitFor(() => {
      expect(mocks.opened).toHaveLength(1);
    });
    expect(messages()).toEqual([]);
    tab.post({ type: 'openFile', path: 'large.bin' });
    await vi.waitFor(() => {
      expect(messages()).toHaveLength(1);
    });
    expect(messages()[0]).toContain('large.bin');
    expect(mocks.opened).toHaveLength(1);
    mocks.message.mockResolvedValue('Open Anyway');
    tab.post({ type: 'openFile', path: 'large.bin' });
    await vi.waitFor(() => {
      expect(mocks.opened).toHaveLength(2);
    });
  }, 30_000);

  it('asks for the password of an encrypted file', async () => {
    const file = await pack('a.zip', { a: 'secret' }, 'pw');
    const tab = await ArchiveTab.open(vscode.Uri.file(file));
    await tab.ready();
    tab.post({ type: 'openFile', path: 'a' });
    await vi.waitFor(() => {
      expect(mocks.inputBox).toHaveBeenCalledTimes(1);
    });
    expect(mocks.opened).toEqual([]);
    mocks.inputBox.mockResolvedValue('pw');
    tab.post({ type: 'openFile', path: 'a' });
    await vi.waitFor(() => {
      expect(mocks.opened).toHaveLength(1);
    });
    expect(await read(uriOf(file, 'a'))).toBe('secret');
  });

  it('opens an archive in an archive, always read-only', async () => {
    const inner = await pack('inner.zip', { 'deep.txt': 'deep' });
    const { readFile } = await import('node:fs/promises');
    const file = await pack('outer.zip', { 'd/inner.zip': await readFile(inner), b: 'b' });
    const outer = await openWrite(file);
    outer.post({ type: 'openFile', path: 'd/inner.zip' });
    await vi.waitFor(() => {
      expect(mocks.opened).toHaveLength(1);
    });
    const uri = mocks.opened[0] as vscode.Uri;
    expect(path.posix.basename(uri.path)).toBe('inner.zip');
    const tab = await ArchiveTab.open(uri);
    expect(await tab.ready()).toMatchObject({ readOnlyReason: 'nested', fileName: 'inner.zip' });
    const deep = uriOf(uri, 'deep.txt');
    expect(await read(deep)).toBe('deep');
    expect((await errorOf(save(deep, 'x'))).code).toBe('NoPermissions');
    expect(await read(uriOf(uriOf(file, 'd/inner.zip'), 'deep.txt'))).toBe('deep');

    const count = tab.views.length;
    await save(uriOf(file, 'b'), 'changed');
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Another file: the copy is not read again.
    expect(tab.views).toHaveLength(count);
    const other = await pack('other.zip', { 'new.txt': 'new' });
    await files.writeFile(uri, await readFile(other), WRITE);
    const rowsOf = (view: ReadyArchiveView): string => view.rows.map((row) => row.path).join();
    await tab.ready((view) => rowsOf(view) === 'new.txt');
    await outer.edits[1]?.undo?.();
    await tab.ready((view) => rowsOf(view) === 'deep.txt');
    outer.post({ type: 'delete', paths: ['d/inner.zip'] });
    await outer.ready(({ changeCount }) => changeCount === 2);
    expect(await read(deep)).toBe('deep');
  });

  it('names the type when an archive is always read-only', async () => {
    const file = path.join(await tempDir(), 'notes.gz');
    await writeFile(file, gzipSync('text'));
    const tab = await ArchiveTab.open(vscode.Uri.file(file));
    await tab.ready();
    tab.post({ type: 'setWrite', write: true });
    await vi.waitFor(() => {
      expect(messages()).toEqual([
        'GZ files are always read-only. You can extract files, but not add or delete them.',
      ]);
    });
  });
});
