// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Runs the workflow tools for the bridge. The caller counts the calls of the read tools (limitedRead.ts).
 * The answers never have a path of the host, a value that the user typed, or the state of an approval.
 */

import { randomUUID } from 'node:crypto';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { uriOfContainerPath, workspaceOf } from '../../api/agentApiFiles';
import { placeOf } from '../../api/realFiles';
import type { ToolCallLimits } from '../../bridge/callLimits';
import type { Parsed } from '../../bridge/checks';
import type { CallResponse } from '../../bridge/protocol';
import { findAgentFiles, resolveAgentFile } from '../../environment/agentFiles';
import { agentNameOfClient } from '../../environment/agents';
import { fileKey } from '../../utils/folders';
import { applySuggestion } from '../operations';
import type { WorkflowParts } from '../workflowParts';
import { READ_LIMIT_TEXT, UNTIL_CHANGED } from './limitedRead';
import { runLines, stepPart } from './runText';
import {
  readSuggestions,
  submitSuggestion,
  type Suggestion,
  SUGGESTIONS_KEY,
} from './suggestionStore';
import {
  askRun,
  readRunRequests,
  RUN_REQUESTS_KEY,
  type RunRequest,
  type RunRequestState,
} from './runRequestStore';
import {
  type GetRunArgs,
  parseRunWorkflowArgs,
  parseSubmitWorkflowArgs,
  type RunWorkflowArgs,
  type SubmitWorkflowArgs,
  type WorkflowsArgs,
} from './toolArgs';
import {
  CORRECT_AND_RETRY,
  deletedRunText,
  FAILED_TEXT,
  fileText,
  GET_RUN_FAILED_TEXT,
  NO_WORKFLOWS_TEXT,
  problemText,
  refusedRunText,
  refusedSuggestionText,
  requestStateText,
  RUN_FAILED_TEXT,
  runRequestedText,
  stepListText,
  SUBMIT_FAILED_TEXT,
  submittedText,
  unknownRequestText,
  unknownWorkflowText,
  UNTRUSTED_TEXT,
  workflowText,
  wrongSuggestionText,
  wrongValueText,
} from './toolTexts';
import documentation from './workflowDocumentation.md';
import { WORKFLOW_FILES } from './workflowFiles';

const succeed = (text: string): CallResponse => ({ isError: false, text });
const fail = (text: string): CallResponse => ({ isError: true, text });

async function listAll({ service }: WorkflowParts, environment: vscode.Uri): Promise<CallResponse> {
  const files: string[] = [];
  // One after the other: 200 files of 5 MB must not be in memory at once.
  for (const { uri, containerPath } of await findAgentFiles(environment, WORKFLOW_FILES)) {
    const state = await service.read(uri);
    if (state.ok) {
      files.push(fileText(containerPath, state.file));
    } else if (state.reason !== 'missing') {
      files.push(problemText(containerPath, state));
    }
  }
  return succeed(files.length > 0 ? files.join('\n\n') : NO_WORKFLOWS_TEXT);
}

async function readFile(
  { service }: WorkflowParts,
  environment: vscode.Uri,
  containerPath: string,
  id: string | undefined,
): Promise<CallResponse> {
  const file = await resolveAgentFile(environment, containerPath, WORKFLOW_FILES, false);
  if (!file.ok) {
    return fail(file.error + UNTIL_CHANGED);
  }
  const state = await service.read(file.value);
  if (!state.ok) {
    return fail(problemText(containerPath, state) + UNTIL_CHANGED);
  }
  if (id === undefined) {
    return succeed(fileText(containerPath, state.file));
  }
  const text = workflowText(containerPath, state.raw, id);
  return text.ok ? succeed(text.value) : fail(text.error);
}

/** The tool vscode_get_workflows. */
export async function workflowsTool(
  parts: WorkflowParts,
  environment: vscode.Uri,
  { path, id }: WorkflowsArgs,
): Promise<CallResponse> {
  // Before the path: the answer must not tell if a file is there.
  if (!vscode.workspace.isTrusted) {
    return fail(UNTRUSTED_TEXT);
  }
  try {
    return path === undefined
      ? await listAll(parts, environment)
      : await readFile(parts, environment, path, id);
  } catch {
    // The text of an unknown error can have a path of the host.
    return fail(FAILED_TEXT);
  }
}

/** The tool vscode_get_workflow_documentation. */
export function documentationTool(): CallResponse {
  return succeed(documentation);
}

const needsUser = new vscode.EventEmitter<Suggestion>();

/**
 * The user must look at a suggestion: a new round ("pending"), or one that the round limit closed
 * ("blocked"). The notification listens here.
 */
export const onSuggestionNeedsUser = needsUser.event;

const runRequested = new vscode.EventEmitter<RunRequest>();

/** An agent asked for a run. The notification listens here. */
export const onRunRequested = runRequested.event;

/** One value in the state of the workspace. "read" checks it. */
function storedValue<T>(key: string, read: (value: unknown, now: number) => T) {
  let lastUpdate: Promise<unknown> = Promise.resolve();
  const get = ({ workspaceState }: vscode.ExtensionContext): T =>
    read(workspaceState.get<unknown>(key), Date.now());
  /** One change after the other, so two calls never lose an update. */
  const update = (context: vscode.ExtensionContext, change: (value: T) => T): Promise<T> => {
    const result = lastUpdate.then(async () => {
      const next = change(get(context));
      await context.workspaceState.update(key, next);
      return next;
    });
    lastUpdate = result.catch(() => undefined);
    return result;
  };
  return { get, update };
}

const suggestions = storedValue(SUGGESTIONS_KEY, readSuggestions);
/** The stored suggestions of this workspace. */
export const getSuggestions = suggestions.get;
export const updateSuggestions = suggestions.update;

const runRequests = storedValue(RUN_REQUESTS_KEY, readRunRequests);
/** The stored run requests of this workspace. */
export const getRunRequests = runRequests.get;
export const updateRunRequests = runRequests.update;

/**
 * Changes a request only when it is in the state "from", so each click counts once. undefined: it is not, and
 * nothing changed.
 */
export async function changeRunRequest(
  context: vscode.ExtensionContext,
  id: string,
  from: RunRequestState,
  change: Partial<RunRequest> & Pick<RunRequest, 'state'>,
): Promise<RunRequest | undefined> {
  let changed: RunRequest | undefined;
  await updateRunRequests(context, (all) => {
    const request = all[id];
    changed = request?.state === from ? { ...request, ...change } : undefined;
    return changed ? { ...all, [id]: changed } : all;
  });
  return changed;
}

/** The link from a new workflow file to its OpenAPI file. */
async function openApiLink(
  environment: vscode.Uri,
  file: string,
  openapi: string,
): Promise<Parsed<string>> {
  const { status } = await placeOf(
    workspaceOf(environment),
    uriOfContainerPath(environment, openapi),
  );
  return status === 'inside'
    ? { ok: true, value: path.posix.relative(path.posix.dirname(file), openapi) }
    : // The same text for both: the answer must not tell if a file outside is there.
      { ok: false, error: `${openapi} does not exist, or it is outside of /workspace.` };
}

async function submit(
  { context, service }: WorkflowParts,
  environment: vscode.Uri,
  { path: file, workflow, revision, openapi, message }: SubmitWorkflowArgs,
  agent: string,
): Promise<CallResponse> {
  const place = await resolveAgentFile(environment, file, WORKFLOW_FILES, true);
  if (!place.ok) {
    return fail(place.error + CORRECT_AND_RETRY);
  }
  const state = await service.read(place.value);
  if (!state.ok && state.reason !== 'missing') {
    return fail(problemText(file, state) + UNTIL_CHANGED);
  }
  if (state.ok && openapi !== undefined) {
    const text = `openapi is only for a new file, and ${file} is already there. Leave openapi out.`;
    return fail(text + CORRECT_AND_RETRY);
  }
  const link = openapi === undefined ? undefined : await openApiLink(environment, file, openapi);
  if (link?.ok === false) {
    return fail(link.error + CORRECT_AND_RETRY);
  }
  const text = state.ok ? state.text : '';
  const result = applySuggestion(text, workflow, revision ?? null, link?.value);
  if (!result.ok) {
    return fail(wrongSuggestionText(file, workflow['id'], result) + CORRECT_AND_RETRY);
  }
  // It is a text: the check above reads the file with this workflow.
  const workflowId = workflow['id'] as string;
  const next = {
    ...{ environment: environment.toString(), agent, path: file, workflowId, workflow },
    ...(revision === undefined ? {} : { revision }),
    ...(link === undefined ? {} : { openapi: link.value }),
    ...(message === undefined ? {} : { message }),
  };
  let answer = fail(SUBMIT_FAILED_TEXT);
  let forUser: Suggestion | undefined;
  await updateSuggestions(context, (suggestions) => {
    const submitted = submitSuggestion(suggestions, next, Date.now(), randomUUID);
    if (submitted.ok) {
      answer = succeed(submittedText(submitted.suggestion));
      forUser = submitted.suggestion;
    } else {
      const { reason, suggestion } = submitted;
      answer = fail(refusedSuggestionText(reason, workflowId, suggestion?.round));
      forUser = reason === 'lastRound' ? suggestion : undefined;
    }
    return submitted.suggestions;
  });
  if (forUser) {
    needsUser.fire(forUser);
  }
  return answer;
}

async function askForRun(
  { context, service }: WorkflowParts,
  environment: vscode.Uri,
  { path: file, id, reason, values = {} }: RunWorkflowArgs,
  agent: string,
): Promise<CallResponse> {
  const place = await resolveAgentFile(environment, file, WORKFLOW_FILES, false);
  if (!place.ok) {
    return fail(place.error + CORRECT_AND_RETRY);
  }
  const state = await service.read(place.value);
  if (!state.ok) {
    return fail(problemText(file, state) + UNTIL_CHANGED);
  }
  const { workflows, server } = state.file;
  const workflow = workflows.find((item) => item.id === id);
  const problem = workflow
    ? wrongValueText(workflow, server, values)
    : unknownWorkflowText(file, id);
  if (problem !== undefined) {
    return fail(problem + CORRECT_AND_RETRY);
  }
  const next = {
    ...{ environment: environment.toString(), agent, path: file },
    ...{ workflowId: id, reason, values },
  };
  let answer = fail(RUN_FAILED_TEXT);
  let forUser: RunRequest | undefined;
  await updateRunRequests(context, (all) => {
    const asked = askRun(all, next, Date.now(), randomUUID);
    if (!asked.ok) {
      answer = fail(refusedRunText(asked.reason, asked.request));
      return all;
    }
    answer = succeed(runRequestedText(asked.request));
    forUser = asked.request;
    return asked.requests;
  });
  if (forUser) {
    runRequested.fire(forUser);
  }
  return answer;
}

/** For the tools that ask the user for something. They store it, and never wait for the user. */
async function askUser<T>(
  limits: ToolCallLimits,
  environment: vscode.Uri,
  args: Parsed<T>,
  failedText: string,
  ask: (args: T) => Promise<CallResponse>,
): Promise<CallResponse> {
  // First, so that calls with errors count too.
  if (!limits.update(environment.toString(), Date.now())) {
    return fail(READ_LIMIT_TEXT);
  }
  if (!vscode.workspace.isTrusted) {
    return fail(UNTRUSTED_TEXT);
  }
  if (!args.ok) {
    return fail(args.error + CORRECT_AND_RETRY);
  }
  try {
    return await ask(args.value);
  } catch {
    // The text of an unknown error can have a path of the host.
    return fail(failedText);
  }
}

/** The tool vscode_submit_workflow. */
export function submitWorkflowTool(
  parts: WorkflowParts,
  limits: ToolCallLimits,
  environment: vscode.Uri,
  args: Record<string, unknown>,
  client: string | undefined,
): Promise<CallResponse> {
  const parsed = parseSubmitWorkflowArgs(args);
  return askUser(limits, environment, parsed, SUBMIT_FAILED_TEXT, (value) =>
    submit(parts, environment, value, agentNameOfClient(client)),
  );
}

/** The tool vscode_run_workflow. It runs nothing. */
export function runWorkflowTool(
  parts: WorkflowParts,
  limits: ToolCallLimits,
  environment: vscode.Uri,
  args: Record<string, unknown>,
  client: string | undefined,
): Promise<CallResponse> {
  const parsed = parseRunWorkflowArgs(args);
  return askUser(limits, environment, parsed, RUN_FAILED_TEXT, (value) =>
    askForRun(parts, environment, value, agentNameOfClient(client)),
  );
}

/** The tool vscode_get_workflow_run. It reads only the masked copy of a run, never the run of the user. */
export async function workflowRunTool(
  { context, agentRuns }: Pick<WorkflowParts, 'context' | 'agentRuns'>,
  environment: vscode.Uri,
  { requestId, step, part }: GetRunArgs,
): Promise<CallResponse> {
  if (!vscode.workspace.isTrusted) {
    return fail(UNTRUSTED_TEXT);
  }
  const request = getRunRequests(context)[requestId];
  if (request?.environment !== environment.toString()) {
    return fail(unknownRequestText(requestId));
  }
  const stateText = requestStateText(request);
  if (stateText !== undefined) {
    return succeed(stateText);
  }
  try {
    const key = await fileKey(uriOfContainerPath(environment, request.path));
    const run = await agentRuns.read(key, request.runId ?? '');
    if (!run) {
      return succeed(deletedRunText(request));
    }
    if (step === undefined) {
      return succeed(stepListText(request, run, runLines(run)));
    }
    const text = stepPart(run, step, part);
    return text.ok ? succeed(text.value) : fail(text.error);
  } catch {
    // The text of an unknown error can have a path of the host.
    return fail(GET_RUN_FAILED_TEXT);
  }
}
