// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The finished runs of all windows of this machine: one folder per workflow file, one JSON file per
 * run and one file per body. It knows nothing about secrets: the runner hides them before.
 */

import type * as vscode from 'vscode';

import { exactText } from '../api/responseView';
import { ENTRY_ID, JSON_TYPE } from '../api/types';
import { lossProblem } from '../boards/jsonLoss';
import {
  BODY,
  EntryFolders,
  idsOf,
  isObject,
  isStoredResponse,
  isText,
  namesIn,
  readBody,
  readJson,
  type StoredResponse,
  toStoredResponse,
} from '../utils/storedEntries';
import type { RunLine, StepRun, WorkflowRun } from './runData';

export type { RunLine } from './runData';

/** Per workflow file. */
const LIMITS = { entries: 50, bytes: 100 * 1024 * 1024 };
/** A bigger JSON body stays text: with one line per value, it would be much longer. */
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const LEFT_OUT = 'The response body is not stored: all bodies of a run can have at most 100 MB.';

type StoredStep = Omit<StepRun, 'response'> & { response?: StoredResponse };
type StoredRun = Omit<WorkflowRun, 'steps'> & { steps: StoredStep[] };

export class RunStore {
  private readonly folders: EntryFolders;

  /** "folder" is a folder in globalStorage, for example "workflow-runs". */
  constructor(folder: vscode.Uri) {
    this.folders = new EntryFolders(folder, LIMITS);
  }

  /** The newest run first. Broken files are left out. */
  async list(fileKey: string): Promise<RunLine[]> {
    const folder = this.folders.of(fileKey);
    const names = new Set(await namesIn(folder));
    const runs = await Promise.all(idsOf(names).map((id) => readRun(folder, id)));
    return runs.flatMap((run) => {
      const isComplete = run?.steps.every(
        ({ response }, index) => !response?.size || names.has(bodyName(run.id, index)),
      );
      return run && isComplete ? [lineOf(run)] : [];
    });
  }

  /** undefined: the run is not there, or it is broken. */
  async read(fileKey: string, id: string): Promise<WorkflowRun | undefined> {
    if (!ENTRY_ID.test(id)) {
      return undefined;
    }
    const folder = this.folders.of(fileKey);
    const run = await readRun(folder, id);
    if (!run) {
      return undefined;
    }
    const steps: StepRun[] = [];
    // One body after the other: together they can be big.
    for (const [index, { response, ...step }] of run.steps.entries()) {
      if (!response) {
        steps.push(step);
        continue;
      }
      const { size, ...head } = response;
      const body = await readBody(folder, bodyName(id, index), size);
      if (!body) {
        return undefined;
      }
      steps.push({ ...step, response: { ...head, body } });
    }
    return { ...run, steps };
  }

  /** Returns the id. After it, the oldest runs over the limits are deleted. */
  async add(fileKey: string, run: Omit<WorkflowRun, 'id'>): Promise<string> {
    const steps = withinLimit(run.steps);
    const bodies = steps.flatMap(({ response }, index) =>
      response?.body.length
        ? [{ name: (id: string) => bodyName(id, index), bytes: response.body }]
        : [],
    );
    return this.folders.add(fileKey, run.at, bodies, (id, at) =>
      toStored(id, { ...run, at, steps }),
    );
  }

  /** The id of the masked copy that belongs to a run of an agent. */
  async agentRunOf(fileKey: string, id: string): Promise<string | undefined> {
    return ENTRY_ID.test(id)
      ? (await readRun(this.folders.of(fileKey), id))?.agentRunId
      : undefined;
  }

  /** Without an id: all runs of this file. */
  async delete(fileKey: string, id?: string): Promise<void> {
    await this.folders.delete(fileKey, id);
  }
}

/**
 * The run as a file of the user. "bodyType" says what "body" is: the JSON value, the text, or the
 * bytes as Base64. Base64 is also for a text that would lose bytes, for example its byte order mark.
 */
export function runAsJson(run: WorkflowRun): string {
  const steps = run.steps.map(({ response, ...step }) =>
    response ? { ...step, response: { ...response, ...bodyAsJson(response) } } : step,
  );
  return JSON.stringify({ ...run, steps }, null, 2) + '\n';
}

function bodyAsJson({ headers, body }: NonNullable<StepRun['response']>): {
  bodyType: 'json' | 'text' | 'base64';
  body: unknown;
} {
  const text = exactText(headers, body);
  if (text === undefined) {
    return { bodyType: 'base64', body: Buffer.from(body).toString('base64') };
  }
  const type = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  if (JSON_TYPE.test(type) && body.length <= MAX_JSON_BYTES) {
    try {
      const value = JSON.parse(text) as unknown;
      // A JSON value must not change the data, for example a long number.
      if (lossProblem(text) === undefined) {
        return { bodyType: 'json', body: value };
      }
    } catch {
      // No JSON, although the server says so.
    }
  }
  return { bodyType: 'text', body: text };
}

function bodyName(id: string, step: number): string {
  // Never the id of a step: it could be a path.
  return `${id}.${String(step)}${BODY}`;
}

/** Bodies that do not fit into the limit of a run are left out. The log of their step says it. */
function withinLimit(steps: readonly StepRun[]): StepRun[] {
  let total = 0;
  return steps.map((step) => {
    const { response } = step;
    if (!response || total + response.body.length <= LIMITS.bytes) {
      total += response?.body.length ?? 0;
      return step;
    }
    return {
      ...step,
      response: { ...response, body: new Uint8Array() },
      log: [...step.log, LEFT_OUT],
    };
  });
}

/** Only the known parts: the object of the caller can have more. */
function toStored(id: string, run: Omit<WorkflowRun, 'id'>): StoredRun {
  const { at, durationMs, workflow, server, state, upTo, agent, agentRunId, steps } = run;
  return {
    id,
    at,
    durationMs,
    workflow,
    ...(server === undefined ? {} : { server }),
    state,
    ...(upTo === undefined ? {} : { upTo }),
    ...(agent === undefined ? {} : { agent }),
    ...(agentRunId === undefined ? {} : { agentRunId }),
    steps: steps.map(toStoredStep),
  };
}

function toStoredStep(step: StepRun): StoredStep {
  const {
    id,
    state,
    at,
    durationMs,
    request,
    form,
    response,
    result,
    requests,
    debug,
    log,
    error,
  } = step;
  return {
    id,
    state,
    at,
    durationMs,
    ...(request === undefined ? {} : { request }),
    ...(form === undefined ? {} : { form }),
    ...(response === undefined ? {} : { response: toStoredResponse(response) }),
    ...(result === undefined ? {} : { result }),
    ...(requests === undefined ? {} : { requests }),
    debug,
    log,
    ...(error === undefined ? {} : { error }),
  };
}

export function lineOf({
  id,
  workflow,
  at,
  durationMs,
  state,
  agent,
  steps,
}: Omit<WorkflowRun, 'steps'> & { steps: readonly Pick<StepRun, 'state'>[] }): RunLine {
  const failedStep = steps.findIndex((step) => step.state === 'failed');
  return {
    id,
    workflow: workflow.id,
    at,
    durationMs,
    state,
    ...(failedStep < 0 ? {} : { failedStep }),
    ...(agent === undefined ? {} : { agent }),
  };
}

async function readRun(folder: vscode.Uri, id: string): Promise<StoredRun | undefined> {
  const run = await readJson(folder, id);
  return isRun(run) && run.id === id ? run : undefined;
}

// The checks find files that are broken or not from this version. The data is from the extension.
function isRun(value: unknown): value is StoredRun {
  if (!isObject(value)) {
    return false;
  }
  const { id, at, durationMs, workflow, server, state, upTo, agent, agentRunId, steps } = value;
  return (
    isText(id) &&
    typeof at === 'number' &&
    typeof durationMs === 'number' &&
    isObject(workflow) &&
    isText(workflow['id']) &&
    isText(workflow['title']) &&
    isListOf(workflow['steps'], (step) => isText(step['id'])) &&
    (server === undefined || isText(server)) &&
    ['passed', 'failed', 'cancelled'].includes(state as string) &&
    [upTo, agent, agentRunId].every((item) => item === undefined || isText(item)) &&
    isListOf(steps, isStep)
  );
}

function isStep(step: Record<string, unknown>): boolean {
  const { id, state, at, durationMs, request, form, response, requests, debug, log, error } = step;
  return (
    isText(id) &&
    ['passed', 'failed', 'cancelled', 'skipped'].includes(state as string) &&
    typeof at === 'number' &&
    typeof durationMs === 'number' &&
    (request === undefined || isText(request)) &&
    (form === undefined || isForm(form)) &&
    (response === undefined || isStoredResponse(response)) &&
    (requests === undefined || isListOf(requests, isScriptRequest)) &&
    isListOf(debug, (entry) => isText(entry['name']) && Object.hasOwn(entry, 'value')) &&
    Array.isArray(log) &&
    log.every(isText) &&
    (error === undefined || (isObject(error) && isText(error['message'])))
  );
}

function isForm(value: unknown): boolean {
  return (
    isObject(value) &&
    isText(value['head']) &&
    isListOf(
      value['parts'],
      ({ name, type, value: text }) =>
        isText(name) && (type === undefined || isText(type)) && isText(text),
    )
  );
}

function isScriptRequest({ method, url, durationMs }: Record<string, unknown>): boolean {
  return isText(method) && isText(url) && typeof durationMs === 'number';
}

function isListOf(value: unknown, isItem: (item: Record<string, unknown>) => boolean): boolean {
  return Array.isArray(value) && value.every((item) => isObject(item) && isItem(item));
}
