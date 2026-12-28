// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Argument checks of the API and workflow tools. Pure. Errors name the field, so the agent can correct it. */

import { type Data, isData } from '../../api/data';
import { cut, oneLine } from '../../api/schemaText';
import {
  ArgumentError,
  line,
  list,
  longText,
  parsed,
  readObject,
  wholeNumber,
} from '../../boards/operationArgs';
import { optional } from '../../boards/toolArgs';
import type { Parsed } from '../../bridge/checks';
import { CONTAINER_WORKSPACE, toWorkspaceParts } from '../../bridge/tools';
import { MAX_PATH_LENGTH } from '../../environment/agentPaths';
import { parseTabAddress, toTabAddress } from '../../openTabs/address';

const MAX_ENDPOINT_IDS = 5;
const MAX_FILTER_LENGTH = 200;
const MAX_ENDPOINT_ID_LENGTH = 1000;
const MAX_WORKFLOW_ID_LENGTH = 200;
/** A revision has 16 characters. A wrong one is old. */
const MAX_REVISION_LENGTH = 100;
/** Of a run request. The real ones have 36 characters. */
const MAX_REQUEST_ID_LENGTH = 100;
export const MAX_SUGGESTION_MESSAGE_LENGTH = 2000;
export const MAX_RUN_REASON_LENGTH = 1000;
/** Of one field. The user must be able to read it. */
export const MAX_RUN_VALUE_LENGTH = 10_000;

export interface WorkflowsArgs {
  /** Container path or tab address as the agent wrote it. "resolveWorkflowFile" checks it. */
  path?: string;
  id?: string;
}

export interface SubmitWorkflowArgs {
  /** Normalized container path, or a tab address. "resolveWorkflowFile" checks it. */
  path: string;
  /** Not checked yet: "applySuggestion" does it. */
  workflow: Data;
  /** Of the workflow that the agent wants to change. undefined: a new workflow. */
  revision?: string;
  /** Normalized container path, or a tab address. */
  openapi?: string;
  message?: string;
}

export interface RunWorkflowArgs {
  /** Normalized container path, or a tab address. "resolveWorkflowFile" checks it. */
  path: string;
  id: string;
  reason: string;
  /** By the name of the field. The names are not checked yet: "wrongValueText" does it. */
  values?: Record<string, string>;
}

export interface GetRunArgs {
  /** From vscode_run_workflow. */
  requestId: string;
  /** Id of one step. undefined: the list of the steps. */
  step?: string;
  part: number;
}

export interface EndpointsArgs {
  /** Normalized container path, or a tab address. */
  path?: string;
  tag?: string;
  /** In capital letters. */
  method?: string;
  text?: string;
  page: number;
  /** For example "GET /carts". */
  endpoints?: string[];
}

/** A name that an agent wrote, in one line. */
const shownName = (name: string): string => JSON.stringify(cut(oneLine(name), MAX_FILTER_LENGTH));

/** undefined: it is not below /workspace, and no tab address. A tab address stays as it is. */
function normalizedPath(path: string): string | undefined {
  if (parseTabAddress(path)) {
    return path;
  }
  const mapped = toWorkspaceParts(path);
  return mapped.ok ? [CONTAINER_WORKSPACE, ...mapped.parts].join('/') : undefined;
}

function openApiPath(value: unknown, where: string): string {
  const path = normalizedPath(line(1, MAX_PATH_LENGTH)(value, where)) ?? '';
  if (!/\.(?:json|ya?ml)$/i.test(path)) {
    throw new ArgumentError(
      where +
        ` must be the absolute path of a .yaml, .yml or .json file below /workspace, for example "/workspace/docs/shop.yaml", or a path like "${toTabAddress('a1b2c3d4', 'shop.yaml')}" as vscode_get_api_endpoints shows it.`,
    );
  }
  return path;
}

function httpMethod(value: unknown, where: string): string {
  const method = line(1, MAX_FILTER_LENGTH)(value, where);
  if (!/^[\w-]+$/.test(method)) {
    throw new ArgumentError(where + ' must be one HTTP method, for example "POST".');
  }
  return method.toUpperCase();
}

export function parseEndpointsArgs(args: unknown): Parsed<EndpointsArgs> {
  return parsed(() => {
    const filters = ['tag', 'method', 'text', 'page'];
    const a = readObject(args, 'The arguments', ['path', ...filters, 'endpoints']);
    const isGiven = (key: string): boolean => a[key] !== undefined;
    if (!isGiven('path') && [...filters, 'endpoints'].some(isGiven)) {
      throw new ArgumentError(
        'path is missing. Without arguments, this tool lists the known OpenAPI files.',
      );
    }
    if (isGiven('endpoints') && filters.some(isGiven)) {
      throw new ArgumentError('Use endpoints without tag, method, text and page.');
    }
    const { endpoints } = optional(
      a,
      'endpoints',
      list(1, MAX_ENDPOINT_IDS, line(1, MAX_ENDPOINT_ID_LENGTH)),
    );
    return {
      ...optional(a, 'path', openApiPath),
      ...optional(a, 'tag', line(1, MAX_FILTER_LENGTH)),
      ...optional(a, 'method', httpMethod),
      ...optional(a, 'text', line(1, MAX_FILTER_LENGTH)),
      page: isGiven('page') ? wholeNumber(1)(a['page'], 'page') : 1,
      ...(endpoints ? { endpoints: [...new Set(endpoints)] } : {}),
    };
  });
}

export function parseWorkflowsArgs(args: unknown): Parsed<WorkflowsArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', ['path', 'id']);
    if (a['id'] !== undefined && a['path'] === undefined) {
      throw new ArgumentError('id needs path: two files can have a workflow with the same id.');
    }
    return {
      ...optional(a, 'path', line(1, MAX_PATH_LENGTH)),
      ...optional(a, 'id', line(1, MAX_WORKFLOW_ID_LENGTH)),
    };
  });
}

export function parseSubmitWorkflowArgs(args: unknown): Parsed<SubmitWorkflowArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', [
      ...['path', 'workflow', 'revision', 'openapi', 'message'],
    ]);
    const path = line(1, MAX_PATH_LENGTH)(a['path'], 'path');
    const workflow = a['workflow'];
    if (!isData(workflow)) {
      throw new ArgumentError(
        'workflow must be an object, not a text: one entry of "workflows" with id, title and steps.',
      );
    }
    return {
      // One spelling, so that each workflow has only one suggestion.
      path: normalizedPath(path) ?? path,
      workflow,
      ...optional(a, 'revision', line(1, MAX_REVISION_LENGTH)),
      ...optional(a, 'openapi', openApiPath),
      ...optional(a, 'message', longText(1, MAX_SUGGESTION_MESSAGE_LENGTH)),
    };
  });
}

function runValues(value: unknown, where: string): Record<string, string> {
  if (!isData(value)) {
    throw new ArgumentError(
      where + ' must be an object with names of fields and texts, for example {"user": "tester"}.',
    );
  }
  const text = longText(0, MAX_RUN_VALUE_LENGTH);
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      // An input of the page has only this kind of line break.
      text(item, `${where}: ${shownName(name)}`).replace(/\r\n?/g, '\n'),
    ]),
  );
}

export function parseRunWorkflowArgs(args: unknown): Parsed<RunWorkflowArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', ['path', 'id', 'reason', 'values']);
    const path = line(1, MAX_PATH_LENGTH)(a['path'], 'path');
    return {
      path: normalizedPath(path) ?? path,
      id: line(1, MAX_WORKFLOW_ID_LENGTH)(a['id'], 'id'),
      reason: longText(1, MAX_RUN_REASON_LENGTH)(a['reason'], 'reason'),
      ...optional(a, 'values', runValues),
    };
  });
}

export function parseGetRunArgs(args: unknown): Parsed<GetRunArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', ['requestId', 'step', 'part']);
    if (a['part'] !== undefined && a['step'] === undefined) {
      throw new ArgumentError('part needs step: only the details of one step have parts.');
    }
    return {
      requestId: line(1, MAX_REQUEST_ID_LENGTH)(a['requestId'], 'requestId'),
      ...optional(a, 'step', line(1, MAX_WORKFLOW_ID_LENGTH)),
      part: a['part'] === undefined ? 1 : wholeNumber(1)(a['part'], 'part'),
    };
  });
}

export function parseDocumentationArgs(args: unknown): Parsed<Record<string, never>> {
  return parsed(() => {
    readObject(args, 'The arguments', []);
    return {};
  });
}
