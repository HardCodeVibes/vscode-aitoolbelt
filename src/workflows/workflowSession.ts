// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// One workflow file in a view: the mode "Workflows" of the API client, and the editor of workflows. Both
// give the file, the way to the view and the OpenAPI file. The messages of the view are checked before.

import path from 'node:path';

import * as vscode from 'vscode';

import { showError, warn } from '../api/dialogs';
import { WorkQueue } from '../archives/workQueue';
import { isOnDisk } from '../utils/folders';
import { type ReadWorkflows, readWorkflows } from './format';
import { neighborsOf, type OpenApiSource } from './openApiSource';
import type { WorkflowsFromWebview, WorkflowsToWebview } from './protocol';
import type { FileInPlace } from './reviewTarget';
import { type PreparedRun, RunPreparation, workflowOf } from './runPreparation';
import { WORKFLOW_LIMITS, type Workflow } from './types';
import { revisionsOf, WorkflowChanges } from './workflowChanges';
import { fieldsOfWorkflow, type WorkflowFields } from './workflowFields';
import { WorkflowInput } from './workflowInput';
import type { ReviewTarget, WorkflowParts } from './workflowParts';
import { WorkflowRuns } from './workflowRuns';

/** Several events come together, for example the change and the save of a file. */
const REFRESH_DELAY_MS = 50;

type Message<T extends WorkflowsFromWebview['type']> = Extract<WorkflowsFromWebview, { type: T }>;

export interface SessionHost {
  /** The workflow file. It does not have to be there. */
  uri: vscode.Uri;
  post(message: WorkflowsToWebview): void;
  /** "link" is "openapi" of the file. Nothing outside of "root" can be used. */
  openApi(
    link: string | undefined,
    root: vscode.Uri | undefined,
  ): Promise<OpenApiSource | undefined>;
  viewColumn(): vscode.ViewColumn | undefined;
  /** The OpenAPI file of the tab. A saved response never replaces it, whatever the link says. */
  openApiFile?: vscode.Uri;
}

/** What the view shows, with everything that belongs to it. */
type Shown = FileInPlace;

export class WorkflowSession implements vscode.Disposable {
  /** Everything that reads or changes the file or its values, in the order of the view. */
  private readonly queue = new WorkQueue();
  private readonly input: WorkflowInput;
  private readonly preparation: RunPreparation;
  private readonly runs: WorkflowRuns;
  private readonly changes: WorkflowChanges;
  private disposables: vscode.Disposable[] = [];

  /** A page asked for the workflows. Before it, nothing is read. */
  private isReady = false;
  private isDisposed = false;
  private timer: NodeJS.Timeout | undefined;
  private shown: Shown | undefined;
  private selected: string | undefined;
  /** The last known one: it still counts when the workflow file is broken. */
  private openApiFile: vscode.Uri | undefined;
  /** The open reviews of this view, with the id of their workflow. */
  private readonly reviews = new Map<AbortController, string>();

  constructor(
    private readonly parts: WorkflowParts,
    private readonly host: SessionHost,
  ) {
    const { uri } = host;
    this.input = new WorkflowInput(parts.context, parts.secrets, uri, () => {
      this.refresh();
    });
    this.preparation = new RunPreparation(parts, uri, this.input, async (link, root) => {
      const openApi = await host.openApi(link, root);
      this.openApiFile = openApi?.uri ?? this.openApiFile;
      return openApi;
    });
    this.changes = new WorkflowChanges(parts, {
      uri,
      post: (message) => {
        this.post(message);
      },
      isDisposed: () => this.isDisposed,
      inQueue: (work) => this.queue.change(work),
      find: (id) => this.shown && workflowOf(this.shown, id),
      serverOf: async (workflow, read) =>
        this.input.filledServer(workflow, await this.preparation.around(read)),
      renamed: async (from, to) => {
        if (from === this.selected && from !== to) {
          this.selected = to;
          await this.runs.select(to);
        }
      },
      update: () => this.update(),
    });
    this.runs = new WorkflowRuns(parts, {
      uri,
      post: (message) => {
        this.post(message);
      },
      prepare: (message) => this.queue.change(() => this.prepare(message)),
      review: (target, signal) => this.showReview(target, signal),
      refusal: (target) => this.refusal(target),
    });
  }

  /** Not before a page asks: most tabs of the client never show the workflows. */
  private listen(): vscode.Disposable[] {
    const { uri } = this.host;
    const placesChanged = (): void => {
      this.input.foldersChanged();
      this.refresh();
    };
    return [
      vscode.workspace.onDidChangeTextDocument(({ document }) => {
        if (document.uri.toString() === uri.toString()) {
          this.refresh();
        }
      }),
      // Also other files: a "file" field can use one that is open in VS Code.
      vscode.workspace.onDidSaveTextDocument(() => {
        this.refresh();
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(placesChanged),
      vscode.workspace.onDidChangeWorkspaceFolders(placesChanged),
      ...this.watchFolder(),
    ];
  }

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.timer);
    this.runs.dispose();
    this.endReviews(() => true);
    this.input.dispose();
    this.disposables.forEach((item) => {
      item.dispose();
    });
  }

  /** The workflow file and the .env files beside it, also when VS Code has no document of them. */
  private watchFolder(): vscode.Disposable[] {
    const { uri } = this.host;
    if (!isOnDisk(uri)) {
      return [];
    }
    // Not the file name as pattern: it can have characters like "[".
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(uri, '..'), '*'),
    );
    const name = path.posix.basename(uri.path).toLowerCase();
    const onFile = (changed: vscode.Uri): void => {
      const other = path.posix.basename(changed.path).toLowerCase();
      if (other === name || other.startsWith('.env')) {
        this.refresh();
      }
    };
    return [
      watcher,
      watcher.onDidCreate(onFile),
      watcher.onDidChange(onFile),
      watcher.onDidDelete(onFile),
    ];
  }

  private post(message: WorkflowsToWebview): void {
    if (!this.isDisposed) {
      this.host.post(message);
    }
  }

  /** Reads everything again. Call it also when the server or the .env file of the client changed. */
  refresh(): void {
    if (!this.isReady || this.isDisposed) {
      return;
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.queue
        .change(() => this.update())
        .catch((error: unknown) => {
          if (!this.isDisposed) {
            showError(error);
          }
        });
    }, REFRESH_DELAY_MS);
  }

  // ----- messages -----

  async receive(message: WorkflowsFromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        if (!this.isReady && !this.isDisposed) {
          this.isReady = true;
          this.disposables = this.listen();
        }
        await this.queue.change(() => this.update());
        await this.runs.restart();
        return;
      case 'openJson':
        await vscode.commands.executeCommand(
          'vscode.openWith',
          this.host.uri,
          'default',
          this.host.viewColumn(),
        );
        return;
      case 'select':
        await this.queue.change(async () => {
          this.selected = message.workflow;
          await this.postFields();
        });
        await this.runs.select(message.workflow);
        return;
      case 'apply':
        await this.changes.apply(message);
        return;
      case 'setValue':
        await this.changeValue((fields) =>
          this.input.setValue(fields, message.name, message.value),
        );
        return;
      case 'useSecret':
        await this.changeValue((fields, { around }) =>
          this.input.copySecret(fields, message.name, around),
        );
        return;
      case 'choosePath':
        await this.choosePath(message.name);
        return;
      case 'openLinked':
        // Only the client has linked files, see apiEditor.ts.
        return;
      case 'run':
        await this.runs.run(message);
        return;
      case 'cancel':
        this.runs.cancel();
        return;
      case 'review':
        await this.review(message.workflow);
        return;
      case 'openRun':
        await this.runs.open(message.id);
        return;
      case 'deleteRun':
        await this.runs.delete(message.id);
        return;
      case 'clearRuns':
        await this.runs.clear();
        return;
      case 'saveRun':
        await this.runs.save(message.id);
        return;
      case 'openResponse':
        await this.runs.openResponse(message.id, message.step);
        return;
      case 'saveResponse':
        await this.runs.saveResponse(message);
        return;
    }
  }

  // ----- the file. Only in the queue -----

  /** The text of a file that cannot be changed now: the document, else the file. */
  private async readOnlyText(): Promise<string | undefined> {
    const { uri } = this.host;
    const document = vscode.workspace.textDocuments.find(
      (item) => !item.isClosed && item.uri.toString() === uri.toString(),
    );
    if (document) {
      return document.getText();
    }
    try {
      const { size } = await vscode.workspace.fs.stat(uri);
      return size > WORKFLOW_LIMITS.fileBytes
        ? undefined
        : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      return undefined;
    }
  }

  /** Posts the file, its approvals and the fields of the selected workflow. */
  private async update(): Promise<void> {
    if (this.isDisposed) {
      return;
    }
    const state = await this.parts.service.read(this.host.uri);
    let read: ReadWorkflows;
    if (state.ok) {
      read = state;
    } else if (state.reason === 'typing' || state.reason === 'untrusted') {
      const text = await this.readOnlyText();
      if (text === undefined) {
        this.shown = undefined;
        this.post({ type: 'none' });
        return;
      }
      read = readWorkflows(text);
    } else {
      this.shown = undefined;
      const { reason, problem } = state;
      if (reason === 'missing') {
        this.endDeletedReviews([]);
      }
      this.post(
        reason === 'missing'
          ? { type: 'none' }
          : { type: 'broken', reason, ...(problem === undefined ? {} : { problem }) },
      );
      return;
    }
    if (!read.ok) {
      this.shown = undefined;
      this.post({ type: 'broken', reason: 'broken', problem: read.problem });
      return;
    }
    const shown: Shown = {
      ok: true,
      file: read.file,
      raw: read.raw,
      around: await this.preparation.around(read),
    };
    this.shown = shown;
    this.endDeletedReviews(shown.file.workflows);
    this.post({
      type: 'file',
      name: path.posix.basename(this.host.uri.path),
      workflows: shown.file.workflows,
      approvals: await this.approvalsOf(shown),
      revisions: revisionsOf(shown),
      ...(shown.around.server === undefined ? {} : { server: shown.around.server.url }),
      trusted: vscode.workspace.isTrusted,
      ...(!state.ok && state.reason === 'typing' ? { readOnly: 'typing' as const } : {}),
    });
    await this.postFields();
  }

  private async approvalsOf(shown: Shown) {
    const states: [string, ReviewTarget['state']][] = [];
    // One after the other: the input knows only one list of fields.
    for (const workflow of shown.file.workflows) {
      const { state } = await this.preparation.target(workflow, shown, shown.around);
      states.push([workflow.id, state]);
    }
    return Object.fromEntries(states);
  }

  // ----- fields. Only in the queue -----

  private async postFields(): Promise<void> {
    const { shown, selected } = this;
    const workflow = shown && selected !== undefined ? workflowOf(shown, selected) : undefined;
    if (shown && workflow) {
      const { views, fields } = await this.input.resolve(workflow, shown.around);
      this.post({
        type: 'fields',
        workflow: workflow.id,
        fields: views,
        problems: fields.problems,
      });
    }
  }

  /** The fields of the selected workflow, as the view shows them. */
  private current(): { fields: WorkflowFields; shown: Shown } | undefined {
    const { shown, selected } = this;
    const workflow = shown && selected !== undefined ? workflowOf(shown, selected) : undefined;
    return shown && workflow
      ? { shown, fields: fieldsOfWorkflow(workflow, shown.around.server?.text) }
      : undefined;
  }

  private changeValue(
    change: (fields: WorkflowFields, shown: Shown) => Promise<void>,
  ): Promise<void> {
    return this.queue.change(async () => {
      const current = this.current();
      if (current) {
        await change(current.fields, current.shown);
        // All of it: the server can use the value, and the approvals depend on the server.
        await this.update();
      }
    });
  }

  private async choosePath(name: string): Promise<void> {
    let dialog: Promise<void> | undefined;
    await this.queue.change(() => {
      const current = this.current();
      // Not awaited here: the queue must go on while the dialog is open.
      dialog = current && this.input.choosePath(current.fields, name);
    });
    await dialog;
  }

  // ----- run and review -----

  /** undefined: the file is broken, or the workflow is not in it. */
  private readReview(id: string): Promise<ReviewTarget | undefined> {
    return this.queue.change(async () => {
      await this.update();
      const { shown } = this;
      const workflow = shown && workflowOf(shown, id);
      return workflow && !this.isDisposed
        ? this.preparation.target(workflow, shown, shown.around)
        : undefined;
    });
  }

  private async review(id: string): Promise<void> {
    const target = await this.readReview(id);
    if (target) {
      await this.showReview(target);
    }
  }

  /** The review ends with "signal", with this view, and when its workflow is deleted. */
  private async showReview(
    target: ReviewTarget,
    signal?: AbortSignal,
  ): Promise<'approved' | 'cancelled'> {
    const { id } = target.workflow;
    const end = new AbortController();
    this.reviews.set(end, id);
    if (this.isDisposed) {
      end.abort();
    }
    try {
      return await this.parts.showReview({
        ...target,
        signal: signal ? AbortSignal.any([signal, end.signal]) : end.signal,
        reload: () => this.readReview(id),
      });
    } finally {
      this.reviews.delete(end);
      // The approvals can be others now.
      this.refresh();
    }
  }

  private endReviews(isOver: (id: string) => boolean): void {
    for (const [end, id] of this.reviews) {
      if (isOver(id)) {
        end.abort();
      }
    }
  }

  /** The user must know why the page is gone: somebody else can have changed the file. */
  private endDeletedReviews(workflows: readonly Workflow[]): void {
    const isDeleted = (id: string): boolean => !workflows.some((workflow) => workflow.id === id);
    const [deleted] = [...this.reviews.values()].filter(isDeleted);
    if (deleted !== undefined) {
      warn(
        vscode.l10n.t(
          'The workflow "{0}" is no longer in the file, so its review was closed.',
          deleted,
        ),
      );
      this.endReviews(isDeleted);
    }
  }

  /** Tells the view what the preparation found. undefined: the workflow cannot run. */
  private async prepare({
    workflow,
    upTo,
    allowEmpty,
  }: Message<'run'>): Promise<PreparedRun | { review: ReviewTarget } | undefined> {
    const prepared = await this.preparation.prepare(workflow, { upTo, allowEmpty });
    if (prepared.views) {
      this.post({ type: 'fields', workflow, ...prepared.views });
    }
    switch (prepared.kind) {
      case 'ready':
        return prepared.run;
      case 'review':
        return { review: prepared.target };
      case 'empty':
        this.post({ type: 'emptyFields', names: prepared.names });
        return undefined;
      case 'problem':
        warn(prepared.text);
        return undefined;
    }
  }

  /**
   * A saved response or run must not replace the files that it comes from. The neighbors always count: the
   * link of a file that is broken from the start is not known.
   */
  private refusal(target: vscode.Uri): string | undefined {
    const { uri: file, openApiFile } = this.host;
    const own = [file, openApiFile, this.openApiFile, ...neighborsOf(file)];
    // Windows and macOS do not see a difference between "A.yaml" and "a.yaml".
    const keyOf = (uri: vscode.Uri): string => uri.toString().toLowerCase();
    return own.some((uri) => uri && keyOf(uri) === keyOf(target))
      ? vscode.l10n.t('This file belongs to the workflows. Choose another file.')
      : undefined;
  }
}
