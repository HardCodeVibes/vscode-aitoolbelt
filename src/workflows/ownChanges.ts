// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The revisions that the own changes of one view made. The view can send a second change before it has the
 * file with the first one: its "base" is the old revision then, although only the view changed the part.
 */

import type { Data } from '../api/data';
import { remember } from '../utils/savedDocuments';
import { readWorkflows } from './format';
import { changeWorkflows } from './operations';
import { stepRevision, workflowRevision } from './revision';
import type { WorkflowOperation } from './types';

/** The ids of the parts of a workflow, before and after the operation. */
interface Moved {
  workflow: [before: string, after: string];
  step?: [before: string, after: string];
}

function movedBy(operation: WorkflowOperation): Moved | undefined {
  switch (operation.op) {
    case 'addWorkflow':
    case 'copyWorkflow':
    case 'deleteWorkflow':
      return undefined;
    case 'updateWorkflow':
      return { workflow: [operation.id, operation.change.id ?? operation.id] };
    case 'updateStep':
      return {
        workflow: [operation.workflow, operation.workflow],
        step: [operation.id, operation.change.id ?? operation.id],
      };
    default:
      return { workflow: [operation.workflow, operation.workflow] };
  }
}

function rawOf(text: string): Data | undefined {
  const read = readWorkflows(text);
  return read.ok ? read.raw : undefined;
}

export class OwnChanges {
  /** Old revision -> the revision that the own changes made of it. */
  private readonly newest = new Map<string, string>();

  /** The revision that this part has now, if only the view changed it since "base". */
  after(base: string): string | undefined {
    return this.newest.get(base);
  }

  /**
   * "before" was read before the change, and "after" is the file with it. Somebody else can have written
   * in between. So a part counts only if the operation alone makes the new part of the old one.
   */
  add(before: string, operation: WorkflowOperation, after: string): void {
    const moved = movedBy(operation);
    const change = moved && changeWorkflows(before, operation);
    const [old, expected, now] = [
      rawOf(before),
      change?.ok ? rawOf(change.text) : undefined,
      rawOf(after),
    ];
    if (!moved || !old || !expected || !now) {
      return;
    }
    const [from, to] = moved.workflow;
    this.addPart(
      workflowRevision(old, from),
      workflowRevision(expected, to),
      workflowRevision(now, to),
    );
    if (moved.step) {
      const [step, newStep] = moved.step;
      this.addPart(
        stepRevision(old, from, step),
        stepRevision(expected, to, newStep),
        stepRevision(now, to, newStep),
      );
    }
  }

  private addPart(
    old: string | undefined,
    expected: string | undefined,
    now: string | undefined,
  ): void {
    if (old === undefined || now === undefined || expected !== now || old === now) {
      return;
    }
    for (const [base, newest] of this.newest) {
      if (newest === old) {
        this.newest.set(base, now);
      }
    }
    remember(this.newest, old, now);
    // It is the newest one itself, for example after a change and the way back.
    this.newest.delete(now);
  }
}
