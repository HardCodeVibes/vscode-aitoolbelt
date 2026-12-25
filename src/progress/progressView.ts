// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { OPEN_COMMAND_ID } from '../commands/openCodingEnvironment';
import { findEnvironmentFolders } from '../environment/detection';
import { HANDOVER_VIEW_TYPE } from '../handovers/format';
import { openWebUrl } from '../utils/openUrl';
import { webviewHtml } from '../utils/webviewHtml';
import { cardStatus } from './model';
import {
  PROGRESS_STRINGS,
  isProgressMessage,
  type ProgressFromWebview,
  type ProgressToWebview,
} from './protocol';
import type { ProgressStore } from './store';
import type { ProgressRecord } from './types';
import { buildView, waitingCount } from './viewModel';
import { focusEnvironment } from './windowFocus';

export const PROGRESS_VIEW_ID = 'aitoolbelt.progress';
export const SHOW_PROGRESS_COMMAND_ID = 'aitoolbelt.showProgress';

/** The minutes on the cards change without an event. */
const REFRESH_MS = 60_000;

/** The view "AI Progress" of the sidebar, its badge, and the status bar item. */
class ProgressView implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private viewDisposables: vscode.Disposable[] = [];
  private readonly disposables: { dispose(): unknown }[];
  private readonly status: vscode.StatusBarItem;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: ProgressStore,
  ) {
    this.status = vscode.window.createStatusBarItem(
      'aitoolbelt.progressWaiting',
      vscode.StatusBarAlignment.Left,
    );
    this.status.name = vscode.l10n.t('AI Progress');
    this.status.command = SHOW_PROGRESS_COMMAND_ID;
    this.timer = setInterval(() => {
      if (this.store.all().some((record) => cardStatus(record) === 'running')) {
        void this.postState();
      }
    }, REFRESH_MS);
    this.disposables = [
      this.status,
      store.onDidChange(() => {
        this.update();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void this.postState();
      }),
    ];
    this.update();
  }

  dispose(): void {
    clearInterval(this.timer);
    [...this.viewDisposables, ...this.disposables].forEach((d) => {
      d.dispose();
    });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.viewDisposables.forEach((d) => {
      d.dispose();
    });
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };
    this.viewDisposables = [
      view.webview.onDidReceiveMessage((message: unknown) => {
        if (isProgressMessage(message)) {
          void this.handleMessage(message).catch((error: unknown) => {
            void vscode.window.showErrorMessage(
              vscode.l10n.t(
                'AI ToolBelt: {0}',
                error instanceof Error ? error.message : String(error),
              ),
            );
          });
        }
      }),
      view.onDidChangeVisibility(() => {
        if (view.visible) {
          void this.store.refresh().catch(() => undefined);
        }
      }),
      view.onDidDispose(() => {
        if (this.view === view) {
          this.view = undefined;
        }
      }),
    ];
    view.webview.html = webviewHtml(
      this.extensionUri,
      view.webview,
      'progress',
      vscode.l10n.t('AI Progress'),
      PROGRESS_STRINGS,
    );
    this.update();
  }

  post(message: ProgressToWebview): void {
    if (this.view?.visible === true) {
      // The view can close while we send.
      void Promise.resolve(this.view.webview.postMessage(message)).catch(() => undefined);
    }
  }

  private update(): void {
    const count = waitingCount(this.store.all());
    const text =
      count === 1
        ? vscode.l10n.t('1 agent waits for you')
        : vscode.l10n.t('{0} agents wait for you', count);
    if (this.view) {
      this.view.badge = count === 0 ? undefined : { value: count, tooltip: text };
    }
    this.status.text = `$(bell-dot) ${text}`;
    if (count === 0) {
      this.status.hide();
    } else {
      this.status.show();
    }
    void this.postState();
  }

  private async postState(): Promise<void> {
    if (this.view?.visible !== true) {
      return;
    }
    const canOpenEnvironment = (await findEnvironmentFolders()).length > 0;
    this.post({
      type: 'state',
      environments: buildView(
        this.store.all(),
        (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.toString()),
        Date.now(),
      ),
      canOpenEnvironment,
    });
  }

  private async handleMessage(message: ProgressFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.postState();
        return;
      case 'openEnvironment':
        await vscode.commands.executeCommand(OPEN_COMMAND_ID);
        return;
      case 'focusEnvironment': {
        const records = this.store.all().filter((r) => r.environment.uri === message.key);
        const newest = records.sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (newest) {
          await focusEnvironment(newest);
        }
        return;
      }
    }
    // The WebView only names a card. Everything else comes from the store.
    const record = this.store.all().find((r) => r.id === message.id);
    if (!record) {
      return;
    }
    switch (message.type) {
      case 'focusCard':
        await focusEnvironment(record);
        return;
      case 'openLink': {
        const { taskId } = message;
        await openWebUrl(
          taskId === undefined ? record.url : record.tasks.find((task) => task.id === taskId)?.url,
        );
        return;
      }
      case 'openHandover':
        await openHandover(record);
        return;
      case 'remove':
        await this.remove(record);
        return;
    }
  }

  private async remove(record: ProgressRecord): Promise<void> {
    if (record.closedAt === undefined) {
      const remove = vscode.l10n.t('Remove');
      const answer = await vscode.window.showWarningMessage(
        vscode.l10n.t('Remove "{0}" from the list?', record.title),
        {
          modal: true,
          detail: vscode.l10n.t('The agent does not stop, but its progress is not shown any more.'),
        },
        remove,
      );
      if (answer !== remove) {
        return;
      }
    }
    await this.store.remove(record.id);
  }
}

async function openHandover(record: ProgressRecord): Promise<void> {
  if (record.handover === undefined) {
    return;
  }
  const uri = vscode.Uri.parse(record.handover, true);
  try {
    await vscode.workspace.fs.stat(uri);
  } catch {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('The handover file does not exist any more.'),
    );
    return;
  }
  await vscode.commands.executeCommand('vscode.openWith', uri, HANDOVER_VIEW_TYPE);
}

export function registerProgressView(
  context: vscode.ExtensionContext,
  store: ProgressStore,
): { collapseAll(): void } {
  const view = new ProgressView(context.extensionUri, store);
  context.subscriptions.push(
    view,
    vscode.window.registerWebviewViewProvider(PROGRESS_VIEW_ID, view),
  );
  return {
    collapseAll: () => {
      view.post({ type: 'collapseAll' });
    },
  };
}
