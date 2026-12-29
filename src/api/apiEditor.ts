// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The API client: a custom text editor on an OpenAPI file. It never changes the file. One tab object per open
// tab. The decisions are in the pure modules (openapi, fill, sendFlow, requestFields); this file connects
// them to VS Code.

import path from 'node:path';

import * as vscode from 'vscode';

import { WorkQueue } from '../archives/workQueue';
import { findEnvironmentFolders } from '../environment/detection';
import { SHARE_SETTING } from '../openTabs/sharedFiles';
import { FieldSession } from '../prompts/fieldSession';
import { getPromptValues, setPromptValue } from '../prompts/promptState';
import type { DotenvInput } from '../prompts/resolver';
import { fileKey, isOnDisk } from '../utils/folders';
import { ensureTrusted } from '../utils/trust';
import { webviewHtml } from '../utils/webviewHtml';
import { OpenApiFinder, type OpenApiSource } from '../workflows/openApiSource';
import { LinkedFileList } from '../workflows/linkedFiles';
import { WORKFLOW_STRINGS, type WorkflowsFromWebview } from '../workflows/protocol';
import { neighborOf } from '../workflows/workflowService';
import type { WorkflowParts } from '../workflows/workflowParts';
import { WorkflowSession } from '../workflows/workflowSession';
import {
  chosenServer,
  type Draft,
  getCopyFormat,
  getDraft,
  rememberOpenedFile,
  selectedEnvironment,
  setCopyFormat,
  setDraft,
  setEnvironment,
} from './apiState';
import { type BuildProblem, readRequest } from './build';
import { copyAs } from './copyAs';
import type { CopyFormat } from './copyAs/formats';
import { errorText, showError, warn } from './dialogs';
import { listEnvironments, readEnvironment } from './dotenvFiles';
import { EntryActions } from './entryActions';
import { entryMessage } from './entryView';
import { fillRequest, type RequestServer, serverText } from './fill';
import { HistoryStore } from './historyStore';
import { type ApiDocument, readOpenApi } from './openapi';
import {
  API_CLIENT_VIEW_TYPE,
  API_STRINGS,
  type ApiFromWebview,
  type ApiToWebview,
  isApiMessage,
} from './protocol';
import { isHiddenType } from './pieces';
import { environmentOfFile, readableRoot } from './places';
import { RefSources } from './refSources';
import {
  emptyNames,
  emptyOriginNames,
  fieldsOf,
  hiddenValuesOf,
  type RequestFields,
  safeView,
  shownProblems,
  typedServer,
} from './requestFields';
import { secretQuestion } from './secretQuestion';
import type { SecretStore } from './secretStore';
import { sendRequest } from './send';
import { type Resolved, runSend, type SendHost, type SendOutcome } from './sendFlow';
import { problemText } from './texts';

const MIN_READ_DELAY_MS = 300;
const MAX_READ_DELAY_MS = 10_000;
const FIELDS_DELAY_MS = 200;

/** They change the request or its values, so they run one after the other, in the order of the view. */
const CHANGES: ReadonlySet<ApiFromWebview['type']> = new Set<ApiFromWebview['type']>([
  'ready',
  'edit',
  'fill',
  'setServer',
  'setValue',
  'setEnvironment',
  'useEntry',
]);

/** They use the OpenAPI file, so a read that waits is done first. "ready" does it on its own. */
const NEEDS_FILE: ReadonlySet<ApiFromWebview['type']> = new Set<ApiFromWebview['type']>([
  'fill',
  'info',
  'setServer',
  'send',
  'copyAs',
  'useEntry',
]);

/** The time to wait after a change. Reading blocks the extension, so a big file is read less often. */
export function readDelay(lastDurationMs: number): number {
  return Math.min(Math.max(3 * lastDurationMs, MIN_READ_DELAY_MS), MAX_READ_DELAY_MS);
}

export function registerApiEditor(
  context: vscode.ExtensionContext,
  workflows: WorkflowParts,
): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      API_CLIENT_VIEW_TYPE,
      new ApiEditorProvider(context, workflows),
    ),
  );
}

/** One per window. */
interface Stores {
  secrets: SecretStore;
  history: HistoryStore;
}

class ApiEditorProvider implements vscode.CustomTextEditorProvider {
  private readonly stores: Stores;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly workflows: WorkflowParts,
  ) {
    this.stores = {
      secrets: workflows.secrets,
      history: new HistoryStore(vscode.Uri.joinPath(context.globalStorageUri, 'api-history')),
    };
  }

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    // Agents can find the file then.
    void rememberOpenedFile(this.context.workspaceState, document.uri.toString());
    // It lives until the panel is closed (it disposes itself then).
    new ApiTab(this.context, this.stores, this.workflows, document, panel);
  }
}

/** The request that the fields belong to. */
interface Current {
  text: string;
  /** Text like the address, see serverText in fill.ts. */
  server: string | undefined;
  request: RequestFields;
}

class ApiTab {
  private readonly fileKey: string;
  private readonly folder: vscode.Uri;
  private readonly session: FieldSession;
  private readonly refs: RefSources;
  private readonly entries: EntryActions;
  /** The mode "Workflows": the file beside the OpenAPI file. */
  private readonly workflows: WorkflowSession;
  private readonly linkedFiles: LinkedFileList;
  private readonly queue = new WorkQueue();

  private environments: vscode.WorkspaceFolder[] = [];
  /** The .env files. '' = Default. */
  private dotenvNames: string[] = [];
  /** The .env file that the last values came from. */
  private usedDotenv: string | undefined;

  private api: ApiDocument | undefined;
  /** Why the newest text of the file cannot be read. */
  private failure: Extract<ApiToWebview, { type: 'error' }> | undefined;
  private readVersion: number | undefined;
  private readRun = 0;
  private readTimer: NodeJS.Timeout | undefined;
  /** The file or a file of a "$ref" changed after the last read started. */
  private isReadWaiting = false;
  private lastReadMs = 0;

  private draft: Draft | undefined;
  /** This page has the text. A page that was hidden starts again without it. */
  private isDraftPosted = false;
  private current: Current = {
    text: '',
    server: undefined,
    request: { fields: [], sources: new Map() },
  };
  /** The values of the "secret" fields. Each refresh reads them once, for the session and for the request. */
  private secrets: Promise<ReadonlyMap<string, string>> = Promise.resolve(new Map());
  private fieldsRun = 0;
  private fieldsTimer: NodeJS.Timeout | undefined;

  private sending: AbortController | undefined;
  /** The steps of a send use the fields, so they stay as they are. */
  private isFrozen = false;
  private isDisposed = false;
  private readonly disposables: vscode.Disposable[];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly stores: Stores,
    workflows: WorkflowParts,
    private readonly document: vscode.TextDocument,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.fileKey = document.uri.toString();
    this.folder = vscode.Uri.joinPath(document.uri, '..');
    this.entries = new EntryActions(this.fileKey, this.folder, stores.history, (message) => {
      this.post(message);
    });
    this.session = new FieldSession(context, {
      documentUri: document.uri,
      environment: () => this.environment(),
      changed: () => {
        this.scheduleFields();
      },
      fileRoot: () =>
        isOnDisk(document.uri)
          ? vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath
          : undefined,
      secrets: async () => new Set((await this.secrets).keys()),
      dotenv: () => this.readDotenv(),
    });
    const workflowsUri = neighborOf(document.uri);
    const finder = new OpenApiFinder(context.workspaceState);
    this.workflows = new WorkflowSession(workflows, {
      uri: workflowsUri,
      post: (message) => {
        this.post({ type: 'workflows', message });
      },
      openApiFile: document.uri,
      openApi: async (link, root) => {
        // The link of the file wins, so a workflow does the same in both editors.
        const linked = link === undefined ? undefined : await finder.find(workflowsUri, link, root);
        if (link !== undefined && !linked) {
          return undefined;
        }
        return linked && (await fileKey(linked.uri)) !== (await fileKey(document.uri))
          ? linked
          : this.openApiSource();
      },
      viewColumn: () => panel.viewColumn,
    });
    this.linkedFiles = new LinkedFileList(document.uri, (message) => {
      this.post({ type: 'workflows', message });
    });
    this.refs = new RefSources(
      document.uri,
      () => this.refRoot(),
      () => {
        this.scheduleRead();
      },
    );
    const { webview } = panel;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
    };
    this.disposables = [
      webview.onDidReceiveMessage((message: unknown) => {
        // Messages from the WebView are not trusted: check the shape first.
        if (isApiMessage(message)) {
          this.run(this.receive(message));
        }
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document === document && event.contentChanges.length > 0) {
          this.scheduleRead();
        }
      }),
      // Files of "file" fields can be changed in VS Code.
      vscode.workspace.onDidSaveTextDocument(() => {
        this.scheduleFields();
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        this.placesChanged();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.placesChanged();
      }),
      // The note that agents cannot see the workflows depends on it.
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`aitoolbelt.${SHARE_SETTING}`)) {
          this.linkedFiles.refresh();
        }
      }),
      panel.onDidChangeViewState(() => {
        if (panel.visible) {
          this.workflows.refresh();
          this.linkedFiles.refresh();
          this.scheduleFields();
        }
      }),
      panel.onDidDispose(() => {
        this.dispose();
      }),
      ...this.watchDotenv(),
    ];
    webview.html = webviewHtml(context.extensionUri, webview, 'api', vscode.l10n.t('API Client'), [
      ...API_STRINGS,
      ...WORKFLOW_STRINGS,
    ]);
  }

  /** This file, with what the user chose here. */
  private openApiSource(): OpenApiSource {
    return {
      uri: this.document.uri,
      server: async () => {
        await this.queue.idle();
        return this.server();
      },
      dotenv: async () => {
        const input = await this.readDotenv();
        return { input, name: this.usedDotenv };
      },
    };
  }

  private dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.readTimer);
    clearTimeout(this.fieldsTimer);
    this.sending?.abort();
    this.session.dispose();
    this.workflows.dispose();
    this.linkedFiles.dispose();
    this.refs.dispose();
    this.disposables.forEach((item) => {
      item.dispose();
    });
  }

  private run(work: Promise<void>): void {
    void work.catch((error: unknown) => {
      if (!this.isDisposed) {
        showError(error);
      }
    });
  }

  private post(message: ApiToWebview): void {
    if (!this.isDisposed) {
      // No answer: the page was closed or hidden in the meantime.
      void Promise.resolve(this.panel.webview.postMessage(message)).catch(() => undefined);
    }
  }

  // ----- messages -----

  private async receive(message: ApiFromWebview): Promise<void> {
    if (message.type === 'workflows') {
      await this.receiveWorkflows(message.message);
      return;
    }
    // Only for a change before the message. A later one does not count for it.
    if (this.isReadWaiting && NEEDS_FILE.has(message.type)) {
      this.run(this.queue.change(() => this.readWaiting()));
    }
    if (CHANGES.has(message.type)) {
      await this.queue.change(() => this.handle(message));
      return;
    }
    if (message.type === 'cancel') {
      this.cancel();
      return;
    }
    if (message.type === 'send') {
      await this.send(message.text, message.allowEmpty);
      return;
    }
    await this.queue.idle();
    await this.handle(message);
  }

  private async receiveWorkflows(message: WorkflowsFromWebview): Promise<void> {
    if (message.type === 'openLinked') {
      await this.linkedFiles.open(message.index, message.name, this.panel.viewColumn);
      return;
    }
    await Promise.all([
      this.workflows.receive(message),
      ...(message.type === 'ready' ? [this.linkedFiles.start()] : []),
    ]);
  }

  private async handle(message: ApiFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.start();
        return;
      case 'edit':
        // A page without its text yet must not replace the draft.
        if (this.isDraftPosted) {
          await this.changeDraft({ text: message.text });
          await this.refreshFields();
        }
        return;
      case 'fill':
        await this.fill(message.endpointId);
        return;
      case 'info': {
        const operation = await this.api?.operation(message.endpointId);
        if (operation) {
          this.post({ type: 'info', operation });
        }
        return;
      }
      case 'setServer':
        await this.setServer(typedServer(message.url));
        return;
      case 'setValue':
        await this.setValue(message.name, message.value);
        return;
      case 'setEnvironment':
        await this.chooseEnvironment(message.name);
        return;
      case 'choosePath':
        await this.session.choosePath(message.name);
        return;
      case 'runScript':
        this.session.runScript(message.name);
        await this.refreshFields();
        return;
      case 'cancelScript':
        this.session.cancelScript(message.name);
        await this.refreshFields();
        return;
      case 'approveScripts':
        await this.session.approveScripts();
        return;
      case 'copyAs':
        await this.copy(message.format, message.text);
        return;
      case 'openEntry':
        await this.entries.open(message.id);
        return;
      case 'useEntry':
        await this.useEntry(message.id);
        return;
      case 'deleteEntry':
        await this.entries.delete(message.id);
        return;
      case 'clearHistory':
        await this.entries.clear();
        return;
      case 'save':
        await this.entries.save(message.id, message.choice);
        return;
      case 'openResponse':
        await this.entries.openResponse(message.id);
        return;
      case 'openText':
        await vscode.commands.executeCommand(
          'vscode.openWith',
          this.document.uri,
          'default',
          this.panel.viewColumn,
        );
        return;
      case 'cancel':
      case 'send':
      case 'workflows':
        // See receive().
        return;
    }
  }

  /** A new page: it has nothing yet. */
  private async start(): Promise<void> {
    this.isDraftPosted = false;
    await Promise.all([this.loadFolders(), this.loadDotenvNames()]);
    if (this.readVersion === this.document.version && !this.isReadWaiting) {
      await this.showApi();
    } else {
      await this.readDocument();
    }
    await this.entries.start();
    if (this.sending) {
      this.post({ type: 'sending', active: true });
    }
  }

  // ----- places -----

  private async loadFolders(): Promise<void> {
    this.environments = await findEnvironmentFolders();
  }

  private environment(): vscode.WorkspaceFolder | undefined {
    return environmentOfFile(this.environments, this.document.uri);
  }

  /** The folder that a "$ref" can read. */
  private refRoot(): vscode.Uri | undefined {
    return readableRoot(this.environment(), this.document.uri);
  }

  private placesChanged(): void {
    this.linkedFiles.refresh();
    this.run(
      this.queue.change(async () => {
        await Promise.all([this.loadFolders(), this.loadDotenvNames()]);
        await this.readDocument();
      }),
    );
  }

  // ----- .env files -----

  private watchDotenv(): vscode.Disposable[] {
    if (!isOnDisk(this.folder)) {
      return [];
    }
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(this.folder, '.env*'),
    );
    const update = (): void => {
      this.run(
        this.queue.change(async () => {
          const before = this.dotenvNames.join('\n');
          await this.loadDotenvNames();
          if (before !== this.dotenvNames.join('\n')) {
            this.postApi();
          }
          this.scheduleFields();
        }),
      );
    };
    watcher.onDidCreate(update);
    watcher.onDidChange(update);
    watcher.onDidDelete(update);
    return [watcher];
  }

  private async loadDotenvNames(): Promise<void> {
    this.dotenvNames = await listEnvironments(this.folder);
  }

  private selectedDotenv(): string | undefined {
    return selectedEnvironment(this.context.workspaceState, this.fileKey, this.dotenvNames);
  }

  private async readDotenv(): Promise<DotenvInput> {
    await this.loadDotenvNames();
    const name = this.selectedDotenv();
    this.usedDotenv = name;
    return readEnvironment(this.folder, name, this.dotenvNames.length > 0);
  }

  private async chooseEnvironment(name: string): Promise<void> {
    await this.loadDotenvNames();
    // Not while a send uses the values.
    if (!this.isFrozen && this.dotenvNames.includes(name)) {
      await setEnvironment(this.context.workspaceState, this.fileKey, name);
    }
    this.postApi();
    await this.refreshFields();
  }

  // ----- the OpenAPI file -----

  private scheduleRead(): void {
    if (this.isDisposed) {
      return;
    }
    this.isReadWaiting = true;
    clearTimeout(this.readTimer);
    this.readTimer = setTimeout(() => {
      this.run(this.queue.change(() => this.readWaiting()));
    }, readDelay(this.lastReadMs));
  }

  /** Reads the file now when a read waits. Only in the queue. */
  private async readWaiting(): Promise<void> {
    if (this.isReadWaiting && !this.isDisposed) {
      await this.readDocument();
    }
  }

  private async readDocument(): Promise<void> {
    clearTimeout(this.readTimer);
    this.isReadWaiting = false;
    const run = ++this.readRun;
    const { version } = this.document;
    const name = path.posix.basename(this.document.uri.path);
    const start = performance.now();
    const result = await readOpenApi(this.document.getText(), name, this.refs.read);
    this.lastReadMs = performance.now() - start;
    if (run !== this.readRun || this.isDisposed) {
      return;
    }
    this.readVersion = version;
    if (result.ok) {
      this.api = result.document;
      this.failure = undefined;
    } else {
      const { reason, message, line } = result;
      this.failure = {
        type: 'error',
        reason,
        message,
        ...(line === undefined ? {} : { line }),
      };
    }
    await this.showApi();
  }

  private async showApi(): Promise<void> {
    if (!this.api) {
      if (this.failure) {
        this.post(this.failure);
      }
      return;
    }
    // Before the first message: a draft can have an own server.
    this.draft ??= getDraft(this.context.workspaceState, this.fileKey) ?? (await this.firstDraft());
    this.postApi();
    if (!this.isDraftPosted) {
      this.isDraftPosted = true;
      await this.postDraft();
    }
    await this.refreshFields();
  }

  private postApi(): void {
    if (!this.api) {
      return;
    }
    const selected = this.selectedDotenv();
    const { message, line } = this.failure ?? {};
    this.post({
      type: 'api',
      info: this.api.info,
      server: this.serverUrl(),
      trusted: vscode.workspace.isTrusted,
      remote: vscode.env.remoteName !== undefined,
      copyFormat: getCopyFormat(this.context.globalState),
      environments: {
        names: this.dotenvNames,
        ...(selected === undefined ? {} : { selected }),
      },
      ...(message === undefined
        ? {}
        : { stale: { message, ...(line === undefined ? {} : { line }) } }),
    });
    // The server or the environment can be another one.
    this.workflows.refresh();
  }

  // ----- the request -----

  /** The first endpoint. It is stored with the first change of the user. */
  private async firstDraft(): Promise<Draft> {
    const id = this.api?.info.endpoints[0]?.id;
    const operation = id === undefined ? undefined : await this.api?.operation(id);
    return id !== undefined && operation
      ? { text: fillRequest(operation, this.server()), endpointId: id }
      : { text: '' };
  }

  private async postDraft(): Promise<void> {
    const { text, endpointId } = this.draft ?? { text: '' };
    const isFilled = await this.isFilled();
    this.post({
      type: 'draft',
      text,
      ...(endpointId === undefined ? {} : { endpointId }),
      ...(isFilled ? { isFilled } : {}),
    });
  }

  /** The text is the one of the endpoint, without a change of the user. */
  private async isFilled(): Promise<boolean> {
    const { text, endpointId } = this.draft ?? {};
    const operation = endpointId === undefined ? undefined : await this.api?.operation(endpointId);
    return operation !== undefined && fillRequest(operation, this.server()) === text;
  }

  private async changeDraft(change: Partial<Draft>): Promise<void> {
    const old = this.draft ?? { text: '' };
    const draft = { ...old, ...change };
    if (
      draft.text !== old.text ||
      draft.server !== old.server ||
      draft.endpointId !== old.endpointId
    ) {
      await this.storeDraft(draft);
    }
  }

  private async storeDraft(draft: Draft): Promise<void> {
    this.draft = draft;
    await setDraft(this.context.workspaceState, this.fileKey, draft);
  }

  private serverUrl(): string {
    return this.server()?.url ?? '';
  }

  private server(): RequestServer | undefined {
    return chosenServer(this.draft, this.api?.info.servers ?? []);
  }

  private async fill(endpointId: string): Promise<void> {
    const operation = await this.api?.operation(endpointId);
    if (!operation) {
      return;
    }
    const text = fillRequest(operation, this.server());
    await this.changeDraft({ text, endpointId });
    this.post({ type: 'filled', text, endpointId });
    await this.refreshFields();
  }

  /** A request that nobody changed gets the new server. Else it would silently go to the old one. */
  private async setServer(url: string): Promise<void> {
    if (!this.api) {
      return;
    }
    const { text = '', endpointId } = this.draft ?? {};
    const isUnchanged = await this.isFilled();
    await this.storeDraft({
      text,
      ...(endpointId === undefined ? {} : { endpointId }),
      ...(url === '' ? {} : { server: url }),
    });
    this.postApi();
    if (isUnchanged && endpointId !== undefined) {
      await this.fill(endpointId);
    } else {
      await this.refreshFields();
    }
  }

  // ----- fields -----

  private scheduleFields(): void {
    if (this.isDisposed) {
      return;
    }
    clearTimeout(this.fieldsTimer);
    this.fieldsTimer = setTimeout(() => {
      this.run(this.refreshFields());
    }, FIELDS_DELAY_MS);
  }

  /** The fields of the draft become the fields of the session. */
  private takeDraft(): void {
    if (this.isFrozen) {
      return;
    }
    const text = this.draft?.text ?? '';
    const chosen = this.server();
    const server = chosen && serverText(chosen);
    this.current = { text, server, request: fieldsOf(text, server) };
    this.session.setFields(this.current.request.fields);
  }

  private async setValue(name: string, value: string): Promise<void> {
    const field = this.current.request.fields.find((item) => item.name === name);
    if (field?.type === 'secret') {
      await this.stores.secrets.set(this.fileKey, name, value);
    } else if (!(await this.session.setValue(name, value))) {
      return;
    }
    await this.refreshFields();
  }

  /** Only the ones that have a value. */
  private async readSecrets(): Promise<ReadonlyMap<string, string>> {
    const names = this.current.request.fields.flatMap(({ name, type }) =>
      type === 'secret' ? [name] : [],
    );
    const entries = await Promise.all(
      names.map(async (name) => [name, await this.stores.secrets.get(this.fileKey, name)] as const),
    );
    return new Map(entries.flatMap(([name, value = '']) => (value === '' ? [] : [[name, value]])));
  }

  private async resolve(startScripts: boolean): Promise<Resolved> {
    const { request } = this.current;
    this.secrets = this.readSecrets();
    const [{ views, values, uploads }, secrets] = await Promise.all([
      this.session.resolve(startScripts),
      this.secrets,
    ]);
    // fromEntries: a field named "__proto__" stays a normal value.
    const all = Object.fromEntries([...Object.entries(values), ...secrets]);
    const hidden = hiddenValuesOf(request, all);
    const typed = getPromptValues(this.context.workspaceState, this.fileKey);
    return {
      views: views.map((view) => safeView(view, hidden)),
      values: all,
      // Without the fields of other requests.
      stored: Object.fromEntries(
        request.fields.flatMap(({ name }) => {
          const value = Object.hasOwn(typed, name) ? typed[name] : undefined;
          return value === undefined ? [] : [[name, value] as const];
        }),
      ),
      uploads,
    };
  }

  /** "problems" are the ones that stopped a send. Else the text is checked again. */
  private async refreshFields(problems?: readonly BuildProblem[]): Promise<void> {
    if (!this.draft) {
      return;
    }
    this.takeDraft();
    const run = ++this.fieldsRun;
    const { text, server, request } = this.current;
    const { views, values } = await this.resolve(!this.isFrozen);
    // Only the newest one may post.
    if (run !== this.fieldsRun) {
      return;
    }
    const isIncomplete =
      views.some(({ status }) => status !== 'ok') || emptyNames(request, values).length > 0;
    const read = readRequest(text, values, server);
    const shown = problems ?? (read.ok ? [] : shownProblems(read.problems, isIncomplete));
    this.post({
      type: 'fields',
      fields: views,
      problems: shown.map((problem) => ({
        line: problem.line,
        message: problemText(vscode.l10n, problem),
      })),
      scriptsApproved: this.session.scriptsApproved(),
    });
  }

  // ----- send -----

  private cancel(): void {
    if (!this.sending) {
      return;
    }
    this.sending.abort();
    for (const { name, type } of this.current.request.fields) {
      if (type === 'script') {
        this.session.cancelScript(name);
      }
    }
  }

  /** One at a time. A second one does nothing. */
  private async send(text: string, allowEmpty: boolean): Promise<void> {
    if (this.sending) {
      return;
    }
    const sending = new AbortController();
    this.sending = sending;
    this.post({ type: 'sending', active: true });
    try {
      let outcome: SendOutcome;
      try {
        // Changes before the send count, for example a value that was typed right before. Later ones do not.
        const target = await this.queue.change(async () => {
          await this.changeDraft({ text });
          this.takeDraft();
          this.isFrozen = true;
          return { server: this.current.server, serverUrl: this.serverUrl() || undefined };
        });
        outcome = await runSend(this.sendHost(), {
          text,
          ...target,
          allowEmpty,
          signal: sending.signal,
        });
      } finally {
        this.isFrozen = false;
      }
      await this.showOutcome(outcome);
    } finally {
      this.sending = undefined;
      this.post({ type: 'sending', active: false });
    }
  }

  private sendHost(): SendHost {
    const { secrets, history } = this.stores;
    return {
      isTrusted: () => vscode.workspace.isTrusted,
      resolve: () => this.resolve(false),
      runScripts: () => this.session.refreshScripts(),
      ...secretQuestion(secrets, this.fileKey, () => this.usedDotenv),
      send: (request, signal) => sendRequest(request, { signal }),
      store: (entry) => history.add(this.fileKey, entry),
      now: () => Date.now(),
    };
  }

  private async showOutcome(outcome: SendOutcome): Promise<void> {
    if (this.isDisposed) {
      return;
    }
    await this.refreshFields(outcome.kind === 'problems' ? outcome.problems : undefined);
    switch (outcome.kind) {
      case 'untrusted':
        await ensureTrusted(vscode.l10n.t('Trust this folder to send requests.'), false);
        return;
      case 'cancelled':
      case 'refused':
        return;
      case 'needsApproval':
        warn(vscode.l10n.t('Allow or run the scripts of this file first.'));
        return;
      case 'fieldError':
        this.warnField(outcome.name, outcome.message);
        return;
      case 'problems':
        this.warnProblem(outcome.problems);
        return;
      case 'empty':
        this.post({ type: 'emptyFields', names: outcome.names });
        return;
      case 'done':
        await this.entries.showNew(entryMessage(vscode.l10n, outcome.entry, outcome.shownBody));
        if (outcome.storeError !== undefined) {
          warn(
            vscode.l10n.t('The request is not in the history: {0}', errorText(outcome.storeError)),
          );
        }
        return;
    }
  }

  private warnField(name: string, message: string): void {
    const type = this.current.request.fields.find((field) => field.name === name)?.type;
    // "KEY is not in .env.staging."
    const hasName = type === 'dotenv' && message.startsWith(name + ' ');
    warn(hasName ? message : vscode.l10n.t('{0}: {1}', name, message));
  }

  private warnProblem([first]: readonly BuildProblem[]): void {
    if (first) {
      warn(vscode.l10n.t('Line {0}: {1}', first.line, problemText(vscode.l10n, first)));
    }
  }

  // ----- Copy As -----

  private async copy(format: CopyFormat, text: string): Promise<void> {
    if (this.sending) {
      warn(vscode.l10n.t('Wait until the request is done, then copy it.'));
      return;
    }
    await setCopyFormat(this.context.globalState, format);
    await this.changeDraft({ text });
    this.takeDraft();
    const { server, request } = this.current;
    const { views, values, uploads } = await this.resolve(false);
    // Secrets are only names in the code, so they do not need a value.
    const failed = views.find(({ status, type }) => status === 'error' && !isHiddenType(type));
    if (failed) {
      this.warnField(failed.name, failed.message ?? '');
      return;
    }
    if (views.some(({ status }) => status === 'needsApproval' || status === 'running')) {
      warn(vscode.l10n.t('Allow or run the scripts of this file first.'));
      return;
    }
    const paths = new Map(
      [...uploads].map(([name, { hostPath }]) => [name, this.copyPath(hostPath)] as const),
    );
    const result = copyAs(format, text, values, server, paths);
    if (result.ok) {
      await vscode.env.clipboard.writeText(result.code);
      void vscode.window.showInformationMessage(vscode.l10n.t('The request is in the clipboard.'));
      return;
    }
    const names = emptyOriginNames(text, server, request, values);
    const problems = shownProblems(result.problems, names.length > 0);
    await this.refreshFields(problems);
    if (problems.length > 0) {
      this.warnProblem(problems);
    } else {
      this.post({ type: 'emptyFields', names });
      warn(vscode.l10n.t('Fill in these fields first: {0}', names.join(', ')));
    }
  }

  /** From the folder of the OpenAPI file. Between two drives of Windows there is only the full path. */
  private copyPath(hostPath: string): string {
    const relative = path.relative(path.dirname(this.document.uri.fsPath), hostPath);
    return (path.isAbsolute(relative) ? hostPath : relative).replaceAll(path.sep, '/');
  }

  // ----- history -----

  private async useEntry(id: string): Promise<void> {
    const entry = await this.entries.read(id);
    if (!entry) {
      return;
    }
    for (const [name, value] of Object.entries(entry.values)) {
      await setPromptValue(this.context.workspaceState, this.fileKey, name, value);
    }
    const used = entry.server ?? this.draft?.server;
    // The first server of the file is no choice: it can change in the file.
    const server = used === this.api?.info.servers[0]?.url ? undefined : used;
    await this.storeDraft({ text: entry.text, ...(server === undefined ? {} : { server }) });
    this.postApi();
    await this.postDraft();
    await this.refreshFields();
  }
}
