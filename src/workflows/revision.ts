// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Hashes of the content of a workflow file. The long one is for the approval. The short ones show if
 * a part has changed since the view got it. "raw" is always the data of the whole file, as
 * "readWorkflows" gives it. Uses node:crypto: the WebView gets the revisions from the extension.
 */

import { createHash } from 'node:crypto';

import { isData, type Data } from '../api/data';
import { coveredServer } from './hosts';
import type { Workflow, WorkflowOperation } from './types';

const REVISION_LENGTH = 16;

/** JSON with sorted keys and without spaces. The order in a list counts. */
export function sortedJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(sortedJson).join(',')}]`;
  }
  if (!isData(value)) {
    return JSON.stringify(value);
  }
  const fields = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`);
  return `{${fields.join(',')}}`;
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(sortedJson(value)).digest('hex');
}

function findIn(owner: Data | undefined, key: 'workflows' | 'steps', id: string): Data | undefined {
  const list: unknown = owner?.[key];
  return Array.isArray(list)
    ? list.find((item): item is Data => isData(item) && item['id'] === id)
    : undefined;
}

const revisionOf = (part: Data | undefined): string | undefined =>
  part && hashOf(part).slice(0, REVISION_LENGTH);

/**
 * All fields of a workflow, also unknown ones, without the layout and the order of the keys. Also the
 * server of the file, when the workflow can use it: its path decides where a request goes.
 */
export function workflowHash(workflow: Workflow, raw: Data): string {
  const data = rawWorkflow(raw, workflow.id);
  if (data === undefined) {
    throw new Error(`The file has no workflow "${workflow.id}".`);
  }
  const server = coveredServer(workflow, raw['server']);
  return hashOf(server === undefined ? data : [data, server]);
}

/** The workflow as it is in the file, with unknown fields. Undefined: it is not in the file. */
export function rawWorkflow(raw: Data, id: string): Data | undefined {
  return findIn(raw, 'workflows', id);
}

/** Of the workflow with all its steps. Undefined: it is not in the file. */
export function workflowRevision(raw: Data, id: string): string | undefined {
  return revisionOf(rawWorkflow(raw, id));
}

export function stepRevision(raw: Data, workflow: string, id: string): string | undefined {
  return revisionOf(findIn(rawWorkflow(raw, workflow), 'steps', id));
}

/**
 * The revision that "base" of an operation must have. A change of the text of a step and its delete
 * need only the step, so two sides can change two steps. A new id of a step also changes other steps,
 * so it needs the workflow, like all others. null: the operation replaces nothing.
 * Undefined: the part is not in the file.
 */
export function baseRevision(raw: Data, operation: WorkflowOperation): string | null | undefined {
  switch (operation.op) {
    case 'addWorkflow':
    case 'addStep':
      return null;
    case 'updateWorkflow':
    case 'copyWorkflow':
    case 'deleteWorkflow':
      return workflowRevision(raw, operation.id);
    case 'updateStep': {
      const { id = operation.id } = operation.change;
      return id === operation.id
        ? stepRevision(raw, operation.workflow, operation.id)
        : workflowRevision(raw, operation.workflow);
    }
    case 'deleteStep':
      return stepRevision(raw, operation.workflow, operation.id);
    case 'copyStep':
    case 'moveStep':
      return workflowRevision(raw, operation.workflow);
  }
}
