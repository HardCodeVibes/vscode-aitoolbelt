// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The answers of the workflow tools. Plain English for agents. Titles and names in a workflow file come
 * from somebody else: they are shown in one line, without invisible characters. Pure.
 */

import type { Data } from '../../api/data';
import { cut, oneLine } from '../../api/schemaText';
import type { Parsed } from '../../bridge/checks';
import { AITOOLS_CONTAINER_FOLDER } from '../../environment/agentPaths';
import { rawWorkflow, workflowRevision } from '../revision';
import { type FileProblem, type Workflow, WORKFLOW_LIMITS, type WorkflowFile } from '../types';
import { fieldsOfWorkflow } from '../workflowFields';
import { problemLine, type SuggestionResult } from '../operations';
import type { WorkflowRun } from '../runTypes';
import type { WorkflowState } from '../workflowService';
import {
  type AskRefusal,
  DENY_PAUSE_MS,
  MAX_RUN_REQUESTS_PER_HOUR,
  RUN_REQUEST_WAIT_MS,
  type RunRequest,
} from './runRequestStore';
import {
  type Decision,
  MAX_OPEN_SUGGESTIONS,
  MAX_SUGGESTION_ROUNDS,
  type SubmitRefusal,
  type Suggestion,
} from './suggestionStore';

const MAX_TITLE_LENGTH = 200;
const MAX_PROBLEM_LENGTH = 500;
const FILE_MB = WORKFLOW_LIMITS.fileBytes / (1024 * 1024);

/** "isSharing": agents can use the files of open tabs. */
export const noWorkflowsText = (isSharing: boolean): string =>
  `There are no workflows in ${AITOOLS_CONTAINER_FOLDER}${isSharing ? ' and in the open tabs of VS Code' : ''}. To suggest one, call vscode_get_workflow_documentation once. Else stop.`;
export const UNTRUSTED_TEXT =
  'The user did not trust this folder in VS Code. Do not call this tool again. Tell the user.';
export const FAILED_TEXT =
  'The workflows could not be read. Do not call this tool again. Tell the user.';

export const SUBMIT_FAILED_TEXT =
  'The workflow could not be suggested. Do not call this tool again. Tell the user.';
export const RUN_FAILED_TEXT =
  'The run could not be asked for. Do not call this tool again. Tell the user.';
export const GET_RUN_FAILED_TEXT =
  'The run could not be read. Do not call this tool again. Tell the user.';
/** After an error in a suggestion or a run request. There can be more than one: the answer names the first. */
export const CORRECT_AND_RETRY =
  ' Nothing was sent to the user. Correct it and call this tool again. After 3 errors, stop and tell the user.';
const WAIT_FOR_RESULT = 'Do not call any tool to wait. The result comes into your terminal.';

function brokenText({ message, path, line }: FileProblem): string {
  const place = path ?? (line === undefined ? '' : `line ${String(line)}`);
  return `cannot be read${place === '' ? '' : ` (${place})`}: ${oneLine(message)} Tell the user.`;
}

/** Why a file cannot be used, with its path. */
export function problemText(
  containerPath: string,
  { reason, problem }: Extract<WorkflowState, { ok: false }>,
): string {
  switch (reason) {
    case 'untrusted':
      return UNTRUSTED_TEXT;
    case 'missing':
      return `${containerPath} does not exist.`;
    case 'large':
      return `${containerPath} is larger than ${String(FILE_MB)} MB. Tell the user.`;
    case 'typing':
      return `${containerPath} has unsaved changes in VS Code. Ask the user to save or undo them.`;
    case 'broken':
      return `${containerPath} ${brokenText(problem ?? { message: 'Unknown problem.' })}`;
  }
}

/** For example: buy-product "Buy a product" steps:4 fields:user,password(secret) */
function workflowLine(workflow: Workflow, server: string | undefined): string {
  const { id, title, steps } = workflow;
  const fields = fieldsOfWorkflow(workflow, server).fields.map(
    ({ name, type }) => oneLine(name) + (type === 'text' ? '' : `(${type})`),
  );
  return [
    id,
    JSON.stringify(cut(oneLine(title), MAX_TITLE_LENGTH)),
    `steps:${String(steps.length)}`,
    ...(fields.length > 0 ? [`fields:${fields.join(',')}`] : []),
  ].join(' ');
}

/** The path of a file, and one line for each of its workflows. */
export function fileText(containerPath: string, { workflows, server }: WorkflowFile): string {
  const lines = workflows.map((workflow) => workflowLine(workflow, server));
  return [containerPath, ...(lines.length > 0 ? lines : ['no workflows'])].join('\n');
}

/** One workflow as it is in the file. "raw" is the data of the whole file. */
export function workflowText(containerPath: string, raw: Data, id: string): Parsed<string> {
  const workflow = rawWorkflow(raw, id);
  const revision = workflowRevision(raw, id);
  if (workflow === undefined || revision === undefined) {
    return {
      ok: false,
      error: `${containerPath} has no workflow "${id}". Call this tool once with only "path" to see its workflows, then stop.`,
    };
  }
  const ofFile = ['openapi', 'server'].flatMap((key) =>
    raw[key] === undefined ? [] : [`${key}: ${JSON.stringify(raw[key])}`],
  );
  return {
    ok: true,
    value: [
      containerPath,
      ...ofFile,
      `Revision: ${revision}`,
      JSON.stringify(workflow, null, 1),
    ].join('\n'),
  };
}

/** An id of a workflow that is not checked yet. */
const shownId = (id: unknown): string =>
  JSON.stringify(cut(oneLine(typeof id === 'string' ? id : ''), MAX_TITLE_LENGTH));

/** Why the suggested workflow does not fit into its file. */
export function wrongSuggestionText(
  containerPath: string,
  id: unknown,
  result: Extract<SuggestionResult, { ok: false }>,
): string {
  switch (result.reason) {
    case 'known':
      return `${containerPath} already has a workflow ${shownId(id)}. To change it, send its "revision" from vscode_get_workflows. For a new workflow, use another id.`;
    case 'gone':
      return `${containerPath} has no workflow ${shownId(id)}. Send "revision" only to change a workflow that is there.`;
    case 'stale':
      return `The workflow ${shownId(id)} has changed since you read it. Read it again with vscode_get_workflows, and send your change with the new revision.`;
    case 'broken':
      return `The workflow has an error: ${cut(oneLine(problemLine(result.problem)), MAX_PROBLEM_LENGTH)}`;
  }
}

export function submittedText({ id, workflowId, round }: Suggestion): string {
  return `The workflow ${shownId(workflowId)} was sent to the user. Suggestion id: ${id}. Round: ${String(round)} of at most ${String(MAX_SUGGESTION_ROUNDS)}. It is not saved yet. ${WAIT_FOR_RESULT}`;
}

/** What the user wrote, with the ids of the steps. */
const commentLines = ({ comment, stepComments = [] }: Suggestion): string[] => [
  ...(comment ? [comment] : []),
  ...stepComments.map(({ step, text }) => `Step "${step}": ${text}`),
];

/** The text for the terminal of the agent after the decision of the user. */
export function decidedText(suggestion: Suggestion & Pick<Decision, 'state'>): string {
  const { id, workflowId, path, round, state, revision } = suggestion;
  const start = `AI ToolBelt: the user reviewed your workflow ${shownId(workflowId)} (suggestion ${id}, round ${String(round)})`;
  const comments = commentLines(suggestion);
  const comment = comments.length > 0 ? ['Comment of the user:', ...comments] : [];
  const isLastRound = round >= MAX_SUGGESTION_ROUNDS;
  switch (state) {
    case 'saved':
      return [
        `${start} and saved it in ${path}. It did not run.`,
        ...comment,
        'Do not suggest it again.',
      ].join('\n');
    case 'changesRequested':
      return [
        `${start} and asks for changes in ${path}:`,
        ...comments,
        isLastRound
          ? `This was the last round (${String(MAX_SUGGESTION_ROUNDS)} at most), so a new suggestion is refused. Stop, and tell the user what you would change.`
          : `Make these changes, then call vscode_submit_workflow again with the same path${revision === undefined ? '' : `, the same revision "${revision}"`} and the whole workflow. This starts round ${String(round + 1)} of at most ${String(MAX_SUGGESTION_ROUNDS)}.`,
      ].join('\n');
    case 'rejected':
      return [
        `${start} and rejected it. Nothing was saved.`,
        ...comment,
        'Stop. Do not suggest it again, unless the user tells you to.',
      ].join('\n');
  }
}

/** "round" is the last one of this workflow. */
export function refusedSuggestionText(
  reason: SubmitRefusal,
  workflowId: string,
  round: number | undefined,
): string {
  const id = shownId(workflowId);
  const askUser = 'Ask the user to allow new suggestions in VS Code. Do not suggest it again.';
  switch (reason) {
    case 'open':
      return `The suggestion for ${id} in round ${String(round)} is still open. Do not suggest it again. ${WAIT_FOR_RESULT}`;
    case 'tooMany':
      return `${String(MAX_OPEN_SUGGESTIONS)} suggestions wait for the user. Do not suggest another one now, and do not call any tool to wait. The results come into your terminal.`;
    case 'lastRound':
      return `The suggestion for ${id} already had ${String(MAX_SUGGESTION_ROUNDS)} rounds. It is closed now, and nothing was sent to the user. Stop working on it. ${askUser}`;
    case 'blocked':
      return `The suggestion for ${id} had too many rounds. ${askUser}`;
  }
}

// ----- runs -----

const minutes = (ms: number): string => String(ms / 60_000);

export const unknownWorkflowText = (containerPath: string, id: string): string =>
  `${containerPath} has no workflow ${shownId(id)}. vscode_get_workflows shows the workflows of the file.`;

/** Why the values of an agent cannot be used. undefined: they are fine. "server" is the one of the file. */
export function wrongValueText(
  workflow: Workflow,
  server: string | undefined,
  values: Readonly<Record<string, string>>,
): string | undefined {
  const types = new Map(
    fieldsOfWorkflow(workflow, server).fields.map(({ name, type }) => [name, type]),
  );
  for (const [name, value] of Object.entries(values)) {
    const type = types.get(name);
    if (type === undefined) {
      return `The workflow has no field ${shownId(name)}.`;
    }
    if (type !== 'text' && type !== 'multiline') {
      return `The field ${shownId(name)} has the type ${type}. Only the user can fill it in.`;
    }
    if (type === 'text' && value.includes('\n')) {
      return `The field ${shownId(name)} can have only one line.`;
    }
  }
  return undefined;
}

export function runRequestedText({ id, workflowId }: RunRequest): string {
  return `The request to run the workflow ${shownId(workflowId)} was sent to the user. Request id: ${id}. It did not run yet. ${WAIT_FOR_RESULT} If the user does not answer in ${minutes(RUN_REQUEST_WAIT_MS)} minutes, the request ends without a message.`;
}

/** "request" is the one that is the reason. */
export function refusedRunText(reason: AskRefusal, request: RunRequest | undefined): string {
  const id = shownId(request?.workflowId);
  switch (reason) {
    case 'open':
      return `The request to run the workflow ${id} is still open, and only 1 can be open at a time. Do not ask for another run now. ${WAIT_FOR_RESULT}`;
    case 'denied':
      return `The user denied a run of the workflow ${id}. It is refused for ${minutes(DENY_PAUSE_MS)} minutes after that. Do not ask again, unless the user tells you to.`;
    case 'tooMany':
      return `There were ${String(MAX_RUN_REQUESTS_PER_HOUR)} run requests in one hour. Stop asking for runs, and tell the user.`;
  }
}

const DO_NOT_REPEAT = 'Do not repeat the run to see if it works now.';

/** The user picked "Only passed or failed". */
const onlyResultText = (result: string): string =>
  `Run finished: ${result}.\nThe user shares only this result. Do not repeat the run to see more.`;

const aboutRequest = ({ id, workflowId }: RunRequest): string =>
  `your request to run the workflow ${shownId(workflowId)} (request ${id})`;

/** The text for the terminal of the agent after Deny. */
export function deniedRunText(request: RunRequest): string {
  return `AI ToolBelt: the user denied ${aboutRequest(request)}. It did not run. Stop. Do not ask again, unless the user tells you to.`;
}

/**
 * The text for the terminal of the agent after the run. "run" is the one of the user: only its states and the
 * ids of its steps are used. undefined: it stopped with an error of AI ToolBelt.
 */
export function finishedRunText(
  request: RunRequest,
  run: Pick<WorkflowRun, 'workflow' | 'steps'> | undefined,
): string {
  const { id, detail, result = 'failed', runId } = request;
  const start = `AI ToolBelt: the user accepted ${aboutRequest(request)}.`;
  if (!run) {
    return `${start}\nRun finished: failed. AI ToolBelt had an error, so there are no details. Do not ask again. Tell the user.`;
  }
  if (detail !== 'steps') {
    return `${start}\n${onlyResultText(result)}`;
  }
  const { steps } = run.workflow;
  const failed = run.steps.find(({ state }) => state === 'failed');
  const place = failed ? steps.findIndex((step) => step.id === failed.id) + 1 : 0;
  const passed = run.steps.filter(({ state }) => state === 'passed').length;
  const details =
    runId === undefined
      ? 'The details could not be stored, so there is no more to read.'
      : failed
        ? `To read why it failed, call vscode_get_workflow_run once with the requestId "${id}" and the step ${shownId(failed.id)}.`
        : `To read the details, call vscode_get_workflow_run once with the requestId "${id}".`;
  return [
    start,
    `Run finished: ${result}${result === 'failed' && failed ? ` at step ${String(place)} ${shownId(failed.id)}` : ''}. ${String(passed)} of ${String(steps.length)} steps passed.`,
    details,
    DO_NOT_REPEAT,
  ].join('\n');
}

/** The same text for a request of another environment: the answer must not tell that it is there. */
export const unknownRequestText = (id: string): string =>
  `There is no run request ${shownId(id)}. Use the request id from the answer of vscode_run_workflow. Correct it once, then stop and tell the user.`;

/** What the agent gets in place of the steps of a run. undefined: the user shares them, and they are stored. */
export function requestStateText(request: RunRequest): string | undefined {
  const { workflowId, state, detail, result = 'failed', runId } = request;
  const about = `run of the workflow ${shownId(workflowId)}`;
  switch (state) {
    case 'waiting':
      return `The user did not decide about the ${about} yet. Do not call this tool again. The result comes into your terminal.`;
    case 'running':
      return `The ${about} is not finished yet. Do not call this tool again. The result comes into your terminal.`;
    case 'denied':
      return `The user denied the ${about}. It did not run. Stop. Do not ask again, unless the user tells you to.`;
    case 'expired':
      return `The user did not answer in ${minutes(RUN_REQUEST_WAIT_MS)} minutes, so the request for the ${about} ended. It did not run. Do not ask again, unless the user tells you to.`;
    case 'interrupted':
      return `The ${about} has no result: the VS Code window was closed during the run. Some of its requests may have been sent. Do not ask again. Tell the user.`;
    case 'finished':
      if (detail !== 'steps') {
        return `${onlyResultText(result)} Do not call this tool again.`;
      }
      return runId === undefined
        ? `Run finished: ${result}. The details could not be stored, so there is no more to read. Do not call this tool again.`
        : undefined;
  }
}

export const deletedRunText = ({ result = 'failed' }: RunRequest): string =>
  `Run finished: ${result}. The run was deleted, so there are no details. Do not call this tool again.`;

/** "lines" is the result of runLines. */
export function stepListText(
  { result = 'failed' }: RunRequest,
  { steps }: Pick<WorkflowRun, 'steps'>,
  lines: string,
): string {
  const failed = steps.find(({ state }) => state === 'failed');
  const next = failed
    ? `To read why it failed, call this tool once with step ${shownId(failed.id)}. ${DO_NOT_REPEAT}`
    : 'Call this tool with "step" only when you need the details of a step. Else stop.';
  return [`Run finished: ${result}.`, lines, next].join('\n');
}
