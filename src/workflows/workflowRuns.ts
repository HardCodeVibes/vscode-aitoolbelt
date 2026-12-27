// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The run and the stored runs of one view. The session gives the checked workflow and its values.

import * as vscode from 'vscode';

import { errorText, warn } from '../api/dialogs';
import { openResponse, pickSaveTarget, saveResponse } from '../api/responseActions';
import { secretQuestion } from '../api/secretQuestion';
import { sendRequest } from '../api/send';
import { agree, untilCancelled } from '../api/sendFlow';
import { fileKey } from '../utils/folders';
import { ensureTrusted } from '../utils/trust';
import { runScript } from './engine/client';
import type { WorkflowsFromWebview, WorkflowsToWebview } from './protocol';
import { runWorkflow } from './runner';
import { lineOf, runAsJson } from './runStore';
import type { RunHost, RunInput, StepRun, WorkflowRun } from './runTypes';
import { ProgressViews, stepView } from './runViews';
import type { ReviewTarget, ShowReview, WorkflowParts } from './workflowParts';

type RunMessage = Extract<WorkflowsFromWebview, { type: 'run' }>;

export interface PreparedRun {
  input: Omit<RunInput, 'signal' | 'upTo'>;
  /** The name of the .env file that the values come from. */
  environment: string | undefined;
}

export interface RunsHost {
  uri: vscode.Uri;
  post(message: WorkflowsToWebview): void;
  /**
   * Reads the file and all values, and checks them. "review": the user must approve it first.
   * undefined: it cannot run, and the user knows why.
   */
  prepare(message: RunMessage): Promise<PreparedRun | { review: ReviewTarget } | undefined>;
  /** Shows the review until the user decides or the signal ends it. */
  review(target: ReviewTarget, signal: AbortSignal): ReturnType<ShowReview>;
  /** Why this file must not be replaced. */
  refusal(target: vscode.Uri): string | undefined;
}

interface ActiveRun {
  workflow: string;
  controller: AbortController;
  steps: readonly StepRun[];
  current: string | undefined;
  views: ProgressViews;
}

export class WorkflowRuns implements vscode.Disposable {
  private active: ActiveRun | undefined;
  private shown: Extract<WorkflowsToWebview, { type: 'run' }> | undefined;
  /** The workflow whose runs the view shows. */
  private selected: string | undefined;

  constructor(
    private readonly parts: WorkflowParts,
    private readonly host: RunsHost,
  ) {}

  /** The run ends as cancelled, and it is still stored. */
  dispose(): void {
    this.active?.controller.abort();
  }

  cancel(): void {
    this.active?.controller.abort();
  }

  async select(workflow: string): Promise<void> {
    this.selected = workflow;
    await this.postList();
  }

  /** For a new page. */
  async restart(): Promise<void> {
    await this.postList();
    if (this.shown) {
      this.host.post(this.shown);
    }
    if (this.active) {
      this.active.views.restart();
      this.postProgress(this.active);
    }
  }

  // ----- run -----

  /** One at a time. */
  async run(message: RunMessage): Promise<void> {
    if (this.active) {
      if (this.active.workflow !== message.workflow) {
        warn(vscode.l10n.t('Another workflow is running. Wait for its end, or cancel it.'));
      }
      return;
    }
    const active: ActiveRun = {
      workflow: message.workflow,
      controller: new AbortController(),
      steps: [],
      current: undefined,
      views: new ProgressViews(),
    };
    this.active = active;
    this.postProgress(active);
    const { running } = this.parts;
    let key: string | undefined;
    try {
      const name = JSON.stringify([await fileKey(this.host.uri), message.workflow]);
      if (running.has(name)) {
        warn(vscode.l10n.t('This workflow already runs in another tab.'));
        return;
      }
      running.add(name);
      key = name;
      const ready = await this.ready(message, active.controller.signal);
      if (ready) {
        await this.execute(active, ready, message.upTo);
      }
    } finally {
      if (key !== undefined) {
        running.delete(key);
      }
      this.active = undefined;
      this.host.post({ type: 'idle' });
    }
  }

  private async ready(message: RunMessage, signal: AbortSignal): Promise<PreparedRun | undefined> {
    if (!vscode.workspace.isTrusted) {
      await ensureTrusted(vscode.l10n.t('Trust this folder to run workflows.'), false);
      return undefined;
    }
    try {
      let ready = await untilCancelled(signal, this.host.prepare(message));
      if (ready && 'review' in ready) {
        const answer = await untilCancelled(signal, this.host.review(ready.review, signal));
        if (answer !== 'approved') {
          return undefined;
        }
        // The file and the values can be others now, so all of it is checked again.
        ready = await untilCancelled(signal, this.host.prepare(message));
      }
      if (ready && 'review' in ready) {
        warn(vscode.l10n.t('The workflow has changed since the review. Run it again.'));
        return undefined;
      }
      return ready;
    } catch (error) {
      if (signal.aborted) {
        return undefined;
      }
      throw error;
    }
  }

  private async execute(
    active: ActiveRun,
    { input, environment }: PreparedRun,
    upTo: string | undefined,
  ): Promise<void> {
    const { signal } = active.controller;
    const run = await runWorkflow(this.runHost(active, environment), {
      ...input,
      signal,
      ...(upTo === undefined ? {} : { upTo }),
    });
    let id = '';
    try {
      id = await this.parts.runs.add(await fileKey(this.host.uri), run);
    } catch (error) {
      warn(vscode.l10n.t('The run could not be stored: {0}', errorText(error)));
    }
    await this.postList();
    this.show({ ...run, id });
  }

  private runHost(active: ActiveRun, environment: string | undefined): RunHost {
    const { context, secrets } = this.parts;
    const worker = vscode.Uri.joinPath(context.extensionUri, 'dist', 'scriptWorker.mjs').fsPath;
    const question = secretQuestion(secrets, this.host.uri.toString(), () => environment);
    return {
      send: sendRequest,
      runScript: (job, host, signal) => runScript(worker, job, host, signal),
      agree: (request, values, signal) =>
        agree(question, request, values, (work) => untilCancelled(signal, work)),
      progress: (steps, running) => {
        active.steps = steps;
        active.current = running;
        this.postProgress(active);
      },
      now: () => Date.now(),
    };
  }

  private postProgress({ workflow, steps, current, views }: ActiveRun): void {
    this.host.post({
      type: 'running',
      workflow,
      steps: views.of(steps),
      ...(current === undefined ? {} : { current }),
    });
  }

  private show(run: WorkflowRun): void {
    this.shown = {
      type: 'run',
      line: lineOf(run),
      workflow: run.workflow,
      steps: run.steps.map((step) => stepView(step)),
    };
    this.host.post(this.shown);
  }

  // ----- stored runs -----

  async postList(): Promise<void> {
    if (this.selected !== undefined) {
      const lines = await this.parts.runs.list(await fileKey(this.host.uri));
      this.host.post({
        type: 'runs',
        lines: lines.filter(({ workflow }) => workflow === this.selected),
      });
    }
  }

  /** Another window can delete a run that is still in the list here. */
  private async read(id: string): Promise<WorkflowRun | undefined> {
    const run = await this.parts.runs.read(await fileKey(this.host.uri), id);
    if (!run) {
      warn(vscode.l10n.t('This run is no longer stored.'));
      await this.postList();
    }
    return run;
  }

  async open(id: string): Promise<void> {
    const run = await this.read(id);
    if (run) {
      this.show(run);
    }
  }

  /** Without an id: all runs of the file. */
  async delete(id?: string): Promise<void> {
    await this.parts.runs.delete(await fileKey(this.host.uri), id);
    if (id === undefined || this.shown?.line.id === id) {
      this.shown = undefined;
    }
    await this.postList();
  }

  async clear(): Promise<void> {
    const clear = vscode.l10n.t('Clear Runs');
    const answer = await vscode.window.showWarningMessage(
      vscode.l10n.t('Delete the stored runs of all workflows in this file?'),
      { modal: true },
      clear,
    );
    if (answer === clear) {
      await this.delete();
    } else {
      // The page waits for the answer. The same list says that nothing was deleted.
      await this.postList();
    }
  }

  async save(id: string): Promise<void> {
    const run = await this.read(id);
    if (!run) {
      return;
    }
    const target = await pickSaveTarget(
      vscode.l10n.t('Save Run'),
      vscode.Uri.joinPath(this.host.uri, '..'),
      `${run.workflow.id}-run.json`,
    );
    const reason = target && this.host.refusal(target);
    if (reason !== undefined) {
      warn(reason);
    } else if (target) {
      await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(runAsJson(run)));
    }
  }

  async openResponse(id: string, step: string): Promise<void> {
    const response = await this.responseOf(id, step);
    if (response) {
      await openResponse(response);
    }
  }

  async saveResponse({
    id,
    step,
    choice,
  }: Extract<WorkflowsFromWebview, { type: 'saveResponse' }>): Promise<void> {
    const response = await this.responseOf(id, step);
    if (response) {
      const folder = vscode.Uri.joinPath(this.host.uri, '..');
      await saveResponse(response, choice, folder, (target) => this.host.refusal(target));
    }
  }

  private async responseOf(id: string, step: string): Promise<StepRun['response']> {
    return (await this.read(id))?.steps.find((item) => item.id === step)?.response;
  }
}
