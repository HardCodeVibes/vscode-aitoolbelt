// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The WebView panel of a running AI app. One panel per app; the HTML comes from panelHtml.ts.
// An open panel can load a new version in place (run again, hot reload, Review and Reload).
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { ScriptError } from '../prompts/scriptRunner';
import { translateErrorText } from '../prompts/translate';
import { dispatchAppMessage } from './dispatch';
import type { AppEditor } from './editorHost';
import {
  MAX_RELOADS,
  RELOAD_DEBOUNCE_MS,
  RELOAD_WINDOW_MS,
  ReloadLimiter,
  reloadAction,
} from './hotReload';
import { buildAppHtml, type AppPanelInfo } from './panelHtml';
import { APP_RUNTIME_STRINGS, isFromAppMessage, type ToAppMessage } from './protocol';

const VIEW_TYPE = 'aitoolbelt.app';

/** The setting `aitoolbelt.apps.hotReload` (off by default: the user turns it on). */
export const HOT_RELOAD_SECTION = 'aitoolbelt';
export const HOT_RELOAD_SETTING = 'apps.hotReload';

function hotReloadEnabled(): boolean {
  return vscode.workspace
    .getConfiguration(HOT_RELOAD_SECTION)
    .get<boolean>(HOT_RELOAD_SETTING, false);
}

/** One built version of an app. A reload replaces it. */
export interface AppVersion {
  /** The content hash of the app files of this version. */
  hash: string;
  title: string;
  iconUri?: vscode.Uri;
  /** The folder with the app files (also a local resource root of the WebView). */
  appRoot: vscode.Uri;
  app: AppPanelInfo;
  /** The built view.tsx, or the text of the build errors. */
  content: { bundle: { jsUri: vscode.Uri; cssUri?: vscode.Uri } } | { errorText: string };
  /** Loads editor.ts. Called once per version. */
  loadEditor(): Promise<AppEditor | undefined>;
}

/** The app on disk that the hot reload watches. Review panels have none. */
export interface AppWatch {
  /** The ORIGINAL app folder, or the .ai-app file (never the snapshot). */
  uri: vscode.Uri;
  isFile: boolean;
  /** True: an agent can write the app. A change asks for a review instead of a reload. */
  agentWritable: boolean;
  /**
   * Reads and builds the app again. 'review' asks for the approval of the new hash first.
   * Returns undefined when nothing changed (same hash) or the user canceled.
   */
  refresh(mode: 'auto' | 'review', currentHash: string): Promise<AppVersion | undefined>;
}

export interface AppPanelOptions {
  /** One panel per key (the app URI, or the review folder). */
  key: string;
  /** The folder with the built bundle files (a local resource root of the WebView). */
  bundlesRoot: vscode.Uri;
  version: AppVersion;
  watch?: AppWatch;
  output: vscode.LogOutputChannel;
}

/** The text of an error of editor.ts, with the place in the file when it is known. */
export function appErrorText(error: unknown): string {
  const text = translateErrorText(vscode.l10n, error);
  if (error instanceof ScriptError && error.file !== undefined) {
    const place = [error.file, error.line, error.column]
      .filter((part) => part !== undefined)
      .join(':');
    return `${place}: ${text}`;
  }
  return text;
}

function isRunning(version: AppVersion): boolean {
  return 'bundle' in version.content;
}

export class AppPanel {
  private static readonly panels = new Map<string, AppPanel>();
  private readonly disposables: vscode.Disposable[] = [];
  private editor: Promise<AppEditor | undefined>;
  private version: AppVersion;
  private ready = false;
  /** Errors that come before the app is mounted. They are sent after 'ready'. */
  private readonly pendingErrors: string[] = [];
  private disposed = false;
  private readonly limiter = new ReloadLimiter(MAX_RELOADS, RELOAD_WINDOW_MS);
  private readonly changed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** One refresh at a time. A change while it runs starts one more after it. */
  private refreshing = false;
  private refreshAgain = false;

  /**
   * Shows the open panel of the app and returns true. A panel that shows build errors is closed
   * instead (returns false), so a new run builds the app again.
   */
  static reveal(key: string): boolean {
    const open = AppPanel.panels.get(key);
    if (!open) {
      return false;
    }
    if (open.failed) {
      open.panel.dispose();
      return false;
    }
    open.panel.reveal();
    return true;
  }

  /** The open panel of the app, if there is one. */
  static get(key: string): AppPanel | undefined {
    return AppPanel.panels.get(key);
  }

  static show(context: vscode.ExtensionContext, options: AppPanelOptions): void {
    AppPanel.panels.get(options.key)?.panel.dispose();
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      options.version.title,
      vscode.ViewColumn.Active,
      AppPanel.webviewOptions(context, options, options.version),
    );
    AppPanel.panels.set(options.key, new AppPanel(context, panel, options));
  }

  private static webviewOptions(
    context: vscode.ExtensionContext,
    options: AppPanelOptions,
    version: AppVersion,
  ): vscode.WebviewPanelOptions & vscode.WebviewOptions {
    return {
      enableScripts: isRunning(version),
      retainContextWhenHidden: true,
      localResourceRoots: [
        vscode.Uri.joinPath(context.extensionUri, 'dist'),
        version.appRoot,
        options.bundlesRoot,
      ],
    };
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly options: AppPanelOptions,
  ) {
    this.version = options.version;
    panel.iconPath = this.version.iconUri ?? new vscode.ThemeIcon('window');
    panel.webview.html = this.renderHtml();
    this.editor = this.failed ? Promise.resolve(undefined) : this.startEditor();
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => {
        void this.onMessage(message);
      }),
      panel.onDidDispose(() => {
        void this.dispose();
      }),
    );
    if (options.watch) {
      this.watch(options.watch);
    }
  }

  /** The content hash of the version that the panel shows. */
  get hash(): string {
    return this.version.hash;
  }

  /** True when the panel shows build errors instead of the app. */
  get failed(): boolean {
    return !isRunning(this.version);
  }

  revealPanel(): void {
    this.panel.reveal();
  }

  /**
   * Loads a new version in place. A build error keeps a running old version and shows a banner.
   * Same app folder: the WebView swaps the bundle (getState survives). Else: new HTML.
   */
  async reload(next: AppVersion): Promise<void> {
    if (this.disposed) {
      return;
    }
    const previous = this.version;
    if (!isRunning(next) && isRunning(previous)) {
      const text = 'errorText' in next.content ? next.content.errorText : '';
      this.options.output.error(
        `${previous.app.name}: the new version could not be built.\n${text}`,
      );
      this.showBanner(text);
      return;
    }
    this.version = next;
    // The old editor.ts closes first, then the new one loads (it clears the require cache).
    const oldEditor = this.editor;
    this.editor = this.swapEditor(oldEditor, isRunning(next));
    this.ready = false;
    this.panel.title = next.title;
    this.panel.iconPath = next.iconUri ?? new vscode.ThemeIcon('window');
    const sameRoot = previous.appRoot.toString() === next.appRoot.toString();
    if (sameRoot && isRunning(previous) && 'bundle' in next.content) {
      const webview = this.panel.webview;
      const bundle = next.content.bundle;
      await this.post({
        type: 'reload',
        js: webview.asWebviewUri(bundle.jsUri).toString(),
        ...(bundle.cssUri === undefined
          ? {}
          : { css: webview.asWebviewUri(bundle.cssUri).toString() }),
      });
      return;
    }
    // Other folder (a new snapshot) or a change between error and app: new roots, new HTML.
    this.panel.webview.options = AppPanel.webviewOptions(this.context, this.options, next);
    this.panel.webview.html = this.renderHtml();
  }

  private async swapEditor(
    oldEditor: Promise<AppEditor | undefined>,
    start: boolean,
  ): Promise<AppEditor | undefined> {
    await this.closeEditor(oldEditor);
    return start ? this.startEditor() : undefined;
  }

  private async closeEditor(editor: Promise<AppEditor | undefined>): Promise<void> {
    try {
      await (await editor)?.onClose();
    } catch (error) {
      const text = appErrorText(error);
      this.options.output.error(`${this.version.app.name}: ${text}`);
      void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', text));
    }
  }

  private watch(watch: AppWatch): void {
    const pattern = watch.isFile
      ? new vscode.RelativePattern(
          vscode.Uri.file(path.dirname(watch.uri.fsPath)),
          path.basename(watch.uri.fsPath),
        )
      : new vscode.RelativePattern(watch.uri, '**/*');
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const onChange = (uri: vscode.Uri): void => {
      this.collect(watch, uri);
    };
    this.disposables.push(
      watcher,
      watcher.onDidCreate(onChange),
      watcher.onDidChange(onChange),
      watcher.onDidDelete(onChange),
      new vscode.Disposable(() => {
        if (this.timer !== undefined) {
          clearTimeout(this.timer);
          this.timer = undefined;
        }
      }),
    );
  }

  /** Collects changes for RELOAD_DEBOUNCE_MS, then reacts once. */
  private collect(watch: AppWatch, uri: vscode.Uri): void {
    if (this.disposed) {
      return;
    }
    this.changed.add(
      watch.isFile ? path.basename(uri.fsPath) : path.relative(watch.uri.fsPath, uri.fsPath),
    );
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.onChanged(watch);
    }, RELOAD_DEBOUNCE_MS);
  }

  private onChanged(watch: AppWatch): void {
    const changedPaths = [...this.changed];
    this.changed.clear();
    const action = reloadAction({
      agentWritable: watch.agentWritable,
      review: false,
      hotReload: hotReloadEnabled(),
      changedPaths,
    });
    if (action === 'askReview') {
      void this.post({ type: 'changed' });
      return;
    }
    if (action === 'reload') {
      this.hotReload(watch);
    }
  }

  /** Loop guard first, then read, build and reload. */
  private hotReload(watch: AppWatch): void {
    const wasPaused = this.limiter.paused;
    if (!this.limiter.tryReload(Date.now())) {
      if (!wasPaused) {
        this.options.output.warn(
          `${this.version.app.name}: hot reload is paused, the app changed too often.`,
        );
        void this.post({ type: 'paused' });
      }
      return;
    }
    void this.refresh(watch, 'auto');
  }

  private async refresh(watch: AppWatch, mode: 'auto' | 'review'): Promise<void> {
    if (this.refreshing) {
      // A review always waits for the user; an automatic one runs again after this one.
      this.refreshAgain ||= mode === 'auto';
      return;
    }
    this.refreshing = true;
    try {
      const next = await watch.refresh(mode, this.version.hash);
      if (next !== undefined) {
        await this.reload(next);
      }
    } catch (error) {
      const text = appErrorText(error);
      this.options.output.error(`${this.version.app.name}: ${text}`);
      this.showBanner(text);
    } finally {
      this.refreshing = false;
    }
    if (this.refreshAgain && !this.disposed) {
      this.refreshAgain = false;
      await this.refresh(watch, 'auto');
    }
  }

  private startEditor(): Promise<AppEditor | undefined> {
    const version = this.version;
    return version.loadEditor().catch((error: unknown) => {
      this.report(error);
      return undefined;
    });
  }

  private async onMessage(message: unknown): Promise<void> {
    if (!isFromAppMessage(message)) {
      return;
    }
    if (message.type === 'ready') {
      this.ready = true;
      for (const text of this.pendingErrors.splice(0)) {
        void this.post({ type: 'error', text });
      }
      return;
    }
    if (message.type === 'reviewAndReload') {
      if (this.options.watch) {
        await this.refresh(this.options.watch, 'review');
      }
      return;
    }
    if (message.type === 'resumeReload') {
      this.limiter.resume();
      // Changes while paused were dropped: look once more (same hash: nothing happens).
      if (this.options.watch && !this.options.watch.agentWritable && hotReloadEnabled()) {
        this.hotReload(this.options.watch);
      }
      return;
    }
    await dispatchAppMessage(
      await this.editor,
      message,
      (m) => this.post(m),
      (error) => {
        this.report(error);
      },
    );
  }

  private async post(message: ToAppMessage): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    try {
      return await this.panel.webview.postMessage(message);
    } catch {
      // The panel was closed while we sent the message.
      return false;
    }
  }

  /** A banner in the app (after 'ready'), without a notification. */
  private showBanner(text: string): void {
    if (this.ready) {
      void this.post({ type: 'error', text });
    } else {
      this.pendingErrors.push(text);
    }
  }

  /** Shows an error of editor.ts: output channel, notification and a banner in the app. */
  private report(error: unknown): void {
    const text = appErrorText(error);
    this.options.output.error(`${this.version.app.name}: ${text}`);
    void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', text));
    this.showBanner(text);
  }

  private async dispose(): Promise<void> {
    this.disposed = true;
    if (AppPanel.panels.get(this.options.key) === this) {
      AppPanel.panels.delete(this.options.key);
    }
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    await this.closeEditor(this.editor);
  }

  private renderHtml(): string {
    const webview = this.panel.webview;
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    const version = this.version;
    const content = version.content;
    return buildAppHtml({
      cspSource: webview.cspSource,
      nonce: randomBytes(16).toString('base64'),
      lang: vscode.env.language,
      title: version.title,
      runtimeUri: asset('webview', 'app-runtime.js'),
      baseCssUri: asset('webview', 'app-base.css'),
      codiconCssUri: asset('codicons', 'codicon.css'),
      app: version.app,
      strings: Object.fromEntries(APP_RUNTIME_STRINGS.map((text) => [text, vscode.l10n.t(text)])),
      ...('bundle' in content
        ? {
            bundle: {
              jsUri: webview.asWebviewUri(content.bundle.jsUri).toString(),
              ...(content.bundle.cssUri === undefined
                ? {}
                : { cssUri: webview.asWebviewUri(content.bundle.cssUri).toString() }),
            },
          }
        : content),
    });
  }
}
