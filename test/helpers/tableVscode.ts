// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// A small VS Code for the tests of the two table editors: one text document, its events, the
// clipboard, and one WebView panel.

import * as path from 'node:path';

import { vi } from 'vitest';

import type {
  ReadyTableView,
  TableFromWebview,
  TableToWebview,
  TableViewState,
} from '../../src/tables/protocol';
import { FakeUri } from './fakeUri';

type Listener = (value: unknown) => void;

class Disposable {
  constructor(readonly dispose: () => void) {}
}

class Emitter {
  readonly listeners = new Set<Listener>();
  readonly event = (listener: Listener): Disposable => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };
  fire(value: unknown): void {
    [...this.listeners].forEach((listener) => {
      listener(value);
    });
  }
}

class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

class Range {
  constructor(
    readonly start: Position,
    readonly end: Position,
  ) {}
}

class WorkspaceEdit {
  readonly items: { range: Range; text: string }[] = [];
  /** The version of the document that the places are for. */
  readonly version = host.document?.version;
  replace(_uri: FakeUri, range: Range, text: string): void {
    this.items.push({ range, text });
  }
}

export interface FakeFile {
  bytes: Uint8Array;
  mtime: number;
  size?: number;
  permissions?: number;
}

export const host = {
  files: new Map<string, FakeFile>(),
  reads: [] as string[],
  settings: new Map<string, unknown>(),
  clipboard: '',
  formatterEdits: undefined as unknown[] | undefined,
  commands: [] as unknown[][],
  providers: new Map<string, unknown>(),
  providerOptions: new Map<string, unknown>(),
  document: undefined as FakeDocument | undefined,
  message: vi.fn<(kind: string, text: string, ...more: unknown[]) => Promise<unknown>>(),
  quickPick: vi.fn<(items: unknown[]) => Promise<unknown>>(),
  applyEdit: vi.fn<(edit: WorkspaceEdit) => Promise<boolean>>(),
  /** Runs at the start of each `encode`. */
  onEncode: undefined as (() => void | Promise<void>) | undefined,
  /** Runs in `applyEdit`, before VS Code looks at the version. */
  onApply: undefined as (() => void) | undefined,
  /** Runs between the two events of a save, like an extension that changes the text. */
  onSaving: undefined as (() => void) | undefined,
  activeInput: undefined as unknown,
  watchers: [] as { base: string; onChange: Emitter }[],
  onChangeDocument: new Emitter(),
  onWillSave: new Emitter(),
  onSave: new Emitter(),
  onConfiguration: new Emitter(),
};

export function resetHost(): void {
  host.files.clear();
  host.reads = [];
  host.settings.clear();
  host.clipboard = '';
  host.formatterEdits = undefined;
  host.commands = [];
  host.document = undefined;
  host.message.mockReset().mockResolvedValue(undefined);
  host.quickPick.mockReset().mockResolvedValue(undefined);
  host.applyEdit.mockReset().mockImplementation(applyToDocument);
  host.onEncode = undefined;
  host.onApply = undefined;
  host.onSaving = undefined;
  host.activeInput = undefined;
  host.watchers = [];
}

const BOM = [0xef, 0xbb, 0xbf];

function encodeText(text: string, encoding: string): Uint8Array {
  if (encoding === 'windows1252') {
    return Uint8Array.from(text, (char) => (char.charCodeAt(0) > 0xff ? 0x3f : char.charCodeAt(0)));
  }
  const bytes = new TextEncoder().encode(text);
  return encoding === 'utf8bom' ? Uint8Array.from([...BOM, ...bytes]) : bytes;
}

function decodeText(bytes: Uint8Array, encoding: string): string {
  return encoding === 'windows1252'
    ? Buffer.from(bytes).toString('latin1')
    : new TextDecoder().decode(bytes); // without the BOM
}

export class FakeDocument {
  version = 1;
  isDirty = false;
  readonly isClosed = false;
  readonly eol: number;

  constructor(
    readonly uri: FakeUri,
    private text: string,
    public encoding: string,
  ) {
    this.eol = text.includes('\r\n') ? 2 : 1;
  }

  getText(): string {
    return this.text;
  }

  positionAt(offset: number): Position {
    const before = this.text.slice(0, offset).split('\n');
    return new Position(before.length - 1, before.at(-1)?.length ?? 0);
  }

  offsetAt({ line, character }: Position): number {
    const lines = this.text.split('\n').slice(0, line);
    return lines.reduce((sum, item) => sum + item.length + 1, 0) + character;
  }

  /** A change of the text, also from the text editor or undo. */
  setText(text: string, isDirty = true, reason?: number): void {
    this.text = text;
    this.version += 1;
    this.isDirty = isDirty;
    host.onChangeDocument.fire({ document: this, contentChanges: [{}], reason });
  }

  /** "Reopen with Encoding". */
  reopen(encoding: string): void {
    this.encoding = encoding;
    const text = decodeText(host.files.get(this.uri.path)?.bytes ?? new Uint8Array(), encoding);
    if (text === this.text) {
      host.onChangeDocument.fire({ document: this, contentChanges: [] });
    } else {
      this.setText(text, false);
    }
  }

  save(): void {
    void this.saveInOrder();
  }

  /**
   * Like VS Code: the listeners run in the order of their registration, and the text that one of
   * them gives to `waitUntil` is in the document before the next one runs.
   */
  async saveInOrder(): Promise<void> {
    for (const listener of [...host.onWillSave.listeners]) {
      const waits: Promise<string | undefined>[] = [];
      listener({
        document: this,
        waitUntil: (wait: Promise<string | undefined>) => {
          waits.push(wait);
        },
      });
      for (const text of waits.length === 0 ? [] : await Promise.all(waits)) {
        if (text !== undefined && text !== this.text) {
          this.setText(text);
        }
      }
    }
    host.onSaving?.();
    this.isDirty = false;
    putFile(this.uri.path, encodeText(this.text, this.encoding));
    host.onChangeDocument.fire({ document: this, contentChanges: [] });
    host.onSave.fire(this);
  }
}

/**
 * Changes the document like VS Code: all places are those of the old text, and an edit for an old
 * version is refused.
 */
export function applyToDocument(edit: WorkspaceEdit): Promise<boolean> {
  const { document } = host;
  host.onApply?.();
  if (document === undefined || edit.version !== document.version) {
    return Promise.resolve(false);
  }
  const changes = edit.items.map(({ range, text }) => ({
    start: document.offsetAt(range.start),
    end: document.offsetAt(range.end),
    text,
  }));
  let result = document.getText();
  for (const { start, end, text } of changes.toSorted((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  document.setText(result);
  return Promise.resolve(true);
}

let mtime = 1;

export function putFile(file: string, bytes: Uint8Array, more: Partial<FakeFile> = {}): void {
  host.files.set(file, { bytes, mtime: ++mtime, ...more });
}

export function putText(file: string, text: string, encoding = 'utf8'): FakeDocument {
  putFile(file, encodeText(text, encoding));
  host.document = new FakeDocument(
    FakeUri.file(file),
    text.replace(/\r?\n/g, text.includes('\r\n') ? '\r\n' : '\n'),
    encoding,
  );
  return host.document;
}

export function fireFileEvent(file: string): void {
  for (const { base, onChange } of host.watchers) {
    if (base === path.posix.dirname(file)) {
      onChange.fire(FakeUri.file(file));
    }
  }
}

function fileAt(uri: FakeUri): FakeFile {
  const found = host.files.get(uri.path);
  if (found === undefined) {
    throw new Error('File not found');
  }
  return found;
}

const message =
  (kind: string) =>
  (text: string, ...more: unknown[]): Promise<unknown> =>
    host.message(kind, text, ...more);

export const messages = (): string[] => host.message.mock.calls.map(([, text]) => text);

class TabInputText {
  constructor(readonly uri: FakeUri) {}
}
class TabInputCustom extends TabInputText {}

const optionEncoding = (options?: { encoding?: string }): string => options?.encoding ?? 'utf8';

export const fakeVscode = {
  ...{ Uri: FakeUri, Disposable, Range, Position, WorkspaceEdit, TabInputText, TabInputCustom },
  EndOfLine: { LF: 1, CRLF: 2 },
  TextDocumentChangeReason: { Undo: 1, Redo: 2 },
  FilePermission: { Readonly: 1 },
  RelativePattern: class {
    constructor(
      readonly base: FakeUri,
      readonly pattern: string,
    ) {}
  },
  l10n: {
    t: (text: string, ...args: (string | number)[]) =>
      text.replace(/\{(\d+)\}/g, (match, index: string) => String(args[Number(index)] ?? match)),
  },
  env: {
    language: 'en',
    clipboard: {
      readText: () => Promise.resolve(host.clipboard),
      writeText: (text: string) => {
        host.clipboard = text;
        return Promise.resolve();
      },
    },
  },
  commands: {
    executeCommand: (...args: unknown[]) => {
      host.commands.push(args);
      const isFormat = args[0] === 'vscode.executeFormatDocumentProvider';
      return Promise.resolve(isFormat ? host.formatterEdits : undefined);
    },
  },
  workspace: {
    fs: {
      isWritableFileSystem: (scheme: string) => scheme === 'file',
      stat: (uri: FakeUri) =>
        Promise.resolve().then(() => {
          const found = fileAt(uri);
          return { type: 1, ctime: 0, ...found, size: found.size ?? found.bytes.length };
        }),
      readFile: (uri: FakeUri) =>
        Promise.resolve().then(() => {
          host.reads.push(uri.path);
          return new Uint8Array(fileAt(uri).bytes);
        }),
    },
    encode: async (text: string, options?: { encoding?: string }) => {
      await host.onEncode?.();
      return encodeText(text, optionEncoding(options));
    },
    decode: (bytes: Uint8Array, options?: { encoding?: string }) =>
      Promise.resolve(decodeText(bytes, optionEncoding(options))),
    applyEdit: (edit: WorkspaceEdit) => host.applyEdit(edit),
    getConfiguration: (section: string) => ({
      get: (key: string) => host.settings.get(`${section}.${key}`),
    }),
    onDidChangeTextDocument: host.onChangeDocument.event,
    onWillSaveTextDocument: host.onWillSave.event,
    onDidSaveTextDocument: host.onSave.event,
    onDidChangeConfiguration: host.onConfiguration.event,
    createFileSystemWatcher: ({ base }: { base: FakeUri }) => {
      const onChange = new Emitter();
      host.watchers.push({ base: base.path, onChange });
      const none = new Emitter().event;
      return {
        onDidChange: onChange.event,
        onDidCreate: none,
        onDidDelete: none,
        dispose: () => undefined,
      };
    },
  },
  window: {
    registerCustomEditorProvider: (viewType: string, provider: unknown, options: unknown) => {
      host.providers.set(viewType, provider);
      host.providerOptions.set(viewType, options);
      return new Disposable(() => undefined);
    },
    showWarningMessage: message('warning'),
    showErrorMessage: message('error'),
    showInformationMessage: message('info'),
    showQuickPick: host.quickPick,
    tabGroups: {
      activeTabGroup: {
        viewColumn: 1,
        get activeTab() {
          return { input: host.activeInput };
        },
      },
    },
    activeTextEditor: undefined,
  },
};

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
type RequestMessage = WithoutId<
  Extract<TableFromWebview, { type: 'search' | 'header' | 'sheet' | 'setWrite' }>
>;

/** The WebView side of one tab. */
export class FakePanel {
  readonly sent: TableToWebview[] = [];
  private readonly onMessage = new Emitter();
  private readonly onDispose = new Emitter();

  readonly panel = {
    visible: true,
    active: true,
    webview: {
      html: '',
      options: {},
      cspSource: 'src',
      asWebviewUri: (uri: unknown) => uri,
      postMessage: (sent: TableToWebview) => {
        this.sent.push(sent);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: this.onMessage.event,
    },
    onDidDispose: this.onDispose.event,
  };

  send(sent: TableFromWebview): void {
    this.onMessage.fire(sent);
  }

  private lastRequest = 1000;

  /** Sends a message that gets a `requestAnswer`, and returns its id. */
  request(message: RequestMessage): number {
    const id = ++this.lastRequest;
    this.send({ ...message, id });
    return id;
  }

  /** The views that answer this message. */
  requestAnswers(id: number): ReadyTableView[] {
    return this.views.flatMap((view) =>
      view.kind === 'ready' && view.requestAnswer === id ? [view] : [],
    );
  }

  requestAnswer(id: number): Promise<ReadyTableView> {
    return vi.waitFor(() => {
      const [view] = this.requestAnswers(id);
      if (view === undefined) {
        throw new Error(`No answer to ${id}`);
      }
      return view;
    }, 3000);
  }

  close(): void {
    this.onDispose.fire(undefined);
  }

  get views(): TableViewState[] {
    return this.sent.flatMap((item) => (item.type === 'view' ? [item.view] : []));
  }

  /** The newest view of this kind that fits. */
  view<K extends TableViewState['kind']>(
    kind: K,
    check: (view: Extract<TableViewState, { kind: K }>) => boolean = () => true,
  ): Promise<Extract<TableViewState, { kind: K }>> {
    return vi.waitFor(() => {
      const view = this.views.at(-1);
      if (view?.kind !== kind || !check(view as Extract<TableViewState, { kind: K }>)) {
        throw new Error('Not yet: ' + JSON.stringify(view));
      }
      return view as Extract<TableViewState, { kind: K }>;
    }, 3000);
  }
}
