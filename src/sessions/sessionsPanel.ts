// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomBytes } from 'node:crypto';

import * as vscode from 'vscode';

import { SERVICE_NAME } from '../environment/compose';
import { openContainerTerminal, prepareEnvironment } from '../environment/openFlow';
import { runCommand } from '../utils/exec';
import {
  SESSION_AGENT_LABELS,
  buildSessionViews,
  resumeCommand,
  type AgentSession,
  type CollectResult,
  type SessionView,
} from './model';
import {
  WEBVIEW_STRINGS,
  isFromWebviewMessage,
  type FromWebviewMessage,
  type ToWebviewMessage,
} from './protocol';
import {
  SETTINGS_USER_FILE,
  parseSettingsFile,
  readSessionSettings,
  stringifySettingsFile,
  updateSessionSettings,
} from './settings';

const VIEW_TYPE = 'aitoolbelt.codingSessions';
const COLLECT_TIMEOUT_MS = 120_000;

/** The "Coding Sessions" editor tab. One tab per environment folder. */
export class SessionsPanel {
  private static readonly panels = new Map<string, SessionsPanel>();

  private sessions: AgentSession[] = [];
  private warnings: string[] = [];
  private loaded = false;
  private loading: Promise<void> | undefined;
  /** Changes of settings.user.json run one after the other, so no change is lost. */
  private writeQueue: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly disposables: vscode.Disposable[] = [];

  /** Shows the tab for the folder. Creates it if needed. */
  static show(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder): void {
    const key = folder.uri.toString();
    const existing = SessionsPanel.panels.get(key);
    if (existing) {
      existing.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      vscode.l10n.t('Coding Sessions'),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      },
    );
    SessionsPanel.panels.set(key, new SessionsPanel(context, folder, panel));
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly folder: vscode.WorkspaceFolder,
    private readonly panel: vscode.WebviewPanel,
  ) {
    panel.iconPath = new vscode.ThemeIcon('history');
    panel.webview.html = this.renderHtml();
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => {
        if (isFromWebviewMessage(message)) {
          void this.handleMessage(message).catch((error: unknown) => {
            // A failed load must end the "Loading" state; a failed change keeps the list.
            const isLoad = message.type === 'ready' || message.type === 'refresh';
            this.showError(error, isLoad);
          });
        }
      }),
      panel.onDidDispose(() => {
        this.dispose();
      }),
    );
  }

  private dispose(): void {
    this.disposed = true;
    SessionsPanel.panels.delete(this.folder.uri.toString());
    this.disposables.forEach((d) => {
      d.dispose();
    });
  }

  private async handleMessage(message: FromWebviewMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        // The WebView is (re)loaded: send what we have, or load it the first time.
        if (this.loaded) {
          await this.postSessions();
        } else {
          await this.load();
        }
        return;
      case 'refresh':
        await this.load();
        return;
      case 'setFavorite':
        await this.changeSettings(message.key, { favorite: message.favorite });
        return;
      case 'rename':
        await this.changeSettings(message.key, { title: message.title });
        return;
      case 'resetTitle':
        await this.changeSettings(message.key, { title: undefined });
        return;
      case 'resume':
        await this.resume(message.key);
        return;
      case 'copyId': {
        const session = this.find(message.key);
        if (session) {
          await vscode.env.clipboard.writeText(session.id);
          vscode.window.setStatusBarMessage(vscode.l10n.t('Session ID copied.'), 3000);
        }
        return;
      }
    }
  }

  /** Loads the sessions from the container. Runs only once at a time. */
  private load(): Promise<void> {
    this.loading ??= this.doLoad().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    await this.post({ type: 'loading' });
    if (!(await prepareEnvironment(this.context, this.folder))) {
      await this.post({
        type: 'error',
        message: vscode.l10n.t('The coding environment is not running.'),
      });
      return;
    }

    const script = new TextDecoder().decode(
      await vscode.workspace.fs.readFile(
        vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'collector.js'),
      ),
    );
    const result = await runCommand(
      'docker',
      ['compose', 'exec', '-T', SERVICE_NAME, 'node', '-'],
      { cwd: this.folder.uri.fsPath, timeoutMs: COLLECT_TIMEOUT_MS, input: script },
    );
    if (result.exitCode !== 0) {
      await this.post({
        type: 'error',
        message: vscode.l10n.t(
          'Could not read the sessions: {0}',
          result.stderr.trim() || `exit code ${String(result.exitCode)}`,
        ),
      });
      return;
    }

    const data = JSON.parse(result.stdout) as CollectResult;
    this.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    this.warnings = (Array.isArray(data.errors) ? data.errors : []).map((e) =>
      vscode.l10n.t('{0}: {1}', SESSION_AGENT_LABELS[e.agent], e.message),
    );
    this.loaded = true;
    await this.postSessions();
  }

  private async postSessions(): Promise<void> {
    // A broken settings file must not hide the list: show it without own titles, with a warning.
    let settings: Record<string, unknown> = {};
    const warnings = [...this.warnings];
    try {
      settings = await this.readSettings();
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
    }
    await this.post({
      type: 'sessions',
      sessions: buildSessionViews(this.sessions, readSessionSettings(settings)),
      warnings,
    });
  }

  private find(key: string): SessionView | undefined {
    return buildSessionViews(this.sessions, {}).find((s) => s.key === key);
  }

  private async resume(key: string): Promise<void> {
    const session = this.find(key);
    if (!session) {
      return;
    }
    if (!(await prepareEnvironment(this.context, this.folder))) {
      return;
    }
    const settings = readSessionSettings(await this.readSettings().catch(() => ({})));
    const title = settings[key]?.title ?? session.title;
    const { cwd, command } = resumeCommand(session);
    openContainerTerminal(this.folder, {
      name: `${SESSION_AGENT_LABELS[session.agent]}: ${title}`,
      command,
      cwd,
    });
  }

  private settingsUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.folder.uri, SETTINGS_USER_FILE);
  }

  /**
   * Reads settings.user.json. Only a missing file is `{}`. Every other error throws, so a file
   * that cannot be read is never overwritten.
   */
  private async readSettings(): Promise<Record<string, unknown>> {
    let text: string;
    try {
      text = new TextDecoder().decode(await vscode.workspace.fs.readFile(this.settingsUri()));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        return {};
      }
      throw error;
    }
    try {
      return parseSettingsFile(text);
    } catch (error) {
      throw new Error(
        vscode.l10n.t(
          '{0} is not valid JSON. Fix the file first. ({1})',
          SETTINGS_USER_FILE,
          error instanceof Error ? error.message : String(error),
        ),
        { cause: error },
      );
    }
  }

  private async changeSettings(
    key: string,
    change: { title?: string | undefined; favorite?: boolean },
  ): Promise<void> {
    if (!this.find(key)) {
      return; // only sessions that we know
    }
    const write = this.writeQueue.then(async () => {
      const settings = updateSessionSettings(await this.readSettings(), key, change);
      await vscode.workspace.fs.writeFile(
        this.settingsUri(),
        new TextEncoder().encode(stringifySettingsFile(settings)),
      );
    });
    // The queue goes on after a failed write; this call still gets the error.
    this.writeQueue = write.catch(() => undefined);
    try {
      await write;
    } finally {
      // Also after an error: the list shows what is really in the file.
      await this.postSessions();
    }
  }

  private showError(error: unknown, toWebview: boolean): void {
    if (this.disposed) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', message));
    if (toWebview) {
      void this.post({ type: 'error', message });
    }
  }

  /** Sends a message to the WebView. Does nothing when the tab is closed. */
  private async post(message: ToWebviewMessage): Promise<void> {
    if (this.disposed) {
      return;
    }
    try {
      await this.panel.webview.postMessage(message);
    } catch {
      // The tab was closed while we sent the message.
    }
  }

  private renderHtml(): string {
    const webview = this.panel.webview;
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    const nonce = randomBytes(16).toString('base64');
    const strings = Object.fromEntries(WEBVIEW_STRINGS.map((text) => [text, vscode.l10n.t(text)]));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('codicons', 'codicon.css')}" id="vscode-codicon-stylesheet" nonce="${nonce}">
  <link rel="stylesheet" href="${asset('webview', 'sessions-style.css')}" nonce="${nonce}">
  <title>${vscode.l10n.t('Coding Sessions')}</title>
</head>
<body>
  <div id="root" data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script nonce="${nonce}" src="${asset('webview', 'sessions.js')}"></script>
</body>
</html>`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
