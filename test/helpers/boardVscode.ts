// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// A small VS Code for the tests of the boards: real files, and text documents that can be unsaved,
// fail to save, and undo.

import * as nodeFs from 'node:fs/promises';

import { vi } from 'vitest';

import { FakeUri } from './fakeUri';
import {
  FakeEmitter,
  fakeVscode as progressVscode,
  host as progressHost,
  resetHost as resetProgressHost,
} from './progressVscode';

export { uriOf } from './progressVscode';

const FileType = { File: 1, Directory: 2, SymbolicLink: 64 };
const EndOfLine = { LF: 1, CRLF: 2 };
const TextDocumentChangeReason = { Undo: 1, Redo: 2 };
const BOM = '\u{feff}';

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
  readonly items: { uri: FakeUri; range: Range; text: string }[] = [];
  replace(uri: FakeUri, range: Range, text: string): void {
    this.items.push({ uri, range, text });
  }
}

/** Like VS Code: a document has one kind of line break, the one that is there more often. */
function lineBreakOf(text: string): number {
  const all = text.split('\n').length - 1;
  const crlf = text.split('\r\n').length - 1;
  return crlf * 2 > all ? EndOfLine.CRLF : EndOfLine.LF;
}

async function stampOf(uri: FakeUri): Promise<string | undefined> {
  const stat = await nodeFs.stat(uri.fsPath).catch(() => undefined);
  return stat && [stat.mtimeMs, stat.size].join();
}

export class FakeDocument {
  version = 1;
  isDirty = false;
  isClosed = false;
  readonly eol: number;
  encoding: string;
  private text: string;
  private readonly undoSteps: string[] = [];
  private readonly redoSteps: string[] = [];

  constructor(
    readonly uri: FakeUri,
    content: string,
    /** Time and size of the file at the last load or save. */
    private stamp: string | undefined,
  ) {
    this.encoding = content.startsWith(BOM) ? 'utf8bom' : 'utf8';
    this.eol = lineBreakOf(content);
    this.text = this.withLineBreaks(content.replace(BOM, ''));
  }

  private withLineBreaks(text: string): string {
    return text.replace(/\r\n|\r|\n/g, this.eol === EndOfLine.CRLF ? '\r\n' : '\n');
  }

  getText(): string {
    return this.text;
  }

  get undoCount(): number {
    return this.undoSteps.length;
  }

  positionAt(offset: number): Position {
    const lines = this.text.slice(0, offset).split('\n');
    return new Position(lines.length - 1, lines.at(-1)?.length ?? 0);
  }

  offsetAt({ line, character }: Position): number {
    const before = this.text.split('\n').slice(0, line);
    return before.reduce((sum, item) => sum + item.length + 1, 0) + character;
  }

  /** A change by typing or by an edit: one undo step. */
  type(text: string): void {
    this.undoSteps.push(this.text);
    this.redoSteps.length = 0;
    this.change(text);
  }

  undo(): void {
    this.step(this.undoSteps, this.redoSteps, TextDocumentChangeReason.Undo);
  }

  redo(): void {
    this.step(this.redoSteps, this.undoSteps, TextDocumentChangeReason.Redo);
  }

  private step(from: string[], to: string[], reason: number): void {
    const text = from.pop();
    if (text === undefined) {
      throw new Error('There is no step.');
    }
    to.push(this.text);
    this.change(text, reason);
  }

  /** In the event, isDirty has still the old value, as VS Code 1.151.1 does it. */
  private change(text: string, reason?: number): void {
    this.text = this.withLineBreaks(text);
    this.version += 1;
    progressHost.changeDocument.fire({ document: this, contentChanges: [{}], reason });
    this.isDirty = true;
  }

  /** Like VS Code: a document without unsaved changes gets the new text of the file. */
  async reload(): Promise<void> {
    if (this.isDirty) {
      return;
    }
    const content = await nodeFs.readFile(this.uri.fsPath, 'utf8');
    this.stamp = await stampOf(this.uri);
    this.type(content.replace(BOM, ''));
    this.isDirty = false;
  }

  /** "File: Revert File". */
  async revert(): Promise<void> {
    this.isDirty = false;
    await this.reload();
  }

  async save(): Promise<boolean> {
    const answer = await host.save(this);
    const stamp = await stampOf(this.uri);
    // Like VS Code: it does not save over a file that is newer than the one it knows.
    if (!answer || (stamp !== undefined && stamp !== this.stamp)) {
      return false;
    }
    const { version } = this;
    await nodeFs.writeFile(this.uri.fsPath, (this.encoding === 'utf8bom' ? BOM : '') + this.text);
    this.stamp = await stampOf(this.uri);
    const run = host.duringWrite;
    host.duringWrite = undefined;
    run?.(this);
    // Like VS Code: with a change during the write, the file is written, but the document stays
    // unsaved and the answer is false.
    const isSame = this.version === version;
    if (isSame) {
      this.isDirty = false;
    }
    host.saved.fire(this);
    return isSame;
  }
}

export const host = {
  progress: progressHost,
  documents: new Map<string, FakeDocument>(),
  saved: new FakeEmitter(),
  /** False or an error: the save fails, and the file stays as it is. */
  save: vi.fn<(document: FakeDocument) => Promise<boolean>>(),
  applyEdit: vi.fn<(edit: WorkspaceEdit) => Promise<boolean>>(),
  /** Runs while an edit is on its way to VS Code. */
  beforeEdit: undefined as (() => void) | undefined,
  /** Runs once, before the next file is read. */
  beforeRead: undefined as (() => void | Promise<void>) | undefined,
  /** Runs once, while VS Code writes the file: the text that it writes is already fixed. */
  duringWrite: undefined as ((document: FakeDocument) => void) | undefined,
  writeFile: vi.fn<(uri: FakeUri, data: Uint8Array) => Promise<void>>(),
  readDirectory: vi.fn<(uri: FakeUri) => Promise<[string, number][]>>(),
};

export function resetHost(): void {
  resetProgressHost();
  host.documents.clear();
  host.saved.dispose();
  host.beforeEdit = undefined;
  host.beforeRead = undefined;
  host.duringWrite = undefined;
  host.save.mockReset().mockResolvedValue(true);
  host.applyEdit.mockReset().mockImplementation(applyToDocuments);
  host.writeFile.mockReset().mockImplementation((uri, data) => nodeFs.writeFile(uri.fsPath, data));
  host.readDirectory.mockReset().mockImplementation(readDirectory);
}

/** Like VS Code: an edit for an old version of the document is refused. */
async function applyToDocuments(edit: WorkspaceEdit): Promise<boolean> {
  const targets = edit.items.map((item) => {
    const document = host.documents.get(item.uri.toString());
    return { ...item, document, version: document?.version };
  });
  await Promise.resolve();
  host.beforeEdit?.();
  for (const { document, version, range, text } of targets) {
    if (document === undefined || document.version !== version) {
      return false;
    }
    const before = document.getText();
    document.type(
      before.slice(0, document.offsetAt(range.start)) +
        text +
        before.slice(document.offsetAt(range.end)),
    );
  }
  return true;
}

async function readDirectory(uri: FakeUri): Promise<[string, number][]> {
  const entries = await nodeFs.readdir(uri.fsPath, { withFileTypes: true });
  return Promise.all(
    entries.map(async (entry): Promise<[string, number]> => {
      const isLink = entry.isSymbolicLink();
      const target = isLink
        ? await nodeFs.stat(nodePath(uri, entry.name)).catch(() => undefined)
        : entry;
      const type = target?.isDirectory() === true ? FileType.Directory : FileType.File;
      return [entry.name, isLink ? type | FileType.SymbolicLink : type];
    }),
  );
}

const nodePath = (uri: FakeUri, name: string): string => FakeUri.joinPath(uri, name).fsPath;

export async function openDocument(uri: FakeUri): Promise<FakeDocument> {
  const known = host.documents.get(uri.toString());
  if (known !== undefined) {
    return known;
  }
  const content = await nodeFs.readFile(uri.fsPath, 'utf8');
  const document = new FakeDocument(uri, content, await stampOf(uri));
  host.documents.set(uri.toString(), document);
  return document;
}

export function fakeVscode(): Record<string, unknown> {
  const base = progressVscode() as {
    workspace: { fs: object };
    window: { showWarningMessage: unknown; createStatusBarItem: unknown };
  } & Record<string, unknown>;
  return {
    ...base,
    ...{ EndOfLine, Position, Range, TextDocumentChangeReason, WorkspaceEdit },
    window: {
      showWarningMessage: base.window.showWarningMessage,
      createStatusBarItem: base.window.createStatusBarItem,
    },
    workspace: {
      get isTrusted() {
        return progressHost.trusted;
      },
      get workspaceFolders() {
        return progressHost.folders;
      },
      get textDocuments() {
        return [...host.documents.values()];
      },
      getWorkspaceFolder: (uri: FakeUri) =>
        // The text has the drive of Windows in lower case, so "C:" and "c:" are the same, as in VS Code.
        progressHost.folders.find((folder) =>
          uri.toString().startsWith(folder.uri.toString() + '/'),
        ),
      openTextDocument: openDocument,
      // All settings have their defaults.
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
      applyEdit: (edit: WorkspaceEdit) => host.applyEdit(edit),
      onDidChangeTextDocument: progressHost.changeDocument.event,
      onDidSaveTextDocument: host.saved.event,
      fs: {
        ...base.workspace.fs,
        readFile: async (uri: FakeUri) => {
          const run = host.beforeRead;
          host.beforeRead = undefined;
          await run?.();
          return nodeFs.readFile(uri.fsPath);
        },
        writeFile: (uri: FakeUri, data: Uint8Array) => host.writeFile(uri, data),
        readDirectory: (uri: FakeUri) => host.readDirectory(uri),
      },
    },
  };
}
