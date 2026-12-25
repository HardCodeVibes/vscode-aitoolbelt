// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The form view of .ai-prompt files: a custom text editor on the same TextDocument as the text
// editor. One controller per open form. The decisions are in the pure modules (template,
// resolver, send); this file connects them to VS Code.

import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import * as vscode from 'vscode';

import { isInsideFolder } from '../bridge/tools';
import { findEnvironmentFolders } from '../environment/detection';
import { templateProblems } from './completion';
import { readRealPath, resolveInside, toContainerPath } from './paths';
import { approveScripts, getPromptValues, isScriptsApproved, setPromptValue } from './promptState';
import {
  PROMPT_STRINGS,
  isPromptMessage,
  type PromptFromWebview,
  type PromptState,
  type PromptToWebview,
} from './protocol';
import {
  fieldHostPath,
  fieldSignature,
  isCurrentRun,
  selectEnvironmentKey,
  resolveFields,
  summarizeViews,
  workspaceDirOf,
  type EnvironmentInfo,
  type ResolveMessage,
  type ResolveResult,
  type ResolverIo,
  type ScriptRunState,
} from './resolver';
import { runPromptScript, type ScriptHost } from './scriptRunner';
import { SEND_BLOCK_REASONS, chooseTarget, cleanForPaste, sendBlockReason } from './send';
import {
  findAgentTargets,
  onDidChangeTargets,
  pickAgentTarget,
  sendToTarget,
  targetLabel,
} from './targets';
import {
  collectFields,
  parseTemplate,
  renderMarkedTemplate,
  renderTemplate,
  type FieldDefinition,
  type ParsedTemplate,
} from './template';
import {
  translateErrorText,
  translatePromptMessage,
  translateResolveMessage,
  translateSendBlockReason,
} from './translate';

export const PROMPT_FORM_VIEW_TYPE = 'aitoolbelt.promptForm';

const REFRESH_DEBOUNCE_MS = 200;
/** Longest text that the form takes for one field. */
const MAX_VALUE_LENGTH = 1_000_000;

export function registerPromptEditor(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      PROMPT_FORM_VIEW_TYPE,
      new PromptEditorProvider(context),
      { supportsMultipleEditorsPerDocument: true },
    ),
  );
}

class PromptEditorProvider implements vscode.CustomTextEditorProvider {
  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
    };
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'ai-prompt.svg');
    // The controller lives until the panel is closed (it disposes itself then).
    new PromptFormController(this.context, document, panel);
  }
}

function translateResolve(key: ResolveMessage, ...args: string[]): string {
  return translateResolveMessage(vscode.l10n, key, ...args);
}

function translateBlockReason(reason: string, canChooseEnvironment: boolean): string {
  return translateSendBlockReason(vscode.l10n, reason, canChooseEnvironment);
}

function sameRoot(a: vscode.Uri, b: vscode.Uri): boolean {
  return a.scheme === b.scheme && a.authority === b.authority;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showError(error: unknown): void {
  void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', errorText(error)));
}

class PromptFormController {
  private readonly fileKey: string;
  private parsed: ParsedTemplate;
  private fields: FieldDefinition[] = [];
  private fieldByName = new Map<string, FieldDefinition>();
  private environments: vscode.WorkspaceFolder[] = [];
  /** Key of the environment that the user picked (only for files outside every environment). */
  private chosenEnvironmentKey: string | undefined;
  private lastEnvironmentKey: string | undefined;

  private readonly scriptStates = new Map<string, ScriptRunState>();
  /** Field signature of the last run per script field: a change means "run again". */
  private readonly scriptSignatures = new Map<string, string>();
  /** Newest run per script field. Results of older runs are dropped. */
  private readonly scriptGenerations = new Map<string, number>();
  private generationCounter = 0;
  private readonly scriptTokens = new Map<string, vscode.CancellationTokenSource>();
  /** Scripts run one after the other. */
  private scriptQueue: Promise<void> = Promise.resolve();

  private refreshRun = 0;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingReparse = false;
  private sending = false;
  private disposed = false;
  private readonly disposables: vscode.Disposable[] = [];

  private readonly io: ResolverIo = {
    // Runs on the machine of the files (extensionKind "workspace").
    realpath: (p) => realpath(p),
    stat: async (p) => {
      const info = await vscode.workspace.fs.stat(this.toUri(p));
      return { size: info.size, isFile: (info.type & vscode.FileType.File) !== 0 };
    },
    readFile: (p) => Promise.resolve(vscode.workspace.fs.readFile(this.toUri(p))),
  };

  private readText(p: string): Promise<string> {
    return Promise.resolve(vscode.workspace.fs.readFile(this.toUri(p))).then((bytes) =>
      new TextDecoder().decode(bytes),
    );
  }

  /**
   * The host of one script run. The script file itself is read by its real path (from the inside
   * check) and must still be a real path after reading (see readRealPath).
   */
  private scriptHostFor(realScriptPath: string): ScriptHost {
    return {
      readText: (p) =>
        p === realScriptPath
          ? readRealPath(p, (q) => this.readText(q), this.io.realpath)
          : this.readText(p),
      vscode,
    };
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly document: vscode.TextDocument,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.fileKey = document.uri.toString();
    this.parsed = parseTemplate(document.getText());
    this.updateFields();
    panel.webview.html = this.renderHtml();

    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => {
        // Messages from the WebView are not trusted: check the shape first.
        if (isPromptMessage(message)) {
          void this.handleMessage(message).catch(showError);
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document === this.document && event.contentChanges.length > 0) {
          this.scheduleRefresh(true);
        }
      }),
      // Files of "file" fields can be changed in VS Code.
      vscode.workspace.onDidSaveTextDocument(() => {
        this.scheduleRefresh(false);
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        this.scheduleRefresh(false);
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void this.loadEnvironments()
          .then(() => {
            this.scheduleRefresh(false);
          })
          .catch(showError);
      }),
      onDidChangeTargets(() => {
        this.scheduleRefresh(false);
      }),
      panel.onDidChangeViewState(() => {
        if (panel.visible) {
          this.scheduleRefresh(false);
        }
      }),
      panel.onDidDispose(() => {
        this.dispose();
      }),
    );
  }

  private dispose(): void {
    this.disposed = true;
    clearTimeout(this.refreshTimer);
    for (const source of this.scriptTokens.values()) {
      source.cancel();
      source.dispose();
    }
    this.scriptTokens.clear();
    this.disposables.forEach((d) => {
      d.dispose();
    });
  }

  // ----- document and environment -----

  private updateFields(): void {
    this.fields = collectFields(this.parsed).fields;
    this.fieldByName = new Map(this.fields.map((field) => [field.name, field]));
  }

  private reparse(): void {
    this.parsed = parseTemplate(this.document.getText());
    this.updateFields();
    this.syncScripts();
  }

  private async loadEnvironments(): Promise<void> {
    this.environments = await findEnvironmentFolders();
  }

  /** The environment folder that contains the prompt file (the innermost one). */
  private ownEnvironment(): vscode.WorkspaceFolder | undefined {
    const uri = this.document.uri;
    return this.environments
      .filter((e) => sameRoot(e.uri, uri) && isInsideFolder(e.uri.fsPath, uri.fsPath))
      .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0];
  }

  /** See `selectEnvironmentKey` (resolver.ts). */
  private currentEnvironment(): vscode.WorkspaceFolder | undefined {
    const own = this.ownEnvironment();
    const key = selectEnvironmentKey({
      ownKey: own?.uri.toString(),
      chosenKey: this.chosenEnvironmentKey,
      environmentKeys: this.environments.map((e) => e.uri.toString()),
      // Targets are needed only when the file is in no environment and nothing was picked.
      targets: own
        ? []
        : this.environments
            .flatMap((e) => findAgentTargets(e))
            .map((t) => ({ key: t.folder.uri.toString(), visible: t.visible })),
    });
    return this.environments.find((e) => e.uri.toString() === key);
  }

  private environmentInfo(folder: vscode.WorkspaceFolder | undefined): EnvironmentInfo | undefined {
    return folder ? { name: folder.name, dir: folder.uri.fsPath } : undefined;
  }

  /** A host path as a Uri on the machine of the files (works in remote windows too). */
  private toUri(hostPath: string): vscode.Uri {
    const base = this.currentEnvironment()?.uri ?? this.document.uri;
    const fileUri = vscode.Uri.file(hostPath);
    return base.scheme === 'file' ? fileUri : base.with({ path: fileUri.path });
  }

  private storedValues(): Record<string, string> {
    return getPromptValues(this.context.workspaceState, this.fileKey);
  }

  private scriptsApproved(): boolean {
    return isScriptsApproved(this.context.workspaceState, this.fileKey);
  }

  // ----- scripts -----

  /** Forgets the result of a script field: it changed, was removed, or the environment changed. */
  private resetScript(name: string): void {
    this.scriptTokens.get(name)?.cancel();
    this.scriptStates.delete(name);
    this.scriptSignatures.delete(name);
    this.scriptGenerations.set(name, ++this.generationCounter);
  }

  /** Drops the results of script fields whose type, argument or chosen file changed. */
  private syncScripts(): void {
    const stored = this.storedValues();
    for (const [name, signature] of [...this.scriptSignatures]) {
      const field = this.fieldByName.get(name);
      if (field?.type !== 'script' || fieldSignature(field, stored) !== signature) {
        this.resetScript(name);
      }
    }
  }

  private checkEnvironmentChange(environment: vscode.WorkspaceFolder | undefined): void {
    const key = environment?.uri.toString();
    if (key !== this.lastEnvironmentKey) {
      this.lastEnvironmentKey = key;
      for (const name of [...this.scriptSignatures.keys()]) {
        this.resetScript(name);
      }
    }
  }

  /** Approved scripts run on their own when they have no result yet. */
  private scheduleAutoRuns(environment: vscode.WorkspaceFolder | undefined): void {
    if (!environment || !vscode.workspace.isTrusted || !this.scriptsApproved()) {
      return;
    }
    const stored = this.storedValues();
    for (const field of this.fields) {
      if (
        field.type === 'script' &&
        !this.scriptStates.has(field.name) &&
        fieldHostPath(field, stored, this.promptDir(), this.environmentInfo(environment)) !==
          undefined
      ) {
        this.enqueueScript(field.name, environment);
      }
    }
  }

  private enqueueScript(name: string, environment: vscode.WorkspaceFolder): void {
    const field = this.fieldByName.get(name);
    if (field?.type !== 'script' || !vscode.workspace.isTrusted) {
      return;
    }
    // A run that is still going is ignored from now on.
    this.scriptTokens.get(name)?.cancel();
    const generation = ++this.generationCounter;
    this.scriptGenerations.set(name, generation);
    this.scriptSignatures.set(name, fieldSignature(field, this.storedValues()));
    this.scriptStates.set(name, { kind: 'queued' });
    this.scriptQueue = this.scriptQueue
      .then(() => this.runScript(name, generation, environment))
      .catch(() => undefined);
  }

  private isCurrent(name: string, generation: number): boolean {
    return isCurrentRun(
      generation,
      this.scriptGenerations.get(name) ?? -1,
      this.fieldByName.get(name)?.type === 'script' && !this.disposed,
    );
  }

  private async runScript(
    name: string,
    generation: number,
    environment: vscode.WorkspaceFolder,
  ): Promise<void> {
    const field = this.fieldByName.get(name);
    if (!field || !this.isCurrent(name, generation)) {
      return;
    }
    const finish = (state: ScriptRunState | undefined): void => {
      if (!this.isCurrent(name, generation)) {
        return;
      }
      if (state) {
        this.scriptStates.set(name, state);
      } else {
        this.scriptStates.delete(name);
      }
      this.scheduleRefresh(false);
    };

    const info = this.environmentInfo(environment);
    const hostPath = fieldHostPath(field, this.storedValues(), this.promptDir(), info);
    if (hostPath === undefined || !info || !vscode.workspace.isTrusted) {
      finish(undefined);
      return;
    }
    const place = await resolveInside(info.dir, hostPath, this.io.realpath);
    if (place.status !== 'inside') {
      finish({
        kind: 'error',
        message: translateResolve(place.status === 'missing' ? 'missing' : 'outsideEnvironment'),
      });
      return;
    }
    // From here on only the real path is used, so a link that changes later is not followed.
    const scriptPath = place.realPath;

    // ctx.values: the other fields, not the scripts.
    const others = await this.resolve(
      this.fields.filter((f) => f.type !== 'script'),
      environment,
    );
    if (!this.isCurrent(name, generation)) {
      return;
    }
    // fromEntries: a field named "__proto__" stays a normal value.
    const values = Object.fromEntries(
      others.views.map((view) => [view.name, others.values[view.name] ?? '']),
    );

    const source = new vscode.CancellationTokenSource();
    this.scriptTokens.set(name, source);
    this.scriptStates.set(name, { kind: 'running' });
    this.scheduleRefresh(false);

    const workspaceDir = workspaceDirOf(info);
    const ctx = {
      promptFile: this.document.uri,
      scriptFile: this.toUri(scriptPath),
      environment: { name: environment.name, folder: environment.uri, workspacePath: '/workspace' },
      values: Object.freeze(values),
      token: source.token,
      toContainerPath: (uri: vscode.Uri): string => {
        const containerPath = toContainerPath(uri.fsPath, workspaceDir);
        if (containerPath === undefined) {
          throw new Error(
            vscode.l10n.t(
              'The path is not inside the "workspace" folder of the coding environment: {0}',
              uri.fsPath,
            ),
          );
        }
        return containerPath;
      },
    };

    const started = Date.now();
    let state: ScriptRunState;
    try {
      const value = await runPromptScript(
        scriptPath,
        ctx,
        this.scriptHostFor(scriptPath),
        source.token,
      );
      state = { kind: 'done', value, durationMs: Date.now() - started };
    } catch (error) {
      state = {
        kind: 'error',
        message: translateErrorText(vscode.l10n, error),
        durationMs: Date.now() - started,
      };
    } finally {
      if (this.scriptTokens.get(name) === source) {
        this.scriptTokens.delete(name);
      }
      source.dispose();
    }
    finish(state);
  }

  private cancelScript(name: string): void {
    const state = this.scriptStates.get(name);
    if (state?.kind !== 'queued' && state?.kind !== 'running') {
      return;
    }
    this.scriptTokens.get(name)?.cancel();
    // The result of the cancelled run is ignored.
    this.scriptGenerations.set(name, ++this.generationCounter);
    this.scriptStates.set(name, {
      kind: 'error',
      message: translatePromptMessage(vscode.l10n, 'scriptCancelled'),
    });
  }

  /** Waits until the queue is empty, also for runs that were added while waiting. */
  private async waitForScripts(): Promise<void> {
    let current: Promise<void>;
    do {
      current = this.scriptQueue;
      await current;
    } while (current !== this.scriptQueue);
  }

  // ----- state -----

  private promptDir(): string {
    return path.dirname(this.document.uri.fsPath);
  }

  private resolve(
    fields: readonly FieldDefinition[],
    environment: vscode.WorkspaceFolder | undefined,
  ): Promise<ResolveResult> {
    return resolveFields(
      {
        fields,
        stored: this.storedValues(),
        environment: this.environmentInfo(environment),
        promptDir: this.promptDir(),
        scripts: this.scriptStates,
        trusted: vscode.workspace.isTrusted,
        approved: this.scriptsApproved(),
        processEnv: process.env,
        platform: process.platform,
        translate: translateResolve,
      },
      this.io,
    );
  }

  private async computeState(): Promise<{
    state: PromptState;
    values: Record<string, string>;
    environment: vscode.WorkspaceFolder | undefined;
    /** The template that the state was computed for. Send renders this one. */
    parsed: ParsedTemplate;
  }> {
    // A snapshot: the document can change while files are read.
    const parsed = this.parsed;
    const fields = this.fields;
    const environment = this.currentEnvironment();
    this.checkEnvironmentChange(environment);
    this.scheduleAutoRuns(environment);

    const { views, values } = await this.resolve(fields, environment);
    const targets = environment ? findAgentTargets(environment) : [];
    const choice = chooseTarget(targets.map((t) => ({ item: t, visible: t.visible })));
    const problems = templateProblems(parsed);
    const reason = sendBlockReason({
      templateErrors: problems.length,
      ...summarizeViews(views, vscode.workspace.isTrusted),
      hasEnvironment: environment !== undefined,
      targetCount: targets.length,
    });
    const constantNames = [
      ...new Set(parsed.placeholders.filter((p) => p.type === 'const').map((p) => p.name)),
    ];
    const own = this.ownEnvironment();
    const rendered = renderMarkedTemplate(parsed, values);

    const state: PromptState = {
      fields: views,
      constants: constantNames.map((name) => ({ name, value: values[name] ?? '' })),
      templateErrors: problems.map((problem) => {
        const position = this.document.positionAt(problem.range.start);
        return vscode.l10n.t(
          'Line {0}, column {1}: {2}',
          position.line + 1,
          position.character + 1,
          translatePromptMessage(vscode.l10n, problem.id, problem.args),
        );
      }),
      // The "Text" tab shows exactly what Send pastes.
      preview: cleanForPaste(rendered.text),
      previewMarked: cleanForPaste(rendered.marked),
      previewEmpty: rendered.empty,
      ...(choice.kind === 'one' ? { target: { label: targetLabel(choice.item) } } : {}),
      targetCount: targets.length,
      ...(reason === undefined
        ? {}
        : { blockReason: translateBlockReason(reason, this.environments.length > 0) }),
      ...(own
        ? {}
        : {
            environments: this.environments.map((e) => ({ key: e.uri.toString(), label: e.name })),
            ...(environment ? { environmentKey: environment.uri.toString() } : {}),
          }),
      trusted: vscode.workspace.isTrusted,
      scriptsApproved: this.scriptsApproved(),
      hasScripts: fields.some((f) => f.type === 'script'),
    };
    return { state, values, environment, parsed };
  }

  private scheduleRefresh(documentChanged: boolean): void {
    if (this.disposed) {
      return;
    }
    if (documentChanged) {
      // Kept until the next refresh, so a later event without a change cannot lose it.
      this.pendingReparse = true;
    }
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh().catch(showError);
    }, REFRESH_DEBOUNCE_MS);
  }

  private async refresh(): Promise<void> {
    if (this.pendingReparse) {
      this.pendingReparse = false;
      this.reparse();
    }
    const run = ++this.refreshRun;
    const { state } = await this.computeState();
    // Only the newest refresh may post.
    if (run === this.refreshRun) {
      await this.post({ type: 'state', state });
    }
  }

  private async post(message: PromptToWebview): Promise<void> {
    if (this.disposed) {
      return;
    }
    try {
      await this.panel.webview.postMessage(message);
    } catch {
      // The form was closed while we sent the message.
    }
  }

  // ----- messages -----

  private async handleMessage(message: PromptFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.loadEnvironments();
        await this.refresh();
        return;
      case 'setValue': {
        const field = this.fieldByName.get(message.name);
        if (
          (field?.type !== 'text' && field?.type !== 'multiline') ||
          message.value.length > MAX_VALUE_LENGTH
        ) {
          return;
        }
        await setPromptValue(this.context.workspaceState, this.fileKey, field.name, message.value);
        await this.refresh();
        return;
      }
      case 'choosePath':
        await this.choosePath(message.name);
        return;
      case 'runScript': {
        const environment = this.currentEnvironment();
        if (environment && vscode.workspace.isTrusted) {
          this.enqueueScript(message.name, environment);
          await this.refresh();
        }
        return;
      }
      case 'cancelScript':
        this.cancelScript(message.name);
        await this.refresh();
        return;
      case 'approveScripts': {
        const always = vscode.l10n.t('Always Run');
        const answer = await vscode.window.showWarningMessage(
          vscode.l10n.t(
            'Scripts in this file run on this computer with your rights. An AI agent in the container can change files in the workspace folder. Run scripts in this file always?',
          ),
          { modal: true },
          always,
        );
        if (answer !== always || this.disposed) {
          return;
        }
        await approveScripts(this.context.workspaceState, this.fileKey);
        await this.refresh();
        return;
      }
      case 'send':
        await this.send(message.submit);
        return;
      case 'setEnvironment':
        if (
          !this.ownEnvironment() &&
          this.environments.some((e) => e.uri.toString() === message.key)
        ) {
          this.chosenEnvironmentKey = message.key;
          await this.refresh();
        }
        return;
      case 'openText':
        await vscode.commands.executeCommand(
          'vscode.openWith',
          this.document.uri,
          'default',
          this.panel.viewColumn,
        );
        return;
    }
  }

  private async choosePath(name: string): Promise<void> {
    const field = this.fieldByName.get(name);
    if (
      !field ||
      (field.type !== 'file' && field.type !== 'path' && field.type !== 'script') ||
      (field.argument !== undefined && field.argument !== '')
    ) {
      return;
    }
    const isPath = field.type === 'path';
    const uris = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.joinPath(this.document.uri, '..'),
      canSelectFiles: true,
      canSelectFolders: isPath,
      canSelectMany: false,
      title: isPath
        ? vscode.l10n.t('Choose a File or Folder for "{0}"', field.name)
        : vscode.l10n.t('Choose a File for "{0}"', field.name),
      openLabel: vscode.l10n.t('Choose'),
    });
    const picked = uris?.[0];
    if (!picked || this.disposed) {
      return;
    }
    // For example "Show Local" in a remote window: that file is not on the machine of the files.
    const base = this.currentEnvironment()?.uri ?? this.document.uri;
    if (picked.scheme !== base.scheme || picked.authority !== base.authority) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          'Choose a file on the same machine as the coding environment. "{0}" is on another machine.',
          picked.toString(true),
        ),
      );
      return;
    }
    // Stored as a host path, like the paths in the template.
    await setPromptValue(this.context.workspaceState, this.fileKey, field.name, picked.fsPath);
    this.syncScripts();
    await this.refresh();
  }

  private async send(submit: boolean): Promise<void> {
    if (this.sending) {
      return;
    }
    this.sending = true;
    try {
      // Text typed just before Send must be in the prompt: apply a waiting document change now.
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
      if (this.pendingReparse) {
        this.pendingReparse = false;
        this.reparse();
      }
      // The newest version of every approved script, and of every file.
      const environment = this.currentEnvironment();
      if (environment && vscode.workspace.isTrusted && this.scriptsApproved()) {
        const stored = this.storedValues();
        const info = this.environmentInfo(environment);
        for (const field of this.fields) {
          if (
            field.type === 'script' &&
            fieldHostPath(field, stored, this.promptDir(), info) !== undefined
          ) {
            this.enqueueScript(field.name, environment);
          }
        }
        await this.refresh();
      }
      await this.waitForScripts();

      const run = ++this.refreshRun;
      const result = await this.computeState();
      if (run === this.refreshRun) {
        await this.post({ type: 'state', state: result.state });
      }
      if (result.state.blockReason !== undefined || !result.environment) {
        void vscode.window.showWarningMessage(
          result.state.blockReason ??
            translateBlockReason(SEND_BLOCK_REASONS.noEnvironment, this.environments.length > 0),
        );
        return;
      }
      const target = await pickAgentTarget([result.environment]);
      if (!target || this.disposed) {
        return;
      }
      // The checked snapshot, even if the document changed during the Quick Pick.
      await sendToTarget(target, renderTemplate(result.parsed, result.values), submit);
    } finally {
      this.sending = false;
    }
  }

  // ----- HTML -----

  private renderHtml(): string {
    const webview = this.panel.webview;
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    const asset = (...parts: string[]): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString();
    const nonce = randomBytes(16).toString('base64');
    const strings = Object.fromEntries(PROMPT_STRINGS.map((text) => [text, vscode.l10n.t(text)]));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('codicons', 'codicon.css')}" id="vscode-codicon-stylesheet" nonce="${nonce}">
  <link rel="stylesheet" href="${asset('webview', 'prompt-style.css')}" nonce="${nonce}">
  <title>${escapeHtml(vscode.l10n.t('Prompt form'))}</title>
</head>
<body>
  <div id="root" data-strings="${escapeHtml(JSON.stringify(strings))}"></div>
  <script nonce="${nonce}" src="${asset('webview', 'prompt.js')}"></script>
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
