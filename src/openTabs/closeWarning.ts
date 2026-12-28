// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Warns the user when agents lose a file, because its tab is closed. Nothing here goes to an agent.
//
// VS Code can send a moved or replaced tab as several events. So this compares two looks at all tabs.

import * as path from 'node:path';

import * as vscode from 'vscode';

import { showError } from '../api/dialogs';
import { messageText } from '../archives/visibleText';
import { BOARD_FILES } from '../boards/boardFiles';
import { hiddenFromAgents } from '../boards/boardService';
import { isBridgeEnabled } from '../bridge/bridgeManager';
import { resolveAgentFile } from '../environment/agentFiles';
import { findEnvironmentFolders } from '../environment/detection';
import { exists, statType } from '../utils/folders';
import { WORKFLOW_FILES } from '../workflows/agent/workflowFiles';
import { neighborOf } from '../workflows/workflowService';
import { kindOfName } from './address';
import { closedTabs, type OpenTab } from './closedTabs';
import {
  containerPathOf,
  isSharingOn,
  SHARE_SETTING,
  type SharedFile,
  type SharedFiles,
} from './sharedFiles';

/** Below "aitoolbelt". */
const WARN_SETTING = 'openTabs.warnOnClose';
/** So long after the last change of the tabs. */
const WAIT_MS = 500;
/** The key of all tabs without a file, for example the settings. */
const NO_FILE = '';
/** The text editor, for "vscode.openWith". */
const TEXT_EDITOR = 'default';

interface LostFile {
  uri: vscode.Uri;
  /** Opens the file for agents again. For a workflow file, it can be the tab of the OpenAPI file. */
  tab: OpenTab;
}

function openTabOf({ input, isPreview }: vscode.Tab, column: number): OpenTab {
  if (input instanceof vscode.TabInputCustom) {
    return { key: input.uri.toString(), column, isPreview, viewType: input.viewType };
  }
  const key = input instanceof vscode.TabInputText ? input.uri.toString() : NO_FILE;
  return { key, column, isPreview };
}

const openTabs = (): OpenTab[] =>
  vscode.window.tabGroups.all.flatMap(({ tabs, viewColumn }) =>
    tabs.map((tab) => openTabOf(tab, viewColumn)),
  );

/**
 * What matters of the tabs. A terminal can change its title all the time: this must not start the wait
 * again. "isDirty" and "isActive": the text of a file can be another one now.
 */
const stateOfTabs = (): string =>
  JSON.stringify([
    openTabs(),
    vscode.window.tabGroups.all.map(({ tabs }) =>
      tabs.map(({ isDirty, isActive }) => [isDirty, isActive]),
    ),
  ]);

const warnsOnClose = (): boolean =>
  vscode.workspace.getConfiguration('aitoolbelt').get<boolean>(WARN_SETTING, true);

/** false also when the board cannot be read, for example because it is deleted. */
async function isHiddenBoard(uri: vscode.Uri): Promise<boolean> {
  if (kindOfName(uri.path) !== 'board' || (await statType(uri)) !== vscode.FileType.File) {
    return false;
  }
  try {
    const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    return hiddenFromAgents(text) !== undefined;
  } catch {
    return false;
  }
}

/** Can agents of this environment use the file also without a tab? */
async function isUsableWithoutTab(environment: vscode.Uri, uri: vscode.Uri): Promise<boolean> {
  const containerPath = containerPathOf(environment, uri);
  const kind = kindOfName(uri.path);
  if (containerPath === undefined || kind === 'api') {
    return containerPath !== undefined;
  }
  const files = kind === 'board' ? BOARD_FILES : WORKFLOW_FILES;
  // Also a missing file: a deleted board of .aitools is not gone because of its tab.
  return (await resolveAgentFile(environment, containerPath, files, true)).ok;
}

class CloseWarning implements vscode.Disposable {
  private readonly listeners: vscode.Disposable[];
  private timer: NodeJS.Timeout | undefined;
  private state = stateOfTabs();
  /** The tabs at the last check. */
  private tabs = openTabs();
  /** Keys of the tabs whose files agents could use. A file stays here when its text is broken later. */
  private shared = new Set<string>();
  private lastCheck: Promise<void> = Promise.resolve();
  private isDisposed = false;

  constructor(private readonly files: SharedFiles) {
    const changed = (): void => {
      const state = stateOfTabs();
      if (state !== this.state) {
        this.state = state;
        this.checkLater();
      }
    };
    this.listeners = [
      vscode.window.tabGroups.onDidChangeTabs(changed),
      vscode.window.tabGroups.onDidChangeTabGroups(changed),
      vscode.workspace.onDidRenameFiles(({ files: renamed }) => {
        for (const { oldUri, newUri } of renamed) {
          this.rename(oldUri.toString(), newUri.toString());
        }
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        this.checkLater();
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        // The files of the tabs that are open already must be known.
        if (event.affectsConfiguration(`aitoolbelt.${SHARE_SETTING}`)) {
          this.checkLater();
        }
      }),
    ];
    this.check();
  }

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.timer);
    this.listeners.forEach((listener) => {
      listener.dispose();
    });
  }

  private checkLater(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.check();
    }, WAIT_MS);
  }

  /** One after the other: a file that closes during a read must still be known in the next check. */
  private check(): void {
    // A failed check is not shown: the user did not start it, and it changes no file and no right of an
    // agent. At most one warning is missing, and the next change of a tab checks again.
    this.lastCheck = this.lastCheck.then(() => this.compare()).catch(() => undefined);
  }

  /**
   * The file, or all files below the folder, have another key now. With another kind, agents lost the file
   * at the rename and not when its tab closes.
   */
  private rename(from: string, to: string): void {
    const renamed = (key: string): string =>
      key === from || key.startsWith(from + '/') ? to + key.slice(from.length) : key;
    this.tabs = this.tabs.map((tab) => ({ ...tab, key: renamed(tab.key) }));
    this.shared = new Set(
      [...this.shared].filter((key) => kindOfName(renamed(key)) === kindOfName(key)).map(renamed),
    );
  }

  private async compare(): Promise<void> {
    const now = openTabs();
    const closed = closedTabs(this.tabs, now).filter(({ key }) => this.shared.has(key));
    this.tabs = now;
    const files = await this.files.files();
    const added: string[] = [];
    for (const { uri } of files) {
      if (!(await isHiddenBoard(uri))) {
        added.push(uri.toString());
      }
    }
    const open = new Set(this.tabs.map(({ key }) => key));
    this.shared = new Set([...[...this.shared].filter((key) => open.has(key)), ...added]);

    if (closed.length === 0 || !this.canWarn()) {
      return;
    }
    const lost = await this.lostFiles(closed, files);
    const there = await this.keysOnDisk(lost);
    // The reads took some time: the user can have opened a file again.
    const openNow = new Set(openTabs().map(({ key }) => key));
    const stillLost = lost.filter(
      ({ uri, tab }) => !openNow.has(tab.key) && !openNow.has(uri.toString()),
    );
    if (stillLost.length > 0 && this.canWarn()) {
      const tabs = stillLost.map(({ tab }) => tab).filter(({ key }) => there.has(key));
      // Not awaited: the next check must not wait for the answer of the user.
      void this.warn(stillLost, tabs).catch(showError);
    }
  }

  private canWarn(): boolean {
    return !this.isDisposed && isSharingOn() && isBridgeEnabled() && warnsOnClose();
  }

  /** "files": the ones that agents can still use because of a tab. */
  private async lostFiles(
    closed: readonly OpenTab[],
    files: readonly SharedFile[],
  ): Promise<LostFile[]> {
    const environments = await findEnvironmentFolders();
    if (environments.length === 0) {
      return [];
    }
    const isUsable = async (uri: vscode.Uri): Promise<boolean> => {
      const checks = environments.map((folder) => isUsableWithoutTab(folder.uri, uri));
      return (await Promise.all(checks)).includes(true);
    };
    const isStillShared = (uri: vscode.Uri): boolean =>
      files.some((file) => file.uri.toString() === uri.toString());

    const lost: LostFile[] = [];
    for (const tab of closed) {
      let uri = vscode.Uri.parse(tab.key);
      if (kindOfName(uri.path) === 'api' && (await isUsable(uri))) {
        // Agents lose only the workflow file beside it. A link was never shared.
        uri = neighborOf(uri);
        if ((await statType(uri)) !== vscode.FileType.File) {
          continue;
        }
      }
      if (!isStillShared(uri) && !(await isUsable(uri)) && !(await isHiddenBoard(uri))) {
        lost.push({ uri, tab });
      }
    }
    return lost;
  }

  /** Keys of the closed tabs whose files are still there. */
  private async keysOnDisk(lost: readonly LostFile[]): Promise<Set<string>> {
    const keys = lost.map(({ tab }) => tab.key);
    const checks = await Promise.all(keys.map((key) => exists(vscode.Uri.parse(key))));
    return new Set(keys.filter((_key, index) => checks[index]));
  }

  private async warn(lost: readonly LostFile[], tabs: readonly OpenTab[]): Promise<void> {
    const names = new Map(lost.map(({ uri }) => [uri.toString(), path.posix.basename(uri.path)]));
    const [name = ''] = names.values();
    const text =
      names.size === 1
        ? vscode.l10n.t('Agents cannot use {0} any more, because its tab is closed.', name)
        : vscode.l10n.t(
            'Agents cannot use {0} files any more, because their tabs are closed.',
            names.size,
          );
    const openAgain = vscode.l10n.t('Open Again');
    const never = vscode.l10n.t("Don't Show Again");
    const answer = await vscode.window.showWarningMessage(
      messageText(text),
      ...(tabs.length === 0 ? [] : [openAgain]),
      never,
    );
    if (answer === never) {
      await vscode.workspace
        .getConfiguration('aitoolbelt')
        .update(WARN_SETTING, false, vscode.ConfigurationTarget.Global);
    } else if (answer === openAgain) {
      await openAll(tabs);
    }
  }
}

async function openAll(tabs: readonly OpenTab[]): Promise<void> {
  for (const { key, column, viewType = TEXT_EDITOR } of tabs) {
    const isThere = vscode.window.tabGroups.all.some(
      (group) => (group.viewColumn as number) === column,
    );
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.parse(key), viewType, {
      viewColumn: isThere ? column : vscode.ViewColumn.Active,
      // As a preview, the next file would take its place.
      preview: false,
    });
  }
}

export function registerCloseWarning(context: vscode.ExtensionContext, shared: SharedFiles): void {
  context.subscriptions.push(new CloseWarning(shared));
}
