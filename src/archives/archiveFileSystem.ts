// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Files of an archive as VS Code files: reads the current state of the archive, with unsaved changes.
// A write is one change of the open archive. Only the archive tab writes the archive itself.
//
// Any extension can call this with any address. So nothing here writes without Write mode, and only
// the registry decides how long an archive stays open.

import * as path from 'node:path';

import * as vscode from 'vscode';

import type { ArchiveDocument } from './archiveDocument';
import type { ArchiveRegistry } from './archiveEditor';
import { type Place, canReadArchive, entryUri, placeOf } from './archivePlaces';
import { ARCHIVE_SCHEME, entryAddress } from './archiveUri';
import { readOnlyText } from './archiveView';
import { userText } from './dialogs';
import { followLinks } from './links';
import { type ArchiveModel, withParents } from './model';
import { ArchiveError } from './reader';
import { messageText } from './visibleText';

const STATUS_MS = 5000;

interface Found extends Place {
  document: ArchiveDocument;
  model: ArchiveModel;
}

function tabUri({ input }: vscode.Tab): vscode.Uri | undefined {
  if (
    input instanceof vscode.TabInputText ||
    input instanceof vscode.TabInputCustom ||
    input instanceof vscode.TabInputNotebook
  ) {
    return input.uri;
  }
  return input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff
    ? input.modified
    : undefined;
}

/** All open tabs of files in archives, by their address. */
function fileTabs(isWanted: (tab: vscode.Tab) => boolean = () => true): Map<string, vscode.Uri> {
  const found = new Map<string, vscode.Uri>();
  for (const tab of vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs)) {
    const uri = tabUri(tab);
    if (uri?.scheme === ARCHIVE_SCHEME && isWanted(tab)) {
      found.set(uri.toString(), uri);
    }
  }
  return found;
}

const unsavedFileTabs = (): Map<string, vscode.Uri> => fileTabs(({ isDirty }) => isDirty);

function nameOf(archive: vscode.Uri): string {
  return path.posix.basename(archive.path);
}

function typeOf(model: ArchiveModel, entry: string): vscode.FileType {
  const node = model.node(entry);
  const target = followLinks(model, entry);
  const kind = target === undefined ? undefined : model.node(target)?.kind;
  const { Unknown, File, Directory, SymbolicLink } = vscode.FileType;
  const type = kind === 'folder' ? Directory : kind === 'file' ? File : Unknown;
  if (node?.kind === 'file' && node.link?.kind === 'symbolic') {
    return SymbolicLink | type;
  }
  return type;
}

/** An error of the archive while its files are read. */
function readError(error: unknown): vscode.FileSystemError {
  const needsPassword =
    error instanceof ArchiveError && ['passwordNeeded', 'wrongPassword'].includes(error.code);
  return vscode.FileSystemError.Unavailable(
    needsPassword
      ? vscode.l10n.t(
          'This archive needs a password. Open the archive first, then open the file from there.',
        )
      : userText(error),
  );
}

class ArchiveFileSystem implements vscode.FileSystemProvider {
  private readonly changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changes.event;

  private readonly watched = new Set<{ uri: vscode.Uri }>();
  /** Entries that VS Code knows as missing. When they come back, it needs another event. */
  private readonly missing = new WeakMap<ArchiveDocument, Set<string>>();
  /**
   * Tabs of the last session that can have unsaved text. VS Code tells us late if they have, but it
   * reads the file only when there is no such text.
   */
  private readonly restored = new Set<string>();
  /** Unsaved text for an archive that has another address now (the value), or that is gone. */
  private readonly homeless = new Map<string, vscode.Uri | undefined>();
  /** Archives with an open file tab that we may read only after the user has opened them. */
  private readonly refused = new Set<string>();
  private unsaved = new Map<string, vscode.Uri>();

  constructor(private readonly registry: ArchiveRegistry) {
    this.restored = new Set(fileTabs().keys());
    registry.unsavedTabs = (archive) => this.unsavedEntries(archive);
    registry.onEntriesChanged = (archives, document, paths) => {
      this.sendChanges(archives, document, paths);
      if (document !== undefined) {
        this.allowRestored(document, archives);
      }
    };
    registry.onAddressReplaced = (from, to) => {
      this.leaveArchive(from, to);
    };
    this.checkTabs();
  }

  // Tabs with unsaved text

  private unsavedEntries(archive: vscode.Uri): string[] {
    const name = archive.toString();
    return [...unsavedFileTabs()].flatMap(([key, uri]) => {
      const place = this.homeless.has(key) ? undefined : placeOf(uri);
      return place !== undefined && this.registry.currentUri(place.archive).toString() === name
        ? [place.entry]
        : [];
    });
  }

  /** Runs after each change of the open tabs. */
  checkTabs(): void {
    const before = this.unsaved;
    this.unsaved = unsavedFileTabs();
    const open = fileTabs();
    const clean = [...before].filter(([key]) => !this.unsaved.has(key));
    clean.forEach(([key]) => this.homeless.delete(key));
    // stat() gave them more rights than they have now.
    const uris = clean.map(([, uri]) => uri).filter((uri) => open.has(uri.toString()));
    this.send(uris.map((uri) => ({ type: vscode.FileChangeType.Changed, uri })));
    for (const key of this.restored) {
      if (!open.has(key)) {
        this.restored.delete(key);
      }
    }
    for (const [key, uri] of this.unsaved) {
      if (this.restored.has(key)) {
        void this.openRestored(uri);
      }
    }
  }

  /** The archive opens in Write mode, so the user can save the text of the last session. */
  private async openRestored(uri: vscode.Uri): Promise<void> {
    try {
      const { document, archive } = await this.find(uri);
      this.allowRestored(document, [archive]);
    } catch {
      // A save of the file shows the reason. The text stays in the tab.
    }
  }

  /** Not in an untrusted workspace: then setWrite() refuses it until the user trusts it. */
  private allowRestored(document: ArchiveDocument, archives: readonly vscode.Uri[]): void {
    if (this.restored.size === 0) {
      return;
    }
    const names = new Set(archives.map((archive) => archive.toString()));
    const keys = [...unsavedFileTabs()].flatMap(([key, uri]) => {
      const archive = placeOf(uri)?.archive.toString() ?? '';
      return this.restored.has(key) && names.has(archive) ? [key] : [];
    });
    if (keys.length > 0 && document.setWrite(true)) {
      keys.forEach((key) => this.restored.delete(key));
    }
  }

  /** Another archive is at "from" now. Unsaved text of the old one must not get into it. */
  private leaveArchive(from: vscode.Uri, to: vscode.Uri | undefined): void {
    const isThere = (uri: vscode.Uri): boolean =>
      placeOf(uri)?.archive.toString() === from.toString();
    this.unsaved = unsavedFileTabs();
    for (const [key, uri] of this.unsaved) {
      if (isThere(uri)) {
        this.homeless.set(key, to);
      }
    }
    const uris = [...fileTabs().values()].filter(isThere);
    this.send(uris.map((uri) => ({ type: vscode.FileChangeType.Changed, uri })));
  }

  // Events

  private send(changes: vscode.FileChangeEvent[]): void {
    if (changes.length > 0) {
      this.changes.fire(changes);
    }
  }

  private sendChanges(
    archives: readonly vscode.Uri[],
    document: ArchiveDocument | undefined,
    paths: readonly string[] | 'all',
  ): void {
    if (paths !== 'all') {
      const entries = withParents(paths).map((entry) => ({
        entry,
        type: this.changeType(document, entry),
      }));
      this.send(
        archives.flatMap((archive) =>
          entries.flatMap(({ entry, type }) => {
            const uri = entryUri(archive, entry);
            return uri === undefined ? [] : [{ type, uri }];
          }),
        ),
      );
      return;
    }
    // VS Code shows files of a refused archive as deleted until they are created.
    const wasRefused = archives.filter((uri) => this.refused.delete(uri.toString())).length > 0;
    // Everything can be another one, but only the files that VS Code shows matter.
    const names = new Set(archives.map((archive) => archive.toString()));
    const uris = fileTabs();
    this.watched.forEach(({ uri }) => uris.set(uri.toString(), uri));
    const found = [...uris.values()].flatMap((uri) => {
      const place = placeOf(uri);
      return place !== undefined && names.has(place.archive.toString())
        ? [{ uri, entry: place.entry }]
        : [];
    });
    const types = new Map(
      found.map(({ entry }) => entry).map((entry) => [entry, this.changeType(document, entry)]),
    );
    this.send(
      found.map(({ uri, entry }) => {
        const type = types.get(entry) ?? vscode.FileChangeType.Changed;
        const isNew = wasRefused && type === vscode.FileChangeType.Changed;
        return { uri, type: isNew ? vscode.FileChangeType.Created : type };
      }),
    );
  }

  /** Call it once for each change of an entry. */
  private changeType(document: ArchiveDocument | undefined, entry: string): vscode.FileChangeType {
    const { model } = document ?? {};
    if (document === undefined || model === undefined || document.state.kind !== 'ready') {
      return vscode.FileChangeType.Changed;
    }
    const target = followLinks(model, entry);
    if (target !== undefined && model.node(target) === undefined) {
      this.setMissing(document, entry);
      return vscode.FileChangeType.Deleted;
    }
    return this.missing.get(document)?.delete(entry) === true
      ? vscode.FileChangeType.Created
      : vscode.FileChangeType.Changed;
  }

  private setMissing(document: ArchiveDocument, entry: string): void {
    const missing = this.missing.get(document) ?? new Set();
    this.missing.set(document, missing.add(entry));
  }

  watch(uri: vscode.Uri): vscode.Disposable {
    const item = { uri };
    this.watched.add(item);
    return new vscode.Disposable(() => {
      this.watched.delete(item);
    });
  }

  // Files

  /** Throws when the address leads to no archive that can be read. */
  private async find(uri: vscode.Uri): Promise<Found> {
    const place = placeOf(uri);
    if (place === undefined) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    if (!canReadArchive(place.archive, (archive) => this.registry.isOpen(archive))) {
      if (fileTabs().has(uri.toString())) {
        this.refused.add(place.archive.toString());
      }
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    const archive = await this.registry.resolveUri(place.archive);
    const document = await this.openArchive(archive);
    const { state, model } = document;
    if (state.kind === 'ready' && model !== undefined) {
      return { document, model, archive, entry: place.entry };
    }
    if (state.kind === 'password') {
      throw readError(new ArchiveError('passwordNeeded'));
    }
    throw vscode.FileSystemError.Unavailable(
      state.kind === 'error'
        ? vscode.l10n.t(
            'The archive "{0}" cannot be opened: {1}',
            messageText(nameOf(archive)),
            userText(state.error),
          )
        : vscode.l10n.t('The archive "{0}" is not open.', messageText(nameOf(archive))),
    );
  }

  private async openArchive(archive: vscode.Uri): Promise<ArchiveDocument> {
    const known = this.registry.find(archive);
    const isThere = await isFile(archive);
    // Moved outside of VS Code: the open document still has the unsaved changes. Password: do not
    // try again without it, because the user may be typing it in the tab.
    if (known !== undefined && (!isThere || known.state.kind === 'password')) {
      await known.checkDisk();
      return known;
    }
    if (!isThere) {
      throw vscode.FileSystemError.Unavailable(
        vscode.l10n.t(
          'The archive "{0}" cannot be read. Maybe it was moved or deleted.',
          messageText(nameOf(archive)),
        ),
      );
    }
    const document = await this.registry.get(archive);
    // Some drives send no file events.
    await document.checkDisk();
    return document;
  }

  /** The entry behind links. Throws when there is none. */
  private targetOf({ document, model, entry }: Found, uri: vscode.Uri): string {
    const target = followLinks(model, entry);
    if (target === undefined) {
      throw vscode.FileSystemError.NoPermissions(
        vscode.l10n.t('This link does not lead to an entry of the archive.'),
      );
    }
    if (model.node(target) === undefined) {
      this.setMissing(document, entry);
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    return target;
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    if (this.homeless.has(uri.toString())) {
      // VS Code must call writeFile(), which has the right message.
      return { type: vscode.FileType.File, size: 0, ctime: 0, mtime: 0 };
    }
    const found = await this.find(uri);
    const { document, model, entry } = found;
    const type = typeOf(model, entry);
    // A link that leads to nothing is still there.
    const target = type === vscode.FileType.SymbolicLink ? entry : this.targetOf(found, uri);
    const node = model.node(target);
    // VS Code ignores a save of a read-only file without a word. With unsaved text it must call
    // writeFile(), so that the user sees the reason.
    const canWrite =
      (document.write && target === entry && (type & vscode.FileType.SymbolicLink) === 0) ||
      unsavedFileTabs().has(uri.toString());
    return {
      ...{
        type,
        size: node?.kind === 'file' ? node.size : 0,
        ctime: Math.floor(node?.modified ?? 0),
      },
      mtime: Math.max(document.mtime(entry), document.mtime(target)),
      ...(canWrite ? {} : { permissions: vscode.FilePermission.Readonly }),
    };
  }

  async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    const found = await this.find(uri);
    const { model } = found;
    const folder = this.targetOf(found, uri);
    if (model.node(folder)?.kind !== 'folder') {
      throw vscode.FileSystemError.FileNotADirectory(uri);
    }
    return model.children(folder).flatMap((child): [string, vscode.FileType][] => {
      // In the top folder, "/etc" is not "etc". It has an own address, but no name for this list.
      const name = folder === '' ? child : child.slice(folder.length + 1);
      return entryAddress(child) === undefined || name.startsWith('/')
        ? []
        : [[name, typeOf(model, child)]];
    });
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const found = await this.find(uri);
    const target = this.targetOf(found, uri);
    if (found.model.node(target)?.kind === 'folder') {
      throw vscode.FileSystemError.FileIsADirectory(uri);
    }
    if (!unsavedFileTabs().has(uri.toString())) {
      this.restored.delete(uri.toString());
    }
    return found.document.readContent(target).catch((error: unknown) => {
      throw readError(error);
    });
  }

  /** The "create" flag is not used: VS Code always sets it. */
  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    this.checkHome(uri);
    const { document, model, archive, entry } = await this.find(uri);
    // The look for the archive can find another one at the old place.
    this.checkHome(uri);
    const node = model.node(entry);
    if (node?.kind === 'folder') {
      throw vscode.FileSystemError.FileIsADirectory(uri);
    }
    if (node === undefined || followLinks(model, entry) !== entry) {
      throw vscode.FileSystemError.NoPermissions(
        node === undefined
          ? vscode.l10n.t(
              '"{0}" is not in the archive. You can only add files in the archive tab.',
              messageText(entry),
            )
          : vscode.l10n.t('This is a link. Open the file that it leads to.'),
      );
    }
    this.allowRestored(document, [archive, placeOf(uri)?.archive ?? archive]);
    const hasUnsavedText = unsavedFileTabs().has(uri.toString());
    if (!document.write || !(this.registry.hasTab(archive) || hasUnsavedText)) {
      const reason = document.readOnlyReason;
      throw vscode.FileSystemError.NoPermissions(
        reason === undefined
          ? vscode.l10n.t(
              'The archive "{0}" is in Read-only mode. Open the archive, and switch to Write first.',
              messageText(nameOf(archive)),
            )
          : readOnlyText(vscode.l10n, reason, document.archive),
      );
    }
    if (await isSameContent(document, entry, node.size, content)) {
      return;
    }
    try {
      await this.registry.writeInTab(document, entry, content, () => {
        // Another archive can take the place during the waits for the tab and for other work.
        this.checkHome(uri);
      });
    } catch (error) {
      if (error instanceof vscode.FileSystemError) {
        throw error;
      }
      const isSystemError = typeof (error as { code?: unknown }).code === 'string';
      throw isSystemError && !(error instanceof ArchiveError)
        ? vscode.FileSystemError.Unavailable(userText(error))
        : vscode.FileSystemError.NoPermissions(userText(error));
    }
    const text = vscode.l10n.t(
      'Changed in {0}. Save the archive to write it.',
      messageText(path.basename(document.file)),
    );
    vscode.window.setStatusBarMessage(text, STATUS_MS);
  }

  /** Throws when the text in this tab belongs to another archive than the one at its address. */
  private checkHome(uri: vscode.Uri): void {
    const key = uri.toString();
    if (!this.homeless.has(key)) {
      return;
    }
    const archive = this.homeless.get(key);
    throw vscode.FileSystemError.NoPermissions(
      archive === undefined
        ? vscode.l10n.t(
            'The archive of this text was replaced by another one. Copy your text if you need it, then close this tab and open the file again.',
          )
        : vscode.l10n.t(
            'The archive of this text is now "{0}", and another archive is at its old place. Copy your text, and open the file again in "{0}".',
            messageText(nameOf(archive)),
          ),
    );
  }

  createDirectory(): never {
    throw this.notAllowed();
  }

  delete(): never {
    throw this.notAllowed();
  }

  rename(): never {
    throw this.notAllowed();
  }

  private notAllowed(): vscode.FileSystemError {
    return vscode.FileSystemError.NoPermissions(
      vscode.l10n.t('You can only add and delete files in the archive tab.'),
    );
  }
}

/** No folder and no device: 7-Zip would read them, or VS Code would copy them. */
async function isFile(uri: vscode.Uri): Promise<boolean> {
  try {
    return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.File) !== 0;
  } catch {
    return false;
  }
}

/** VS Code also writes a file when the user saves it without a change. */
async function isSameContent(
  document: ArchiveDocument,
  entry: string,
  size: number,
  content: Uint8Array,
): Promise<boolean> {
  if (size !== content.byteLength) {
    return false;
  }
  const old = await document.readContent(entry).catch(() => undefined);
  return old !== undefined && Buffer.compare(old, content) === 0;
}

export function registerArchiveFileSystem(
  context: vscode.ExtensionContext,
  registry: ArchiveRegistry,
): void {
  const files = new ArchiveFileSystem(registry);
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(ARCHIVE_SCHEME, files, { isCaseSensitive: true }),
    vscode.window.tabGroups.onDidChangeTabs(() => {
      files.checkTabs();
    }),
  );
}
