// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The changes of one view: the question before a delete, the revisions, the write and the answer. The
// session gives the state of the file and shows it again after each change.

import * as vscode from 'vscode';

import { warn } from '../api/dialogs';
import { type ReadWorkflows, readWorkflows } from './format';
import { changeWorkflows } from './operations';
import { OwnChanges } from './ownChanges';
import type { WorkflowRevisions, WorkflowsFromWebview, WorkflowsToWebview } from './protocol';
import { stepRevision, workflowRevision } from './revision';
import type { Workflow, WorkflowOperation } from './types';
import type { WorkflowParts } from './workflowParts';
import type { WorkflowState } from './workflowService';

type Read = Extract<ReadWorkflows, { ok: true }>;
type Answer = Omit<Extract<WorkflowsToWebview, { type: 'applied' }>, 'type' | 'request'>;

export interface ChangesHost {
  uri: vscode.Uri;
  post(message: WorkflowsToWebview): void;
  isDisposed(): boolean;
  /** Runs in the queue of the session. */
  inQueue<T>(work: () => Promise<T>): Promise<T>;
  /** The workflow that the view shows. */
  find(id: string): Workflow | undefined;
  /** The filled in server for this workflow of this file. */
  serverOf(workflow: Workflow, file: Read): Promise<string | undefined>;
  renamed(from: string, to: string): Promise<void>;
  /** Shows the file again. */
  update(): Promise<void>;
}

export function revisionsOf({ file, raw }: Read): Record<string, WorkflowRevisions> {
  return Object.fromEntries(
    file.workflows.map(({ id, steps }) => [
      id,
      {
        workflow: workflowRevision(raw, id) ?? '',
        steps: Object.fromEntries(
          steps.map((step) => [step.id, stepRevision(raw, id, step.id) ?? '']),
        ),
      },
    ]),
  );
}

/** The id that the workflow of the operation has after it. */
function workflowAfter(operation: WorkflowOperation): string {
  switch (operation.op) {
    case 'addWorkflow':
      return operation.workflow.id;
    case 'updateWorkflow':
      return operation.change.id ?? operation.id;
    case 'copyWorkflow':
    case 'deleteWorkflow':
      return operation.id;
    default:
      return operation.workflow;
  }
}

export class WorkflowChanges {
  private readonly own = new OwnChanges();

  constructor(
    private readonly parts: WorkflowParts,
    private readonly host: ChangesHost,
  ) {}

  async apply({
    request,
    operation,
    base,
  }: Extract<WorkflowsFromWebview, { type: 'apply' }>): Promise<void> {
    const { host } = this;
    let answer: Answer = {
      error: vscode.l10n.t('The change failed. Look at the workflow and try again.'),
    };
    try {
      // Not in the queue: a question can be open for a long time.
      if (await this.mayApply(operation)) {
        answer = await host.inQueue(() => this.write(operation, base));
      } else {
        answer = { cancelled: true };
      }
    } finally {
      // The view waits for an answer.
      host.post({ type: 'applied', request, ...answer });
      if (host.isDisposed() && answer.error !== undefined) {
        // A closed tab cannot show it.
        warn(answer.error);
      }
    }
  }

  /** The mode "Workflows" of the client has no undo, so a delete asks. */
  private async mayApply(operation: WorkflowOperation): Promise<boolean> {
    if (operation.op !== 'deleteWorkflow' && operation.op !== 'deleteStep') {
      return true;
    }
    const isStep = operation.op === 'deleteStep';
    const workflow = this.host.find(isStep ? operation.workflow : operation.id);
    const part = isStep ? workflow?.steps.find(({ id }) => id === operation.id) : workflow;
    const title = part?.title ?? operation.id;
    const remove = vscode.l10n.t('Delete');
    const answer = await vscode.window.showWarningMessage(
      isStep
        ? vscode.l10n.t('Delete the step "{0}"?', title)
        : vscode.l10n.t('Delete the workflow "{0}" with all its steps?', title),
      { modal: true },
      remove,
    );
    return answer === remove;
  }

  private async write(operation: WorkflowOperation, base: string | undefined): Promise<Answer> {
    const { service, changes } = this.parts;
    const { uri } = this.host;
    const state = await service.read(uri);
    const before = this.textOf(state);
    const change = before === undefined ? undefined : changeWorkflows(before, operation);
    const server = change?.ok ? await this.serverFor(operation, change.text) : undefined;
    if (before !== undefined && change?.ok) {
      // Before the write: the user can undo it at once.
      changes.add(before, change.text);
    }
    let result = await service.apply(uri, operation, server, base);
    const newest = base === undefined ? undefined : this.own.after(base);
    if (!result.ok && result.stale && newest !== undefined) {
      // The view did not have its own last change yet. A change of somebody else stays stale.
      result = await service.apply(uri, operation, server, newest);
    }
    if (result.ok) {
      if (state.ok) {
        this.own.add(state.text, operation, result.text);
      }
      if (operation.op === 'updateWorkflow') {
        await this.host.renamed(operation.id, workflowAfter(operation));
      }
    }
    // The view must have the new file before the answer.
    await this.host.update();
    if (!result.ok) {
      return { error: result.message, ...(result.stale ? { stale: true } : {}) };
    }
    return result.scripts === undefined ? {} : { scripts: result.scripts };
  }

  /** '': the first workflow makes the file. undefined: the service refuses the change. */
  private textOf(state: WorkflowState): string | undefined {
    if (state.ok) {
      return state.text;
    }
    return state.reason === 'missing' ? '' : undefined;
  }

  /**
   * The filled in server, for the approval that a change keeps. The workflow after the change counts:
   * the next check and the next run fill in the server with its fields.
   */
  private async serverFor(
    operation: WorkflowOperation,
    after: string,
  ): Promise<string | undefined> {
    const read = readWorkflows(after);
    const id = workflowAfter(operation);
    const workflow = read.ok ? read.file.workflows.find((item) => item.id === id) : undefined;
    return read.ok && workflow ? this.host.serverOf(workflow, read) : undefined;
  }
}
