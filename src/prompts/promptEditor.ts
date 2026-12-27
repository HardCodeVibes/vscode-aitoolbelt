// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The form view of .ai-prompt files: a custom text editor on the same TextDocument as the text
// editor. One controller per open form. The decisions are in the pure modules (template,
// resolver, send); this file connects them to VS Code.

import { randomBytes } from 'node:crypto';

import * as vscode from 'vscode';

import { isInsideFolder } from '../bridge/tools';
import { findEnvironmentFolders } from '../environment/detection';
import { templateProblems } from './completion';
import { FieldSession } from './fieldSession';
import {
  PROMPT_STRINGS,
  isPromptMessage,
  type PromptFromWebview,
  type PromptState,
  type PromptToWebview,
} from './protocol';
import { selectEnvironmentKey, summarizeViews } from './resolver';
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
import { translatePromptMessage, translateSendBlockReason } from './translate';

export const PROMPT_FORM_VIEW_TYPE = 'aitoolbelt.promptForm';

const REFRESH_DEBOUNCE_MS = 200;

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
  private readonly session: FieldSession;
  private parsed: ParsedTemplate;
  private fields: FieldDefinition[] = [];
  private environments: vscode.WorkspaceFolder[] = [];
  /** Key of the environment that the user picked (only for files outside every environment). */
  private chosenEnvironmentKey: string | undefined;

  private refreshRun = 0;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingReparse = false;
  private sending = false;
  private disposed = false;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly document: vscode.TextDocument,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.session = new FieldSession(context, {
      documentUri: document.uri,
      environment: () => this.currentEnvironment(),
      changed: (what) => {
        if (what === 'script') {
          this.scheduleRefresh(false);
        } else {
          void this.refresh().catch(showError);
        }
      },
    });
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
    this.session.dispose();
    this.disposables.forEach((d) => {
      d.dispose();
    });
  }

  // ----- document and environment -----

  private updateFields(): void {
    this.fields = collectFields(this.parsed).fields;
    this.session.setFields(this.fields);
  }

  private reparse(): void {
    this.parsed = parseTemplate(this.document.getText());
    this.updateFields();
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

  // ----- state -----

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

    const { views, values } = await this.session.resolve();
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
      scriptsApproved: this.session.scriptsApproved(),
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
      case 'setValue':
        if (await this.session.setValue(message.name, message.value)) {
          await this.refresh();
        }
        return;
      case 'choosePath':
        await this.session.choosePath(message.name);
        return;
      case 'runScript':
        if (this.currentEnvironment() && vscode.workspace.isTrusted) {
          this.session.runScript(message.name);
          await this.refresh();
        }
        return;
      case 'cancelScript':
        this.session.cancelScript(message.name);
        await this.refresh();
        return;
      case 'approveScripts':
        await this.session.approveScripts();
        return;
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
      if (this.session.rerunScripts()) {
        await this.refresh();
      }
      await this.session.waitForScripts();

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
