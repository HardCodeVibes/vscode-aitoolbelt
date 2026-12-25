// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The tabs of one archive in this window, and what VS Code knows about them.

import type * as vscode from 'vscode';

import type { ArchiveDocument } from './archiveDocument';
import type { ArchivePanel } from './archivePanel';
import type { AutoSaveConsent } from './dialogs';
import { EditorDirtyState } from './editorDirtyState';

export type ChangeEvent =
  vscode.CustomDocumentEditEvent<ArchiveTab> | vscode.CustomDocumentContentChangeEvent<ArchiveTab>;

/** One tab of an archive. VS Code has its own list of edits for each tab. */
export class ArchiveTab implements vscode.CustomDocument {
  readonly dirtyState: EditorDirtyState;
  /** VS Code takes events of the tab only after it had a panel. */
  isResolved = false;
  /** Undefined when the user cannot see the tab anymore. */
  panel: vscode.WebviewPanel | undefined;
  /** The user reverted, or saved the changes to another file. The tab may close without them. */
  isDiscarded = false;
  /** Its address was renamed. VS Code closes it soon, and opens a new tab. */
  isMoved = false;
  view: ArchivePanel | undefined;

  constructor(
    readonly uri: vscode.Uri,
    /** Another one when the address does not lead to the same file anymore. */
    public open: OpenArchive,
    readonly viewType: string,
    readonly fire: (event: ChangeEvent) => void,
    fromBackup: boolean,
    private readonly onDispose: (tab: ArchiveTab) => void,
  ) {
    this.dirtyState = new EditorDirtyState(fromBackup);
  }

  dispose(): void {
    this.onDispose(this);
  }
}

/** One archive with all its tabs in this window. */
export class OpenArchive {
  readonly tabs = new Set<ArchiveTab>();
  readonly uris = new Map<string, vscode.Uri>();
  readonly disposables: vscode.Disposable[] = [];
  watchers: vscode.Disposable[] = [];
  /** The tab that the user used last. It gets the new edits. */
  current: ArchiveTab | undefined;
  idleTimer: NodeJS.Timeout | undefined;
  rescueTimer: NodeJS.Timeout | undefined;
  isClosed = false;
  /** VS Code marks the tab as saved during a rename, and closes it without a question. */
  isRenaming = false;
  /** The user decides about the changes of two tabs. */
  isAsking = false;
  readonly autoSave: AutoSaveConsent = { hasAgreed: false };
  /** Counts the changes, to know if there is a new one since the user refused auto save. */
  version = 0;
  refusedVersion: number | undefined;
  /** All saves at the same time wait for one answer. */
  autoSaveAnswer: Promise<boolean> | undefined;
  /** The message about a refused auto save is visible, or was closed a moment ago. */
  isNotSavedShown = false;
  viewType: string | undefined;
  /** For an archive from another place: how its source looked when it was read. */
  sourceMark: string | undefined;
  /** Runs when the archive has a panel. */
  onPanel: (() => void) | undefined;
  /** All changes at the same time wait for one tab. */
  waitForTab: Promise<void> | undefined;

  constructor(
    /** The path of the real file. */
    public key: string,
    readonly document: ArchiveDocument,
  ) {}

  get lastUri(): vscode.Uri | undefined {
    return [...this.uris.values()].at(-1);
  }

  get hasPanel(): boolean {
    return [...this.tabs].some((tab) => tab.panel !== undefined && !tab.isMoved);
  }

  /** Does VS Code take events of this archive, in a tab that the user has? */
  get canTakeChanges(): boolean {
    return !this.isClosed && this.hasPanel && this.target !== undefined;
  }

  /** The tab for the next event, or undefined when VS Code knows no tab yet. */
  get target(): ArchiveTab | undefined {
    const known = [...this.tabs].filter((tab) => tab.isResolved && !tab.isMoved);
    return known.find((tab) => tab === this.current) ?? known[0];
  }

  /** A tab must never look saved while there are unsaved changes. */
  keepDirty(tab = this.target): void {
    const { document, tabs, isClosed, isRenaming, isAsking } = this;
    if (
      tab !== undefined &&
      document.hasUnsavedChanges &&
      !document.isSaving &&
      !(isClosed || isRenaming || isAsking) &&
      ![...tabs].some((other) => other.isResolved && other.dirtyState.dirty)
    ) {
      tab.isDiscarded = false;
      tab.dirtyState.force();
      tab.fire({ document: tab });
    }
  }
}
