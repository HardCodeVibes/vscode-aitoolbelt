// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The changes of the structure of a .http-workflows file. They change the objects of the file, so
 * unknown fields and the order of the keys stay. Pure: no vscode import.
 */

import type { Data } from '../api/data';
import { jsonLike } from '../utils/jsonLike';
import { readWorkflows } from './format';
import { freeId, type IdKind } from './ids';
import type { WorkflowOperation } from './types';

export { freeId } from './ids';
export type { WorkflowOperation } from './types';

/** "scripts" are the ids of the scripts that still name the old id of a renamed step. */
export type ChangeResult =
  { ok: true; text: string; scripts?: string[] } | { ok: false; message: string };

class Refused extends Error {}

export function newFileText(openapi?: string): string {
  const file = { version: 1, ...(openapi ? { openapi } : {}), workflows: [] };
  return JSON.stringify(file, null, 2) + '\n';
}

/** A list of the file, made when it is missing. readWorkflows has checked its type. */
function listOf(object: Data, key: 'workflows' | 'steps'): Data[] {
  object[key] ??= [];
  return object[key] as Data[];
}

function find(list: Data[], id: string, kind: IdKind): { item: Data; index: number } {
  const index = list.findIndex((item) => item['id'] === id);
  const item = list[index];
  if (!item) {
    throw new Refused(`There is no ${kind} "${id}".`);
  }
  return { item, index };
}

const idsOf = (list: Data[]): string[] => list.map((item) => item['id'] as string);

const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Texts are lists of lines in the file. */
function asLines(step: object): Data {
  const result: Data = { ...step };
  for (const key of ['request', 'script']) {
    const value = result[key];
    if (typeof value === 'string') {
      result[key] = value.split(/\r\n?|\n/);
    }
  }
  return result;
}

/** Sets the fields of a change. An empty value removes an optional field. */
function assign(target: Data, change: object): void {
  for (const [key, value] of Object.entries(change)) {
    const empty =
      value === undefined ||
      value === null ||
      (value === '' && key === 'description') ||
      (value === '' && key === 'title' && 'type' in target) ||
      (Array.isArray(value) && value.length === 0 && key !== 'request' && key !== 'script');
    if (empty) {
      Reflect.deleteProperty(target, key);
    } else {
      target[key] = value;
    }
  }
}

function textOf(value: unknown): string {
  return Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : '';
}

/**
 * Gives "${steps.from…}" in the later request steps the new id. Scripts are not changed: the answer
 * names the ones that have the old id.
 */
function renameStep(steps: Data[], index: number, from: string, to: string): string[] {
  // A step id has only letters, digits and "_", so it needs no escape. "$${" is plain text.
  const placeholder = new RegExp(`(?<!\\$)(\\$\\{\\s*steps\\.)${from}(?=[.:}\\s])`, 'g');
  const renamed = (line: string) => line.replace(placeholder, (_, start: string) => start + to);
  for (const step of steps.slice(index + 1)) {
    const request = step['request'];
    if (step['type'] !== 'request') {
      continue;
    }
    step['request'] = Array.isArray(request)
      ? (request as string[]).map(renamed)
      : renamed(textOf(request));
  }
  const word = new RegExp(`\\b${from}\\b`);
  return idsOf(
    steps
      .slice(index + 1)
      .filter((step) => step['type'] === 'script' && word.test(textOf(step['script']))),
  );
}

/** Changes "file". Returns the scripts that name the old id of a renamed step. */
function apply(file: Data, operation: WorkflowOperation): string[] {
  const workflows = listOf(file, 'workflows');
  switch (operation.op) {
    case 'addWorkflow': {
      const { steps } = operation.workflow;
      if (!Array.isArray(steps)) {
        throw new Refused('The new workflow has no list of steps.');
      }
      workflows.push({ ...operation.workflow, steps: steps.map(asLines) });
      return [];
    }
    case 'updateWorkflow':
      assign(find(workflows, operation.id, 'workflow').item, operation.change);
      return [];
    case 'copyWorkflow': {
      const { item, index } = find(workflows, operation.id, 'workflow');
      const id = freeId(operation.id, idsOf(workflows), 'workflow');
      workflows.splice(index + 1, 0, { ...copyOf(item), id });
      return [];
    }
    case 'deleteWorkflow':
      workflows.splice(find(workflows, operation.id, 'workflow').index, 1);
      return [];
    default:
      break;
  }
  const steps = listOf(find(workflows, operation.workflow, 'workflow').item, 'steps');
  if (operation.op === 'addStep') {
    steps.splice(Math.max(0, operation.at ?? steps.length), 0, asLines(operation.step));
    return [];
  }
  const { item, index } = find(steps, operation.id, 'step');
  switch (operation.op) {
    case 'updateStep': {
      const { id } = operation.change;
      const renames = id !== undefined && id !== operation.id;
      if (renames && idsOf(steps).includes(id)) {
        throw new Refused(`There is already a step "${id}".`);
      }
      assign(item, asLines(operation.change));
      return renames ? renameStep(steps, index, operation.id, id) : [];
    }
    case 'copyStep':
      steps.splice(index + 1, 0, {
        ...copyOf(item),
        id: freeId(operation.id, idsOf(steps), 'step'),
      });
      return [];
    case 'deleteStep':
      steps.splice(index, 1);
      return [];
    case 'moveStep':
      steps.splice(index, 1);
      steps.splice(Math.max(0, operation.to), 0, item);
      return [];
  }
}

/** The text of the file after a change. The result is checked like a file that is read. */
export function changeWorkflows(text: string, operation: WorkflowOperation): ChangeResult {
  const read = readWorkflows(text);
  if (!read.ok) {
    return { ok: false, message: read.problem.message };
  }
  const before = JSON.stringify(read.raw);
  let scripts: string[];
  try {
    scripts = apply(read.raw, operation);
  } catch (error) {
    if (error instanceof Refused) {
      return { ok: false, message: error.message };
    }
    throw error;
  }
  // No change keeps the text as it is, also its layout.
  const after = JSON.stringify(read.raw) === before ? text : jsonLike(read.raw, text);
  const checked = readWorkflows(after);
  if (!checked.ok) {
    const { path, message } = checked.problem;
    return { ok: false, message: path === undefined ? message : `${path}: ${message}` };
  }
  return { ok: true, text: after, ...(scripts.length > 0 ? { scripts } : {}) };
}
