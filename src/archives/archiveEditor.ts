// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Connects archives to VS Code: the custom editors, one shared document per archive, the events for
// unsaved changes, hot exit, and the file watchers.

import { mkdir, realpath } from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { ArchiveDocument } from './archiveDocument';
import { ArchivePanel } from './archivePanel';
import { placeOf } from './archivePlaces';
import { ArchiveRenames, realFile, renamedUri } from './archiveRenames';
import { ArchiveTab, type ChangeEvent, OpenArchive } from './archiveTabs';
import {
  abortSignalOf,
  allowAutoSave,
  ask,
  askDiscardInAllTabs,
  autoSaveMode,
  runWithProgress,
  showError,
  showNotSaved,
  userText,
  withPassword,
} from './dialogs';
import { CanceledError, createEngine } from './engine/client';
import { OPTION_ENDINGS } from './formats';
import type { Step } from './model';
import { ArchiveError } from './reader';
import {
  backedUpWorkDirs,
  createWorkDir,
  pruneBackups,
  pruneWorkDirs,
  readBackup,
  removeBackup,
  removeBackups,
  removeWorkDir,
  touchWorkDirs,
  writeBackup,
} from './storage';
import { cannotKeepQuestion, changedOnDiskQuestion } from './texts';

/** The first one opens archives by default, the second one is only in "Open With...". */
const DEFAULT_VIEW_TYPE = 'aitoolbelt.archive';
const OPTION_VIEW_TYPE = 'aitoolbelt.archiveOption';

const WATCH_DELAY_MS = 300;
/** A document without a tab is closed after this time. */
const IDLE_MS = 60_000;
/** Changes without a tab get a tab again after this time. A rename or delete ends earlier. */
const RESCUE_MS = 2000;
/** A change of a file waits so long for the archive tab. */
const TAB_WAIT_MS = 10_000;
const TOUCH_MS = 24 * 3600 * 1000;
/** The message about a refused auto save does not come back earlier. */
const NOT_SAVED_PAUSE_MS = 60_000;

/** Another one when the source of a copy has other content. Undefined when it cannot be read. */
async function sourceMark(uri: vscode.Uri): Promise<string | undefined> {
  try {
    const { size, mtime } = await vscode.workspace.fs.stat(uri);
    return [size, mtime].join();
  } catch {
    return undefined;
  }
}

export class ArchiveRegistry {
  /**
   * The entries of an archive with unsaved text in an open file tab. The file system for archives
   * sets it.
   */
  unsavedTabs: (archive: vscode.Uri) => readonly string[] = () => [];
  /**
   * The content or the rights of entries changed. archives: all addresses, also the ones before a
   * rename. document: undefined when it was closed, and the next get() reads the file again.
   */
  onEntriesChanged: (
    archives: readonly vscode.Uri[],
    document: ArchiveDocument | undefined,
    paths: readonly string[] | 'all',
  ) => void = () => undefined;
  /**
   * Another archive is at this address now. to: the new address of the old one, or undefined when
   * its file is gone.
   */
  onAddressReplaced: (from: vscode.Uri, to: vscode.Uri | undefined) => void = () => undefined;

  private readonly engine;
  private readonly root: string;
  private readonly extensionUri: vscode.Uri;
  private readonly archives = new Map<string, Promise<OpenArchive>>();
  /** For find(), which cannot wait. */
  private readonly byUri = new Map<string, OpenArchive>();
  private readonly renames: ArchiveRenames;
  /** By the real file: the time of the last change that a closed document had. */
  private readonly changeTimes = new Map<string, number>();
  private isShuttingDown = false;
  private saveCount = 0;

  constructor(context: vscode.ExtensionContext) {
    const worker = vscode.Uri.joinPath(context.extensionUri, 'dist', 'archiveWorker.js');
    this.engine = createEngine(worker.fsPath);
    this.root = context.globalStorageUri.fsPath;
    this.extensionUri = context.extensionUri;
    this.renames = new ArchiveRenames({
      opens: () => this.opens,
      openAt: (key) => this.archives.get(key),
      acquire: (uri) => this.acquire(uri),
      setAddresses: (open, key, uris) => {
        this.setAddresses(open, key, uris);
      },
      addAddresses: (open, uris) => {
        this.addAddresses(open, uris);
      },
      forget: (open) => {
        this.forget(open);
      },
      rebind: (tab, next) => {
        this.rebind(tab, next);
      },
      rescue: (open) => {
        this.rescue(open);
      },
      afterLastTab: (open) => {
        this.afterLastTab(open);
      },
      watchAll: (open) => {
        this.watchAll(open);
      },
      onAddressReplaced: (from, to) => {
        this.onAddressReplaced(from, to);
      },
    });
    // Other windows must not remove the folders of a tab that is open for a long time.
    const touchTimer = setInterval(() => {
      this.opens.forEach(({ document }) => void touchWorkDirs(document.workDirs));
    }, TOUCH_MS);
    touchTimer.unref();
    context.subscriptions.push(
      new vscode.Disposable(() => {
        clearInterval(touchTimer);
      }),
      vscode.workspace.onWillRenameFiles((event) => {
        event.waitUntil(this.renames.startRenames(event.files));
      }),
      vscode.workspace.onDidRenameFiles(({ files }) => {
        void this.renames.endRenames(files).catch(showError);
      }),
      vscode.workspace.onDidDeleteFiles(({ files }) => {
        this.dropDeleted(files);
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        this.opens.forEach(({ document }) => {
          document.refresh();
        });
      }),
    );
  }

  private get opens(): ReadonlySet<OpenArchive> {
    return new Set(this.byUri.values());
  }

  /**
   * The document of an archive, also without a tab. Its state says if it could be opened. Without a
   * tab it closes after a minute: call get() again for each use. It stays open while it has unsaved
   * changes or while unsavedTabs() has entries for it. A change without a tab opens the tab again.
   */
  async get(uri: vscode.Uri): Promise<ArchiveDocument> {
    const open = await this.acquire(uri);
    // The state has the error.
    await open.document.open().catch(() => undefined);
    return open.document;
  }

  /** Only when it is already open. */
  find(uri: vscode.Uri): ArchiveDocument | undefined {
    const open = this.byUri.get(uri.toString());
    if (open !== undefined) {
      this.startIdleTimer(open);
    }
    return open?.document;
  }

  /** Does the user see this archive in a tab? */
  hasTab(uri: vscode.Uri): boolean {
    return (this.byUri.get(uri.toString())?.tabs.size ?? 0) > 0;
  }

  /** Is this archive open, for a tab or for a moment after it? Also with an address before a rename. */
  isOpen(uri: vscode.Uri): boolean {
    return this.byUri.has(this.currentUri(uri).toString());
  }

  /** The address after all renames of this session. */
  currentUri(uri: vscode.Uri): vscode.Uri {
    return this.renames.currentUri(uri);
  }

  /** Like currentUri(), but looks if there is another file at an old place now. */
  resolveUri(uri: vscode.Uri): Promise<vscode.Uri> {
    return this.renames.resolveUri(uri);
  }

  /**
   * Changes one file from outside of the archive tab. It ends only when VS Code shows the archive
   * as changed. Else VS Code could close the window after the save of a file tab, and the change
   * would be lost. Without the archive tab nothing changes, and it throws. check: runs after all
   * waits, directly before the change. It throws when the text must not be written.
   */
  async writeInTab(
    document: ArchiveDocument,
    entry: string,
    bytes: Uint8Array,
    check: () => void,
  ): Promise<void> {
    const open = [...this.opens].find((found) => found.document === document);
    if (open === undefined) {
      throw this.noTabError(document);
    }
    // First the tab: when it does not come, there is nothing to take back.
    await this.needTab(open);
    const step = await document.writeContent(entry, bytes, check);
    try {
      await this.waitForVsCode();
      if (!open.canTakeChanges) {
        // The user closed the tab during the change.
        await this.needTab(open);
        await this.waitForVsCode();
      }
    } catch (error) {
      await document.applyStep(step, 'undo');
      throw error;
    }
  }

  private noTabError(document: ArchiveDocument): ArchiveError {
    return new ArchiveError(
      'failed',
      vscode.l10n.t(
        'The tab of the archive "{0}" did not open, so your text is not in the archive. Open the archive, and save the file again.',
        path.basename(document.file),
      ),
    );
  }

  /** Opens the archive tab when there is none. It never waits for the work on the archive. */
  private async needTab(open: OpenArchive): Promise<void> {
    if (!open.canTakeChanges) {
      open.waitForTab ??= this.openMissingTab(open).finally(() => {
        open.waitForTab = undefined;
      });
      await open.waitForTab;
    }
  }

  private openMissingTab(open: OpenArchive): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (isThere: boolean): void => {
        clearTimeout(timer);
        open.onPanel = undefined;
        if (isThere) {
          resolve();
        } else {
          reject(this.noTabError(open.document));
        }
      };
      const timer = setTimeout(() => {
        end(false);
      }, TAB_WAIT_MS);
      open.onPanel = () => {
        if (open.canTakeChanges) {
          end(true);
        }
      };
      if (open.isClosed || open.lastUri === undefined) {
        end(false);
        return;
      }
      this.showTab(open.lastUri).catch(() => {
        end(false);
      });
    });
  }

  /** Archives in this archive are open as copies. */
  private refreshCopies(archives: readonly vscode.Uri[]): void {
    const names = new Set(archives.map((archive) => archive.toString()));
    this.opens.forEach((open) => {
      const { lastUri } = open;
      const outer = lastUri === undefined ? undefined : placeOf(lastUri)?.archive.toString();
      if (lastUri !== undefined && outer !== undefined && names.has(outer)) {
        void this.refreshCopy(open, lastUri).catch(showError);
      }
    });
  }

  private async refreshCopy(open: OpenArchive, uri: vscode.Uri): Promise<void> {
    const mark = await sourceMark(uri);
    // The last copy stays when the source is gone, like for a file on the disk.
    if (mark === undefined || mark === open.sourceMark || open.isClosed || this.isShuttingDown) {
      return;
    }
    // The state shows an error.
    await open.document.reload().catch(() => undefined);
  }

  private changed(
    open: OpenArchive,
    document: ArchiveDocument | undefined,
    paths: readonly string[] | 'all',
  ): void {
    const archives = [...open.uris.values(), ...this.renames.oldAddresses(open)];
    this.onEntriesChanged(archives, document, paths);
    this.refreshCopies(archives);
  }

  /**
   * Shows the archive tab, and opens it again when it is closed. It has the unsaved changes of the
   * document, and VS Code shows them as unsaved. A new change calls this by itself.
   */
  async showTab(uri: vscode.Uri): Promise<void> {
    const name = path.posix.basename(uri.path).toLowerCase();
    const isOption = OPTION_ENDINGS.some((ending) => name.endsWith('.' + ending));
    const viewType =
      this.byUri.get(uri.toString())?.viewType ?? (isOption ? OPTION_VIEW_TYPE : DEFAULT_VIEW_TYPE);
    await vscode.commands.executeCommand('vscode.openWith', uri, viewType, { preview: false });
  }

  /** Changes must not stay without a tab: nobody could save them. */
  private rescue(open: OpenArchive, delay = RESCUE_MS): void {
    clearTimeout(open.rescueTimer);
    open.rescueTimer = setTimeout(() => {
      if (open.isClosed || open.isRenaming || open.hasPanel) {
        return;
      }
      if (!open.document.hasUnsavedChanges) {
        this.startIdleTimer(open);
      } else if (open.lastUri !== undefined) {
        void this.showTab(open.lastUri).catch(showError);
      }
    }, delay);
  }

  /** Opens a tab. backupId: from the last session. */
  async openTab(
    uri: vscode.Uri,
    viewType: string,
    backupId: string | undefined,
    fire: (event: ChangeEvent) => void,
  ): Promise<ArchiveTab> {
    await this.renames.beforeTab(uri);
    const backup = backupId === undefined ? undefined : await readBackup(this.root, backupId);
    if (backup !== undefined) {
      await this.takeFiles(backup.workDirs, await this.keyOf(uri));
    }
    const open = await this.acquire(uri);
    const { document } = open;
    const tab = new ArchiveTab(uri, open, viewType, fire, backupId !== undefined, (closed) => {
      this.closeTab(closed);
    });
    open.tabs.add(tab);
    open.viewType = viewType;
    clearTimeout(open.idleTimer);
    if (backup !== undefined) {
      void document.restore(backup).catch(showError);
    } else if (backupId !== undefined) {
      showError(
        new Error(vscode.l10n.t('The unsaved changes of your last session could not be read.')),
      );
    }
    // Without waiting: the tab shows the progress, the password field or the error.
    void document.open().catch(() => undefined);
    return tab;
  }

  /** Call it without a wait after the look into "archives". */
  private setAddresses(open: OpenArchive, key: string, uris: readonly vscode.Uri[]): void {
    this.removeAddresses(open);
    open.key = key;
    this.archives.set(key, Promise.resolve(open));
    this.addAddresses(open, uris);
  }

  private addAddresses(open: OpenArchive, uris: readonly vscode.Uri[]): void {
    uris.forEach((uri) => {
      open.uris.set(uri.toString(), uri);
      this.byUri.set(uri.toString(), open);
    });
  }

  private removeAddresses(open: OpenArchive): void {
    this.archives.delete(open.key);
    open.uris.forEach((_, uri) => {
      if (this.byUri.get(uri) === open) {
        this.byUri.delete(uri);
      }
    });
    open.uris.clear();
  }

  private rebind(tab: ArchiveTab, next: OpenArchive): void {
    const { open } = tab;
    if (open === next) {
      return;
    }
    open.tabs.delete(tab);
    if (open.current === tab) {
      open.current = undefined;
    }
    tab.open = next;
    next.tabs.add(tab);
    next.viewType ??= tab.viewType;
    clearTimeout(next.idleTimer);
    if (tab.panel !== undefined) {
      this.showPanel(tab, tab.panel);
    }
  }

  /** Shows the document of the tab in its panel. */
  showPanel(tab: ArchiveTab, panel: vscode.WebviewPanel): void {
    tab.view?.dispose();
    tab.isResolved = true;
    tab.panel = panel;
    // It lives until the panel is closed (it disposes itself then).
    tab.view = new ArchivePanel(
      {
        ...{ extensionUri: this.extensionUri, document: tab.open.document, uri: tab.uri },
        autoSave: tab.open.autoSave,
        onMessage: () => {
          tab.open.current = tab;
        },
        onRetry: async () => {
          await this.findRealFile(tab.open);
          await tab.open.document.open();
        },
        onVisible: () => this.checkDisk(tab.open),
      },
      panel,
    );
    tab.open.keepDirty();
    tab.open.onPanel?.();
  }

  private async checkDisk(open: OpenArchive): Promise<void> {
    await this.findRealFile(open);
    if (!open.isClosed) {
      await open.document.checkDisk();
    }
  }

  /**
   * A broken link can lead to a file again. When that file is already open, the tabs go to its
   * document.
   */
  private async findRealFile(open: OpenArchive): Promise<void> {
    const { document, lastUri } = open;
    const isUnread = document.model === undefined && !document.hasUnsavedChanges;
    if (!isUnread || lastUri?.scheme !== 'file') {
      return;
    }
    const key = await realFile(lastUri);
    if (key === undefined || key === open.key || open.isClosed || open.isRenaming) {
      return;
    }
    const found = this.archives.get(key);
    if (found === undefined) {
      this.setAddresses(open, key, [...open.uris.values()]);
      this.watchAll(open);
      return;
    }
    await found;
    for (const tab of [...open.tabs]) {
      this.rebind(tab, await this.acquire(tab.uri));
    }
    await this.close(open);
  }

  /** The user deleted the archive in VS Code, and agreed to lose its unsaved changes. */
  private dropDeleted(files: readonly vscode.Uri[]): void {
    for (const open of this.opens) {
      const isDeleted = [...open.uris.values()].every((uri) =>
        files.some((file) => renamedUri(uri, file, file) !== undefined),
      );
      if (isDeleted) {
        open.tabs.forEach((tab) => {
          tab.isDiscarded = true;
        });
        if (open.tabs.size === 0) {
          void this.close(open).catch(showError);
        }
      } else {
        void this.dropAddresses(open, files).catch(showError);
      }
    }
  }

  /** Only some addresses are deleted, for example a link. The archive is still there. */
  private async dropAddresses(open: OpenArchive, files: readonly vscode.Uri[]): Promise<void> {
    const isDeleted = (uri: vscode.Uri): boolean =>
      files.some((file) => renamedUri(uri, file, file) !== undefined);
    for (const [name, uri] of [...open.uris]) {
      if (isDeleted(uri)) {
        open.uris.delete(name);
        this.byUri.delete(name);
      }
    }
    if (
      isDeleted(vscode.Uri.file(open.document.file)) &&
      (await realFile(vscode.Uri.file(open.key))) === open.key
    ) {
      await open.document.moveTo(open.key);
    }
  }

  /** The new document of the same changes gets the files. */
  private async takeFiles(workDirs: readonly string[], key: string): Promise<void> {
    for (const [otherKey, found] of [...this.archives]) {
      const other = await found.catch(() => undefined);
      if (
        other !== undefined &&
        otherKey !== key &&
        other.document.workDirs.some((dir) => workDirs.includes(dir))
      ) {
        this.forget(other);
        other.document.leaveFiles();
      }
    }
  }

  private async keyOf(uri: vscode.Uri): Promise<string> {
    return uri.scheme === 'file' ? realpath(uri.fsPath).catch(() => uri.fsPath) : uri.toString();
  }

  private async acquire(uri: vscode.Uri): Promise<OpenArchive> {
    const key = await this.keyOf(uri);
    let found = this.archives.get(key);
    if (found === undefined) {
      found = this.create(uri, key);
      this.archives.set(key, found);
      const created = found;
      created.catch(() => {
        if (this.archives.get(key) === created) {
          this.archives.delete(key);
        }
      });
    }
    const open = await found;
    if (open.isClosed) {
      return this.acquire(uri);
    }
    // The last one is the newest.
    open.uris.delete(uri.toString());
    open.uris.set(uri.toString(), uri);
    this.byUri.set(uri.toString(), open);
    this.startIdleTimer(open);
    return open;
  }

  private async create(uri: vscode.Uri, key: string): Promise<OpenArchive> {
    const workDir = await createWorkDir(this.root);
    const isLocal = uri.scheme === 'file';
    // 7-Zip needs a real file, so an archive from another place gets a copy.
    const copyName = path.posix.basename(uri.path).replace(/[<>:"\\|?*]/g, '_');
    const file = isLocal ? uri.fsPath : path.join(workDir, 'source', copyName);
    const document = new ArchiveDocument({
      ...{ engine: this.engine, file, workDir, nested: !isLocal, l10n: vscode.l10n },
      since: this.changeTimes.get(key) ?? 0,
      isTrusted: () => vscode.workspace.isTrusted,
      unsavedTabs: () => this.unsavedTextOf(open),
      onChangedOnDisk: () => ask(changedOnDiskQuestion(vscode.l10n)),
      onCannotKeep: () => ask(cannotKeepQuestion(vscode.l10n)),
      ...(isLocal
        ? {}
        : {
            prepare: async () => {
              open.sourceMark = await sourceMark(uri);
              await mkdir(path.dirname(file), { recursive: true });
              await vscode.workspace.fs.copy(uri, vscode.Uri.file(file), { overwrite: true });
            },
          }),
      afterSave: async (isOwn) => {
        if (isOwn) {
          await removeBackups(this.root, document.workDirs);
        }
        await this.waitForVsCode();
      },
    });
    const open: OpenArchive = new OpenArchive(key, document);
    let isRestoreFailed = false;
    open.disposables.push(
      new vscode.Disposable(
        document.onDidEdit((label, step) => {
          this.addEdit(open, label, step);
        }),
      ),
      new vscode.Disposable(
        document.onDidChange((paths) => {
          this.changed(open, document, paths);
        }),
      ),
      new vscode.Disposable(
        document.onDidUpdate(() => {
          open.keepDirty();
          if (document.isRestoreFailed && !isRestoreFailed) {
            isRestoreFailed = true;
            this.showRestoreFailed(document);
          }
        }),
      ),
    );
    if (isLocal) {
      this.watchAll(open);
    }
    return open;
  }

  private unsavedTextOf(open: OpenArchive): string[] {
    return [...open.uris.values()].flatMap((uri) => [...this.unsavedTabs(uri)]);
  }

  private showRestoreFailed(document: ArchiveDocument): void {
    const text = vscode.l10n.t(
      'The unsaved changes of your last session do not fit to "{0}" anymore. The files that you added are still here for 30 days: {1}',
      ...[path.basename(document.file), document.workDirs.slice(1).join(', ')],
    );
    showError(new Error(text));
  }

  /** Both, when the file is a symbolic link. The key is the real file. */
  private watchAll(open: OpenArchive): void {
    open.watchers.forEach((item) => {
      item.dispose();
    });
    open.watchers = [];
    new Set([open.document.file, open.key]).forEach((file) => {
      this.watch(open, file);
    });
  }

  /** A pattern for the whole folder: the name of the file can have characters like "[". */
  private watch(open: OpenArchive, file: string): void {
    const folder = vscode.Uri.file(path.dirname(file));
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, '*'),
    );
    let timer: NodeJS.Timeout | undefined;
    const check = (uri: vscode.Uri): void => {
      if (path.basename(uri.fsPath) === path.basename(file)) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          void this.checkDisk(open).catch(showError);
        }, WATCH_DELAY_MS);
      }
    };
    open.watchers.push(
      watcher,
      watcher.onDidChange(check),
      watcher.onDidCreate(check),
      watcher.onDidDelete(check),
      new vscode.Disposable(() => {
        clearTimeout(timer);
      }),
    );
  }

  private addEdit(open: OpenArchive, label: string, step: Step): void {
    open.version += 1;
    if (!open.hasPanel) {
      this.rescue(open, 0);
    }
    const tab = open.target;
    if (tab === undefined) {
      // The new tab is marked as changed when it is there.
      return;
    }
    tab.isDiscarded = false;
    tab.dirtyState.edit();
    tab.fire({
      ...{ document: tab, label },
      undo: () => this.applyStep(tab, open, step, 'undo'),
      redo: () => this.applyStep(tab, open, step, 'redo'),
    });
  }

  /** Never throws: after an error VS Code would forget all other undo steps. */
  private async applyStep(
    tab: ArchiveTab,
    open: OpenArchive,
    step: Step,
    direction: 'undo' | 'redo',
  ): Promise<void> {
    const { document } = tab.open;
    tab.isDiscarded = false;
    tab.open.version += 1;
    tab.dirtyState[direction](document.isSaving);
    try {
      // After a rename the tab can have another document. The step then belongs to the old one.
      const isOther = tab.open !== open;
      if (isOther || (await document.applyStep(step, direction)) === 'lost') {
        void vscode.window.showWarningMessage(
          vscode.l10n.t('This change cannot be undone, because its old content was not kept.'),
        );
      }
    } catch (error) {
      showError(error);
    }
    tab.open.keepDirty();
  }

  /**
   * Auto save can be on without our question: after a restart, or when the user turns it on later.
   * After Cancel the same changes give no new question, except when the user saves by hand.
   */
  private async askConsent(tab: ArchiveTab): Promise<boolean> {
    const { open, panel, uri } = tab;
    const mode = autoSaveMode(uri);
    // VS Code does not tell us who saves. With 'afterDelay' it saves once after each change. The
    // other modes save when the user leaves the tab or the window.
    const isByHand =
      mode === 'afterDelay' || (panel?.active === true && vscode.window.state.focused);
    if (open.refusedVersion === open.version && !isByHand) {
      // It can also be "Save All" from another tab.
      void this.offerSave(tab).catch(showError);
      return false;
    }
    const { version } = open;
    open.autoSaveAnswer ??= allowAutoSave(open.autoSave, uri).finally(() => {
      open.autoSaveAnswer = undefined;
    });
    const isAllowed = await open.autoSaveAnswer;
    open.refusedVersion = isAllowed ? undefined : version;
    return isAllowed;
  }

  /** One message at a time, because auto save can come again and again. */
  private async offerSave({ open, uri }: ArchiveTab): Promise<void> {
    if (open.isNotSavedShown) {
      return;
    }
    open.isNotSavedShown = true;
    const wantsSave = await showNotSaved(path.basename(open.document.file));
    if (wantsSave) {
      open.isNotSavedShown = false;
      open.refusedVersion = undefined;
      await vscode.workspace.save(uri);
    } else {
      setTimeout(() => {
        open.isNotSavedShown = false;
      }, NOT_SAVED_PAUSE_MS).unref();
    }
  }

  private needsConsent({ open, uri }: ArchiveTab): boolean {
    return (
      !open.autoSave.hasAgreed && autoSaveMode(uri) !== 'off' && open.document.hasUnsavedChanges
    );
  }

  async save(tab: ArchiveTab, token: vscode.CancellationToken): Promise<void> {
    // Without a wait when there is no question: a change that comes now belongs behind the save.
    if (this.needsConsent(tab) && !(await this.askConsent(tab))) {
      throw new vscode.CancellationError();
    }
    await this.runSave(tab, token, (signal, report) =>
      tab.open.document.save(undefined, signal, report),
    );
  }

  async saveAs(
    tab: ArchiveTab,
    target: vscode.Uri,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const { document } = tab.open;
    await this.runSave(tab, token, async (signal, report) => {
      if (target.scheme === 'file') {
        await document.save(target.fsPath, signal, report);
        return;
      }
      const dir = await createWorkDir(this.root);
      try {
        const file = path.join(dir, 'archive' + path.posix.extname(target.path));
        await document.save(file, signal, report);
        await vscode.workspace.fs.copy(vscode.Uri.file(file), target, { overwrite: true });
      } finally {
        await removeWorkDir(dir);
      }
    });
    // VS Code now closes this tab and opens the new file, which has the changes.
    tab.isDiscarded = true;
  }

  private async runSave(
    tab: ArchiveTab,
    token: vscode.CancellationToken,
    work: (signal: AbortSignal, report: (percent: number) => void) => Promise<void>,
  ): Promise<void> {
    const { signal, dispose } = abortSignalOf(token);
    try {
      await withPassword(tab.open.document, () =>
        runWithProgress(vscode.l10n.t('Saving the archive...'), signal, work),
      );
      tab.dirtyState.saved();
    } catch (error) {
      // VS Code shows the text, and keeps the tab as changed.
      throw error instanceof CanceledError
        ? new vscode.CancellationError()
        : new Error(userText(error));
    } finally {
      dispose();
    }
  }

  /**
   * After our answer, VS Code marks all edits that it knows as saved. So the next edit must come
   * later: this command takes the same way as the answer, behind it.
   */
  private async waitForVsCode(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    this.saveCount += 1;
    await vscode.commands.executeCommand('setContext', 'aitoolbelt.archiveSaves', this.saveCount);
  }

  async revert(tab: ArchiveTab): Promise<void> {
    const { open } = tab;
    const { document } = open;
    tab.isDiscarded = true;
    tab.dirtyState.reverted();
    if (document.hasUnsavedChanges && open.tabs.size > 1 && !(await this.askDiscard(open))) {
      const other = [...open.tabs].find((found) => found !== tab && found.isResolved);
      open.keepDirty(other);
      this.afterLastTab(open);
      return;
    }
    await removeBackups(this.root, document.workDirs);
    // The view shows the error.
    await document.revert().catch(() => undefined);
  }

  private async askDiscard(open: OpenArchive): Promise<boolean> {
    open.isAsking = true;
    try {
      return await askDiscardInAllTabs(path.basename(open.document.file));
    } finally {
      open.isAsking = false;
    }
  }

  async backup(tab: ArchiveTab): Promise<vscode.CustomDocumentBackup> {
    const { document } = tab.open;
    const file = await writeBackup(this.root, {
      ...{ workDirs: [...document.workDirs], changes: document.backup() },
    });
    return {
      id: file,
      delete: () => {
        // VS Code also closes the documents at its end. The next start needs the backup.
        if (!this.isShuttingDown) {
          void removeBackup(file);
        }
      },
    };
  }

  private closeTab(tab: ArchiveTab): void {
    const { open } = tab;
    open.tabs.delete(tab);
    if (open.current === tab) {
      open.current = undefined;
    }
    if (this.isShuttingDown) {
      return;
    }
    if (open.tabs.size > 0) {
      open.keepDirty();
    } else if (
      tab.isDiscarded &&
      !(open.isAsking || open.isRenaming) &&
      this.unsavedTextOf(open).length === 0
    ) {
      void this.close(open).catch(showError);
    } else {
      this.afterLastTab(open, tab.isMoved);
    }
  }

  /**
   * Without a tab: closes the document, but never with unsaved changes. isMoved: after a rename the
   * new tab comes soon.
   */
  private afterLastTab(open: OpenArchive, isMoved = false): void {
    if (open.tabs.size > 0 || open.isRenaming || open.isAsking) {
      return;
    }
    if (open.isClosed) {
      void this.close(open).catch(showError);
    } else if (open.document.hasUnsavedChanges) {
      this.rescue(open);
    } else if (isMoved || this.unsavedTextOf(open).length > 0) {
      this.startIdleTimer(open);
    } else {
      void this.close(open).catch(showError);
    }
  }

  /** The panel is gone, but VS Code can keep the tab without it. */
  closePanel(tab: ArchiveTab, panel: vscode.WebviewPanel): void {
    if (tab.panel === panel) {
      tab.panel = undefined;
      if (!tab.isDiscarded && !this.isShuttingDown) {
        this.rescue(tab.open);
      }
    }
  }

  private startIdleTimer(open: OpenArchive): void {
    clearTimeout(open.idleTimer);
    if (open.tabs.size > 0 || open.isClosed) {
      return;
    }
    open.idleTimer = setTimeout(() => {
      if (
        open.isRenaming ||
        open.document.hasUnsavedChanges ||
        this.unsavedTextOf(open).length > 0
      ) {
        this.startIdleTimer(open);
      } else if (open.tabs.size === 0) {
        void this.close(open).catch(showError);
      }
    }, IDLE_MS);
    open.idleTimer.unref();
  }

  /** The next get() makes a new document. */
  private forget(open: OpenArchive): void {
    const { document, key } = open;
    open.isClosed = true;
    clearTimeout(open.idleTimer);
    clearTimeout(open.rescueTimer);
    // Not for every document: an event makes VS Code open the archive again.
    const isVisible = document.write || document.hasUnsavedChanges;
    const uris = [...open.uris];
    if (document.changedAt !== undefined) {
      this.changeTimes.set(key, document.changedAt + 1);
    }
    this.removeAddresses(open);
    if (isVisible) {
      uris.forEach(([name, uri]) => open.uris.set(name, uri));
      this.changed(open, undefined, 'all');
      open.uris.clear();
    }
  }

  private async close(open: OpenArchive): Promise<void> {
    if (!open.isClosed) {
      this.forget(open);
    }
    [...open.disposables, ...open.watchers].forEach((item) => {
      item.dispose();
    });
    await removeBackups(this.root, open.document.workDirs);
    await open.document.dispose();
  }

  /** Removes work folders of old sessions. */
  async prune(now: number): Promise<void> {
    await pruneBackups(this.root, now);
    await pruneWorkDirs(this.root, now, await backedUpWorkDirs(this.root));
  }

  /** VS Code ends. Unsaved changes stay for the next start. */
  async shutdown(): Promise<void> {
    this.isShuttingDown = true;
    await this.renames.shutdown();
    const all = await Promise.allSettled(this.archives.values());
    await Promise.all(
      all.map(async (result) => {
        if (result.status === 'fulfilled') {
          clearTimeout(result.value.idleTimer);
          clearTimeout(result.value.rescueTimer);
          [...result.value.disposables, ...result.value.watchers].forEach((item) => {
            item.dispose();
          });
          await result.value.document.shutdown();
        }
      }),
    );
  }
}

class ArchiveEditorProvider implements vscode.CustomEditorProvider<ArchiveTab> {
  // One per view type: VS Code looks for the document only in the view type of the event.
  private readonly changes = new vscode.EventEmitter<ChangeEvent>();
  readonly onDidChangeCustomDocument = this.changes.event as vscode.Event<
    vscode.CustomDocumentEditEvent<ArchiveTab>
  >;

  constructor(
    private readonly viewType: string,
    private readonly registry: ArchiveRegistry,
  ) {}

  openCustomDocument(
    uri: vscode.Uri,
    { backupId }: vscode.CustomDocumentOpenContext,
  ): Promise<ArchiveTab> {
    return this.registry.openTab(uri, this.viewType, backupId, (event) => {
      this.changes.fire(event);
    });
  }

  resolveCustomEditor(tab: ArchiveTab, panel: vscode.WebviewPanel): void {
    this.registry.showPanel(tab, panel);
    panel.onDidDispose(() => {
      this.registry.closePanel(tab, panel);
    });
  }

  saveCustomDocument(tab: ArchiveTab, token: vscode.CancellationToken): Promise<void> {
    return this.registry.save(tab, token);
  }

  saveCustomDocumentAs(
    tab: ArchiveTab,
    target: vscode.Uri,
    token: vscode.CancellationToken,
  ): Promise<void> {
    return this.registry.saveAs(tab, target, token);
  }

  revertCustomDocument(tab: ArchiveTab): Promise<void> {
    return this.registry.revert(tab);
  }

  backupCustomDocument(tab: ArchiveTab): Promise<vscode.CustomDocumentBackup> {
    return this.registry.backup(tab);
  }
}

export function registerArchiveEditor(context: vscode.ExtensionContext): ArchiveRegistry {
  const registry = new ArchiveRegistry(context);
  for (const viewType of [DEFAULT_VIEW_TYPE, OPTION_VIEW_TYPE]) {
    context.subscriptions.push(
      vscode.window.registerCustomEditorProvider(
        viewType,
        new ArchiveEditorProvider(viewType, registry),
        {
          supportsMultipleEditorsPerDocument: false,
          // The view keeps its search, selection and scroll position in a hidden tab.
          webviewOptions: { retainContextWhenHidden: true },
        },
      ),
    );
  }
  // No waiting. The next start tries again.
  void registry.prune(Date.now()).catch(() => undefined);
  return registry;
}
