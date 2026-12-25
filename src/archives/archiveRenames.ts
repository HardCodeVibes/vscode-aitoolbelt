// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Renames of open archives: the document, its changes and its tabs go to the new address. Open file
// tabs still have the old address, so this also knows where an old address leads to.

import { lstat, realpath, stat } from 'node:fs/promises';

import * as vscode from 'vscode';

import type { ArchiveTab, OpenArchive } from './archiveTabs';
import { showError } from './dialogs';

/** VS Code does not tell us when a rename has failed. */
const RENAME_CHECK_MS = 3000;

interface Move {
  from: vscode.Uri;
  to: vscode.Uri;
}

/** A rename in VS Code. A folder can hold several addresses of the same archive. */
interface Rename {
  open: OpenArchive;
  moves: Move[];
  timer?: NodeJS.Timeout;
  /** Set when the document gets its new addresses. */
  transfer?: Promise<void>;
}

export type RenamedFiles = readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[];

/** VS Code gives "/C:/a" and "/c:/a" for the same file. */
function pathOf(uri: vscode.Uri): string {
  return uri.path.replace(/^\/[A-Z]:/, (drive) => drive.toLowerCase());
}

/** The new address of uri after a rename of from (the file or a parent folder), or undefined. */
export function renamedUri(
  uri: vscode.Uri,
  from: vscode.Uri,
  to: vscode.Uri,
): vscode.Uri | undefined {
  if (uri.scheme !== from.scheme || uri.authority !== from.authority) {
    return undefined;
  }
  if (pathOf(uri) === pathOf(from)) {
    return to;
  }
  const folder = pathOf(from).replace(/\/*$/, '/');
  return pathOf(uri).startsWith(folder)
    ? to.with({ path: to.path.replace(/\/*$/, '/') + uri.path.slice(folder.length) })
    : undefined;
}

/** Which addresses of the archive get another name? */
function findMoves(open: OpenArchive, files: RenamedFiles): Move[] {
  return [...open.uris.values()].flatMap((from) => {
    const to = files
      .map(({ oldUri, newUri }) => renamedUri(from, oldUri, newUri))
      .find((found) => found !== undefined);
    return to?.scheme === 'file' && from.scheme === 'file' ? [{ from, to }] : [];
  });
}

/** Undefined when there is no file, also for a link that leads to nothing. */
export async function realFile(uri: vscode.Uri): Promise<string | undefined> {
  return uri.scheme === 'file' ? realpath(uri.fsPath).catch(() => undefined) : undefined;
}

/** Undefined when there is no file. */
async function fileMark(uri: vscode.Uri): Promise<string | undefined> {
  const stats = await lstat(uri.fsPath).catch(() => undefined);
  return stats === undefined ? undefined : [stats.ino, stats.size, stats.mtimeMs].join();
}

/** What a rename needs from the registry. */
export interface RenameHost {
  opens: () => ReadonlySet<OpenArchive>;
  /** By the path of the real file. */
  openAt: (key: string) => Promise<OpenArchive> | undefined;
  acquire: (uri: vscode.Uri) => Promise<OpenArchive>;
  setAddresses: (open: OpenArchive, key: string, uris: readonly vscode.Uri[]) => void;
  addAddresses: (open: OpenArchive, uris: readonly vscode.Uri[]) => void;
  forget: (open: OpenArchive) => void;
  rebind: (tab: ArchiveTab, next: OpenArchive) => void;
  rescue: (open: OpenArchive) => void;
  afterLastTab: (open: OpenArchive) => void;
  watchAll: (open: OpenArchive) => void;
  onAddressReplaced: (from: vscode.Uri, to: vscode.Uri | undefined) => void;
}

export class ArchiveRenames {
  /** By the new address. */
  private readonly renames = new Map<string, Rename>();
  /** By the old address, for this session: open file tabs still have it. */
  private readonly moved = new Map<string, Move>();
  private isStopped = false;

  constructor(private readonly host: RenameHost) {}

  /** The addresses of this archive before a rename. */
  oldAddresses(open: OpenArchive): vscode.Uri[] {
    return [...this.moved.values()]
      .map(({ from }) => from)
      .filter((from) => open.uris.has(this.currentUri(from).toString()));
  }

  /** Before a tab opens at this address. After a rename the new tab can come before the event. */
  async beforeTab(uri: vscode.Uri): Promise<void> {
    // Another archive can be at the old place of a renamed one.
    await this.resolveUri(uri);
    const rename = this.renames.get(uri.toString());
    const move = rename?.moves.find(({ to }) => to.toString() === uri.toString());
    if (rename !== undefined && move !== undefined) {
      const [source, target] = await Promise.all([move.from, move.to].map(fileMark));
      // Not after a failed rename. The same file: only upper and lower case are different.
      if (source === undefined || source === target) {
        await this.transfer(rename);
      }
    }
  }

  /** VS Code ends. Running renames come to their end. */
  async shutdown(): Promise<void> {
    this.isStopped = true;
    this.renames.forEach(({ timer }) => {
      clearTimeout(timer);
    });
    const transfers = [...this.renames.values()].map(({ transfer }) => transfer);
    await Promise.allSettled(transfers.filter((transfer) => transfer !== undefined));
  }

  /** The address after all renames of this session. */
  currentUri(uri: vscode.Uri): vscode.Uri {
    let current = uri;
    // There is no circle: a new rename removes the old move of its target.
    for (let move = this.moved.get(uri.toString()); move !== undefined;) {
      current = move.to;
      move = this.moved.get(current.toString());
    }
    return current;
  }

  /** Like currentUri(), but looks if there is another file at an old place now. */
  async resolveUri(uri: vscode.Uri): Promise<vscode.Uri> {
    const move = this.moved.get(uri.toString());
    if (move === undefined) {
      return uri;
    }
    const target = await this.resolveUri(move.to);
    const real = await realFile(uri);
    // The same file: only upper and lower case are different, or it is a new link to it.
    if (real === undefined || real === (await realFile(target))) {
      return target;
    }
    if (this.moved.get(uri.toString()) === move) {
      this.moved.delete(uri.toString());
      this.host.onAddressReplaced(uri, target);
    }
    return uri;
  }

  /**
   * Before a rename. VS Code then marks the old tab as saved without a word to us, closes it, and
   * opens a new tab that knows nothing of the changes. The order of these steps can change.
   */
  async startRenames(files: RenamedFiles): Promise<void> {
    await Promise.all(
      [...this.host.opens()].map(async (open) => {
        const moves = findMoves(open, files);
        const [first] = moves;
        if (first !== undefined) {
          open.isRenaming = true;
          const rename: Rename = { open, moves };
          moves.forEach(({ to }) => this.renames.set(to.toString(), rename));
          this.checkRename(rename, first, await fileMark(first.to));
        }
      }),
    );
  }

  /** targetBefore: what was at the new place before the rename. */
  private checkRename(rename: Rename, move: Move, targetBefore: string | undefined): void {
    rename.timer = setTimeout(() => {
      void (async () => {
        const [source, target] = await Promise.all([move.from, move.to].map(fileMark));
        if (rename.transfer !== undefined || this.isStopped) {
          return;
        }
        if (source === undefined && target !== undefined) {
          await this.transfer(rename);
        } else if (source !== undefined && target === targetBefore) {
          this.failRename(rename);
        } else {
          // A move to another drive takes longer.
          this.checkRename(rename, move, targetBefore);
        }
      })().catch(showError);
    }, RENAME_CHECK_MS);
  }

  private endRename(rename: Rename): void {
    rename.moves.forEach(({ to }) => {
      if (this.renames.get(to.toString()) === rename) {
        this.renames.delete(to.toString());
      }
    });
  }

  /** The old tab is still there, but VS Code shows it as saved. */
  private failRename(rename: Rename): void {
    const { open, moves } = rename;
    this.endRename(rename);
    open.isRenaming = false;
    this.afterSoftRevert(
      open,
      moves.map(({ from }) => from),
    );
    this.host.afterLastTab(open);
  }

  /** VS Code has dropped its list of edits of these addresses, but we still have the changes. */
  private afterSoftRevert(open: OpenArchive, uris: readonly vscode.Uri[]): void {
    const names = new Set(uris.map((uri) => uri.toString()));
    open.tabs.forEach((tab) => {
      if (names.has(tab.uri.toString())) {
        tab.dirtyState.reverted();
      }
    });
    open.keepDirty();
  }

  async endRenames(files: RenamedFiles): Promise<void> {
    const targets = files.map(({ newUri }) => newUri);
    const done = new Set<OpenArchive>();
    // The new places of archives that were open.
    const known = new Set(
      [...this.renames.values()].flatMap(({ moves }) => moves.map(({ to }) => to.toString())),
    );
    for (const open of this.host.opens()) {
      // The new tab can come first. Then the addresses are already the new ones.
      const rename = [...this.renames.values()].find((found) => found.open === open);
      const moves = rename?.moves ?? findMoves(open, files);
      if (moves.length > 0) {
        done.add(open);
        moves.forEach(({ to }) => known.add(to.toString()));
        await this.transfer(rename ?? { open, moves });
      }
    }
    new Set(this.renames.values()).forEach((rename) => {
      if (rename.transfer !== undefined) {
        this.endRename(rename);
      }
    });
    // An archive that was open at the new place, and is replaced now.
    this.host.opens().forEach((open) => {
      const names = targets.map((uri) => uri.toString()).filter((name) => open.uris.has(name));
      if (!done.has(open) && names.length > 0) {
        this.afterSoftRevert(open, targets);
        // By a file that was not open. An open one was handled before.
        if (names.some((name) => !known.has(name))) {
          this.replaced(open);
        }
      }
    });
  }

  /** Gives the document its new addresses. */
  private transfer(rename: Rename): Promise<void> {
    clearTimeout(rename.timer);
    rename.transfer ??= this.runTransfer(rename);
    return rename.transfer;
  }

  /**
   * There is always one document for each real file. It stays the same one after a rename, so
   * nothing can get lost. Only an open archive that is replaced at the new place has its own.
   */
  private async runTransfer({ open, moves }: Rename): Promise<void> {
    const { document } = open;
    const names = new Map(moves.map(({ from, to }) => [from.toString(), to]));
    try {
      open.tabs.forEach((tab) => {
        if (names.has(tab.uri.toString())) {
          tab.isMoved = true;
          tab.dirtyState.reverted();
        }
      });
      const key = await this.keyAfterRename(open, moves);
      const oldUri = vscode.Uri.file(document.file);
      const newUri = names.get(oldUri.toString()) ?? oldUri;
      const file = (await realFile(newUri)) === key ? newUri.fsPath : key;
      const uris: vscode.Uri[] = [];
      for (const uri of open.uris.values()) {
        const address = names.get(uri.toString()) ?? uri;
        if ((await realFile(address)) === key) {
          uris.push(address);
        }
      }
      const isSame = (uri: vscode.Uri): boolean =>
        uris.some((found) => found.toString() === uri.toString());
      const found = key === open.key ? undefined : this.host.openAt(key);
      const other = await found?.catch(() => undefined);
      const isMerge = other !== undefined && other !== open && !other.isClosed;
      if (isMerge) {
        this.replaced(other);
      }
      this.addMoves(open, moves, uris[0] ?? vscode.Uri.file(key), isSame);
      if (isMerge) {
        await this.mergeInto(other, open, uris);
      } else {
        this.host.setAddresses(open, key, uris.length > 0 ? uris : [vscode.Uri.file(key)]);
        if (file !== document.file) {
          await document.moveTo(file);
        }
        this.host.watchAll(open);
        void document
          .open()
          .then(() => document.checkDisk())
          .catch(() => undefined);
      }
      await this.moveOtherTabs(open);
    } finally {
      open.isRenaming = false;
      if (open.isClosed) {
        this.host.afterLastTab(open);
      } else {
        open.keepDirty();
        // When VS Code opens no new tab.
        this.host.rescue(open);
      }
    }
  }

  /**
   * Open file tabs still have the old addresses, so these lead to the document from now on. A renamed
   * link can lead to another file: then its old address leads to "other". Call it before the document
   * gets its new addresses.
   */
  private addMoves(
    open: OpenArchive,
    moves: readonly Move[],
    other: vscode.Uri,
    isSame: (uri: vscode.Uri) => boolean,
  ): void {
    for (const { from, to } of moves) {
      const target = isSame(to) ? to : other;
      const [oldName, newName] = [from.toString(), target.toString()];
      if (oldName === newName) {
        continue;
      }
      // The new place can be the old place of another renamed archive.
      const earlier = this.currentUri(target);
      if (this.moved.delete(newName) && !open.uris.has(earlier.toString())) {
        this.host.onAddressReplaced(target, earlier);
      }
      this.moved.set(oldName, { from, to: target });
    }
  }

  /** The file of this archive is gone. Unsaved text in file tabs belongs to it, not to the new one. */
  private replaced(open: OpenArchive): void {
    [...open.uris.values(), ...this.oldAddresses(open)].forEach((uri) => {
      this.host.onAddressReplaced(uri, undefined);
    });
  }

  /** The path of the real file. It stays when only a symbolic link has a new name. */
  private async keyAfterRename(open: OpenArchive, moves: readonly Move[]): Promise<string> {
    const same = await realFile(vscode.Uri.file(open.key));
    if (same !== undefined) {
      return same;
    }
    const size = open.document.archive?.stamp.size;
    let byLink: string | undefined;
    for (const { to } of moves) {
      const real = await realFile(to);
      if (real === undefined) {
        continue;
      }
      if (!(await lstat(to.fsPath)).isSymbolicLink()) {
        // The file itself. Another program can have changed it: checkDisk() tells the user.
        return real;
      }
      // A moved link can lead to another file now.
      if (size === undefined || (await stat(real)).size === size) {
        byLink ??= real;
      }
    }
    return byLink ?? open.key;
  }

  /** The renamed file replaced the file of another open archive. Now both are the same file. */
  private async mergeInto(
    other: OpenArchive,
    open: OpenArchive,
    uris: readonly vscode.Uri[],
  ): Promise<void> {
    this.host.forget(open);
    this.host.addAddresses(other, uris);
    other.autoSave.hasAgreed ||= open.autoSave.hasAgreed;
    const handover = await open.document.release();
    // Without waiting: the tab shows the progress. The state has the error.
    void other.document
      .adopt(handover)
      .catch(() => undefined)
      .then(() => {
        this.host.rescue(other);
      });
  }

  /**
   * Tabs that were not renamed: a link that does not lead to the file anymore gets its own
   * document. That one shows the error, and has no changes.
   */
  private async moveOtherTabs(open: OpenArchive): Promise<void> {
    for (const tab of [...open.tabs]) {
      if (tab.isMoved || (!open.isClosed && open.uris.has(tab.uri.toString()))) {
        continue;
      }
      try {
        const next = await this.host.acquire(tab.uri);
        this.host.rebind(tab, next);
        void next.document.open().catch(() => undefined);
        if (tab.dirtyState.dirty && !next.document.hasUnsavedChanges) {
          // VS Code still has the old edits. This save writes nothing, and removes the mark.
          void Promise.resolve(vscode.workspace.save(tab.uri)).catch(() => undefined);
        }
      } catch (error) {
        // The tab stays at the old document, so the changes are safe.
        showError(error);
      }
    }
  }
}
