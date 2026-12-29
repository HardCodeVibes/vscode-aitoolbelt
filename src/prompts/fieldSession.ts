// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The fields of one open file: their values, scripts and dialogs. The prompt form and the API client
// use it. The decisions are in the pure modules (resolver, scriptRunner).

import { realpath } from 'node:fs/promises';
import path from 'node:path';

import * as vscode from 'vscode';

import { readRealPath, resolveArgumentPath, resolveInside, toContainerPath } from './paths';
import { approveScripts, getPromptValues, isScriptsApproved, setPromptValue } from './promptState';
import {
  fieldHostPath,
  fieldSignature,
  isCurrentRun,
  resolveFields,
  workspaceDirOf,
  type DotenvInput,
  type EnvironmentInfo,
  type ResolveInput,
  type ResolveMessage,
  type ResolveResult,
  type ResolverIo,
  type ScriptRunState,
} from './resolver';
import { runPromptScript, type ScriptHost } from './scriptRunner';
import type { FieldDefinition, PlaceholderType } from './template';
import { translateErrorText, translatePromptMessage, translateResolveMessage } from './translate';

/** Longest text that the form takes for one field. */
const MAX_VALUE_LENGTH = 1_000_000;

/** A script does not get the values of these fields. */
const HIDDEN_FROM_SCRIPTS: readonly PlaceholderType[] = ['script', 'secret', 'dotenv', 'upload'];

export interface FieldSessionHost {
  readonly documentUri: vscode.Uri;
  environment(): vscode.WorkspaceFolder | undefined;
  /** Ask for new views: a script started or ended, a path was chosen, or the scripts were approved. */
  changed(what: 'script' | 'path' | 'approval'): void;
  /** Host path of the folder that "file" and "upload" fields can read without an environment. */
  fileRoot?(): string | undefined;
  /** The only folder that "file" and "upload" fields can read, see "agentFileRoot" of ResolveInput. */
  agentFileRoot?(): string | undefined;
  /** The names of the secrets that have a stored value. */
  secrets?(): Promise<ReadonlySet<string>>;
  /** The chosen .env file. */
  dotenv?(): Promise<DotenvInput>;
}

function translateResolve(key: ResolveMessage, ...args: string[]): string {
  return translateResolveMessage(vscode.l10n, key, ...args);
}

function markDefaults(result: ResolveResult, names: ReadonlySet<string>): ResolveResult {
  const views = result.views.map((view) =>
    names.has(view.name) && view.status === 'ok' && view.type !== 'env'
      ? { ...view, usedDefault: true }
      : view,
  );
  return { ...result, views };
}

/** Types whose chosen or default value is the path of a file with content for the request. */
function isContentType(type: PlaceholderType | undefined): boolean {
  return type === 'file' || type === 'upload';
}

export class FieldSession implements vscode.Disposable {
  private readonly fileKey: string;
  private fields: readonly FieldDefinition[] = [];
  private fieldByName = new Map<string, FieldDefinition>();
  /** Name of a field -> the value that it has until the user types or chooses one. */
  private defaults: ReadonlyMap<string, string> = new Map();
  /** They count instead of the stored values, and are never stored. */
  private replacements: Readonly<Record<string, string>> = {};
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
  private disposed = false;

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
    private readonly host: FieldSessionHost,
  ) {
    this.fileKey = host.documentUri.toString();
  }

  dispose(): void {
    this.disposed = true;
    for (const source of this.scriptTokens.values()) {
      source.cancel();
      source.dispose();
    }
    this.scriptTokens.clear();
  }

  private notify(what: Parameters<FieldSessionHost['changed']>[0]): void {
    if (!this.disposed) {
      this.host.changed(what);
    }
  }

  /**
   * "defaults" are for "text", "multiline", "env", "file" and "upload". The one of a file is a path like
   * in the template, but the user can choose another file. "replacements" count instead of the stored
   * values until the next call. Only for "text" and "multiline": for a file, it would be a path that nobody
   * chose.
   */
  setFields(
    fields: readonly FieldDefinition[],
    defaults: ReadonlyMap<string, string> = new Map(),
    replacements: Readonly<Record<string, string>> = {},
  ): void {
    this.defaults = defaults;
    this.replacements = replacements;
    this.fields = fields.map((field) => {
      const start = field.type === 'env' ? defaults.get(field.name) : undefined;
      return start === undefined || field.argument !== undefined
        ? field
        : { ...field, argument: start };
    });
    this.fieldByName = new Map(fields.map((field) => [field.name, field]));
    this.syncScripts();
  }

  private environmentInfo(folder: vscode.WorkspaceFolder | undefined): EnvironmentInfo | undefined {
    return folder ? { name: folder.name, dir: folder.uri.fsPath } : undefined;
  }

  /** A host path as a Uri on the machine of the files (works in remote windows too). */
  private toUri(hostPath: string): vscode.Uri {
    const base = this.host.environment()?.uri ?? this.host.documentUri;
    const fileUri = vscode.Uri.file(hostPath);
    return base.scheme === 'file' ? fileUri : base.with({ path: fileUri.path });
  }

  /** What the user typed or chose. */
  private typedValues(): Record<string, string> {
    const stored = getPromptValues(this.context.workspaceState, this.fileKey);
    // fromEntries: a field named "__proto__" stays a normal value.
    return Object.fromEntries([...Object.entries(stored), ...Object.entries(this.replacements)]);
  }

  /** What the user typed or chose, else the default. */
  private storedValues(): Record<string, string> {
    const stored = this.typedValues();
    if (this.defaults.size === 0) {
      return stored;
    }
    const info = this.environmentInfo(this.host.environment());
    const workspaceDir = info ? workspaceDirOf(info) : this.promptDir();
    const defaults = [...this.defaults].map(([name, value]): [string, string] => [
      name,
      isContentType(this.fieldByName.get(name)?.type) && value !== ''
        ? resolveArgumentPath(value, this.promptDir(), workspaceDir)
        : value,
    ]);
    // fromEntries: a field named "__proto__" stays a normal value.
    return Object.fromEntries([...defaults, ...Object.entries(stored)]);
  }

  scriptsApproved(): boolean {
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
      .then(() => this.runQueued(name, generation, environment))
      .catch(() => undefined);
  }

  private isCurrent(name: string, generation: number): boolean {
    return isCurrentRun(
      generation,
      this.scriptGenerations.get(name) ?? -1,
      this.fieldByName.get(name)?.type === 'script' && !this.disposed,
    );
  }

  private async runQueued(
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
      this.notify('script');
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

    // ctx.values: the other fields, not the scripts, and nothing that must stay hidden.
    const unreadable = this.fields.filter(
      ({ type }) => type === 'secret' || type === 'dotenv' || type === 'upload',
    );
    const others = await this.resolveFor(
      this.fields.filter((f) => !HIDDEN_FROM_SCRIPTS.includes(f.type)),
      environment,
    );
    if (!this.isCurrent(name, generation)) {
      return;
    }
    // fromEntries: a field named "__proto__" stays a normal value.
    const values = Object.fromEntries(
      others.views.map((view) => [view.name, others.values[view.name] ?? '']),
    );
    // An error, because "undefined" could get into a request without a word.
    for (const { name: hidden, type } of unreadable) {
      Object.defineProperty(values, hidden, {
        enumerable: false,
        get: () => {
          throw new Error(
            type === 'upload'
              ? vscode.l10n.t('Scripts cannot read the file of the field {0}.', hidden)
              : vscode.l10n.t('Scripts cannot read the secret or .env value {0}.', hidden),
          );
        },
      });
    }

    const source = new vscode.CancellationTokenSource();
    this.scriptTokens.set(name, source);
    this.scriptStates.set(name, { kind: 'running' });
    this.notify('script');

    const workspaceDir = workspaceDirOf(info);
    const ctx = {
      promptFile: this.host.documentUri,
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

  cancelScript(name: string): void {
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
  async waitForScripts(): Promise<void> {
    let current: Promise<void>;
    do {
      current = this.scriptQueue;
      await current;
    } while (current !== this.scriptQueue);
  }

  /**
   * Runs a script now, also without the approval for all scripts of the file. Call it only for a
   * click of the user on this script.
   */
  runScript(name: string): void {
    const environment = this.host.environment();
    // First, so that the next resolve() does not drop the new result.
    this.checkEnvironmentChange(environment);
    if (environment && vscode.workspace.isTrusted) {
      this.enqueueScript(name, environment);
    }
  }

  /** Starts every approved script again. False: scripts may not run on their own here. */
  rerunScripts(): boolean {
    const environment = this.host.environment();
    if (!environment || !vscode.workspace.isTrusted || !this.scriptsApproved()) {
      return false;
    }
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
    return true;
  }

  /** Runs the approved scripts again and waits for all scripts. */
  async refreshScripts(): Promise<void> {
    // First, so that the next resolve() does not drop the new results.
    this.checkEnvironmentChange(this.host.environment());
    this.rerunScripts();
    await this.waitForScripts();
  }

  /** Asks with a modal dialog if the scripts of this file may always run. */
  async approveScripts(): Promise<void> {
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
    this.notify('approval');
  }

  // ----- fields -----

  private promptDir(): string {
    return path.dirname(this.host.documentUri.fsPath);
  }

  private async resolveFor(
    fields: readonly FieldDefinition[],
    environment: vscode.WorkspaceFolder | undefined,
  ): Promise<ResolveResult> {
    const input: ResolveInput = {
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
    };
    const fileRoot = this.host.fileRoot?.();
    if (fileRoot !== undefined) {
      input.fileRoot = fileRoot;
    }
    const agentFileRoot = this.host.agentFileRoot?.();
    if (agentFileRoot !== undefined) {
      input.agentFileRoot = agentFileRoot;
    }
    // Only asked when a field needs it. The prompt form has no such fields.
    if (this.host.secrets && fields.some((f) => f.type === 'secret')) {
      input.secrets = await this.host.secrets();
    }
    if (this.host.dotenv && fields.some((f) => f.type === 'dotenv')) {
      input.dotenv = await this.host.dotenv();
    }
    return resolveFields(input, this.io);
  }

  /**
   * The views and values of all fields. Starts approved scripts that have no result yet, but not with
   * "startScripts" false: the caller runs them itself.
   */
  resolve(startScripts = true): Promise<ResolveResult> {
    const environment = this.host.environment();
    this.checkEnvironmentChange(environment);
    if (startScripts) {
      this.scheduleAutoRuns(environment);
    }
    const typed = this.typedValues();
    const names = [...this.defaults.keys()].filter((name) => !Object.hasOwn(typed, name));
    const result = this.resolveFor(this.fields, environment);
    return names.length === 0 ? result : result.then((all) => markDefaults(all, new Set(names)));
  }

  /** Stores typed text. False: the field does not take this text. */
  async setValue(name: string, value: string): Promise<boolean> {
    const field = this.fieldByName.get(name);
    if (
      (field?.type !== 'text' && field?.type !== 'multiline') ||
      value.length > MAX_VALUE_LENGTH
    ) {
      return false;
    }
    await setPromptValue(this.context.workspaceState, this.fileKey, field.name, value);
    return true;
  }

  /** Asks for the file of a field without an argument, and stores its path. */
  async choosePath(name: string): Promise<void> {
    const field = this.fieldByName.get(name);
    if (
      !field ||
      (!isContentType(field.type) && field.type !== 'path' && field.type !== 'script') ||
      (field.argument !== undefined && field.argument !== '')
    ) {
      return;
    }
    const isPath = field.type === 'path';
    const uris = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.joinPath(this.host.documentUri, '..'),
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
    const base = this.host.environment()?.uri ?? this.host.documentUri;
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
    this.notify('path');
  }
}
