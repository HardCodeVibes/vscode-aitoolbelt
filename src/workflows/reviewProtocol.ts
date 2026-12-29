// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the review page of workflows, and its texts. Pure module. */

import { isName, isText, MAX_TEXT_LENGTH } from '../api/messageChecks';
import type { RunDetail } from './agent/runRequestStore';
import type { StepComment } from './agent/suggestionStore';
import type { WorkflowApproval, WorkflowsToWebview } from './protocol';
import type { StepRun, WorkflowRun } from './runData';
import { type ScriptLanguage, WORKFLOW_LIMITS } from './types';

/** Where the server comes from: "server" of the file, the OpenAPI file, or the text of the user. */
export type ServerSource = 'file' | 'openapi' | 'client';

/** "text" is as it is written. See "ShownAddress" in reviewAddress.ts. */
export interface ReviewServer {
  text: string;
  ascii?: string;
  source: ServerSource;
}

/** The numbers of steps start with 1. */
export interface ReviewHost {
  /** As it is written, with its placeholders. Never the real host of a placeholder. */
  text: string;
  ascii?: string;
  /** The user did not approve it yet. */
  isNew: boolean;
  /** It comes from a placeholder of the server: "showHost" shows the real one in a message of VS Code. */
  isOpen: boolean;
  /** The request steps that call it. */
  steps: number[];
}

export interface ReviewValue {
  name: string;
  type: 'secret' | 'env' | 'dotenv' | 'file' | 'upload';
  /** Of a file: written in the workflow. Without it, the user chooses the file. */
  path?: string;
  /** The request steps that send it. */
  steps: number[];
  /** The scripts that have the name as a text. */
  namedIn: number[];
  /** The scripts that sign with it. Each host that they can call can get the signature. */
  signedIn: number[];
  /** Every script can send it, also when it does not name it. */
  isForScripts: boolean;
}

/** A text field of the workflow. Its default is content of the file, and never a secret. */
export interface ReviewField {
  name: string;
  default?: string;
  /** Its value can change the host of a request. */
  isInHost: boolean;
  /** The request steps that use it. */
  steps: number[];
}

export interface ReviewStep {
  id: string;
  title?: string;
  description?: string;
  type: 'request' | 'script';
  language?: ScriptLanguage;
  /** Of a request: the method and the full address, with the server. */
  line?: string;
  text: string;
  expectStatus?: number[];
  timeoutMs?: number;
  continueOnError?: boolean;
  /** Only when there is a comparison: how it is different there. */
  change?: 'new' | 'changed';
}

/** All texts already have marks for invisible characters, see hiddenMarks.ts. No value of a field. */
export interface WorkflowReviewContent {
  /** The path in the workspace. */
  file: string;
  id: string;
  title: string;
  description?: string;
  state: WorkflowApproval;
  /** Why it is "changed": the user made it use a server of the file that they did not review. */
  isServerNew?: true;
  /** Only when the workflow can use it. */
  server?: ReviewServer;
  /** The new ones first. */
  hosts: ReviewHost[];
  /** Request steps whose own address has a placeholder in the host. */
  open: { step: number; text: string; ascii?: string }[];
  /** The ones with a default, and all that are a part of a host. */
  fields: ReviewField[];
  values: ReviewValue[];
  changing: { method: string; count: number }[];
  scripts: { language: ScriptLanguage; count: number }[];
  steps: ReviewStep[];
  /** Places of fields that the format does not know. */
  unknown: string[];
  /** The number of invisible characters. */
  hidden: number;
  /** The whole workflow, like in its file, with the server that the approval covers. */
  json: string;
  /**
   * For a changed workflow: the last approved version. For a suggestion: the one in the file, or the last
   * approved version when the user never approved the one in the file.
   */
  saved?: string;
}

/** An agent suggests the workflow of the content: nothing is in the file yet. */
export interface ReviewSuggestion {
  /** For example "Claude Code". */
  agent: string;
  /** Plain text of the agent, with marks for invisible characters. */
  message?: string;
  round: number;
  maxRounds: number;
  /** "file" of the content does not exist yet. */
  isNewFile: boolean;
  /** The file has a workflow with this id. A save replaces it. */
  isInFile: boolean;
  /**
   * The user did not approve the version in the file, so the page does not compare with it. "host": they
   * approved its content, but now it would call another host.
   */
  unapproved?: 'content' | 'host';
  /** Only for a new file: its link to the OpenAPI file. */
  openapi?: string;
}

/** A step without its data: the view of the workflow shows it after the run. */
export interface ReviewRunStep extends Pick<StepRun, 'id' | 'state' | 'durationMs'> {
  /** Of the answer. */
  status?: number;
}

/** An agent asks for one run of the workflow of the content. */
export interface ReviewRunRequest {
  /** For example "Claude Code". */
  agent: string;
  /** Plain text of the agent, with marks for invisible characters. */
  reason: string;
  /** As in the view of the workflows: the value of "secret", "dotenv" and "env" is always ''. */
  fields: Extract<WorkflowsToWebview, { type: 'fields' }>['fields'];
  /** The .env file that the values come from. */
  dotenvFile: string;
  /**
   * The fields that still have the value of the agent. "text" has marks for invisible characters: it is there
   * when the input cannot show all of the value.
   */
  agentValues: { name: string; text?: string }[];
  /** The fields that had no value at the last click on Run Once. */
  empty: string[];
  /** Why the workflow cannot run now. */
  problem?: string;
  /** After the click on Run Once. "steps" has the ones that started, "current" has no state yet. */
  run?: { steps: ReviewRunStep[]; current?: string; end?: WorkflowRun['state'] };
}

export interface WorkflowReviewToWebview {
  type: 'show';
  /** Another number means other content. */
  version: number;
  isTrusted: boolean;
  /** Why "approve" or "save" did not work. */
  notice?: 'changed' | 'unreadable' | 'untrusted';
  content: WorkflowReviewContent;
  suggestion?: ReviewSuggestion;
  runRequest?: ReviewRunRequest;
}

/** What the user wants with a suggestion. Nothing of it runs the workflow. */
export type ReviewDecision = 'save' | 'requestChanges' | 'reject';

export type WorkflowReviewFromWebview =
  | { type: 'ready' | 'cancel' | 'showHost' }
  /** The version that the user saw. */
  | { type: 'approve'; version: number }
  /** Only for a suggestion. */
  | {
      type: 'decide';
      version: number;
      decision: ReviewDecision;
      comment: string;
      stepComments: StepComment[];
    }
  /** The others are only for a run request. */
  | { type: 'run'; version: number; detail: RunDetail }
  | { type: 'deny'; version: number }
  | { type: 'cancelRun' | 'openWorkflow' }
  /** Text counts only for this run. A secret is stored like in the view of the workflows: '' deletes it. */
  | { type: 'setValue'; name: string; value: string }
  | { type: 'useSecret' | 'choosePath'; name: string };

/**
 * After new content for an open page, "approve" does not work for this time: the second click of a
 * double-click must not approve something that nobody read.
 */
export const APPROVE_PAUSE_MS = 1000;

/** Characters of all comments of one decision together. */
export const MAX_REVIEW_COMMENT_LENGTH = 10_000;

export const commentLength = (comment: string, stepComments: readonly StepComment[]): number =>
  stepComments.reduce((sum, { text }) => sum + text.length, comment.length);

/** "Request Changes" needs one: else the agent does not know what to change. */
export const hasComment = (comment: string, stepComments: readonly StepComment[]): boolean =>
  [comment, ...stepComments.map(({ text }) => text)].some((text) => text.trim() !== '');

/** What the page keeps while VS Code hides it. */
export interface WorkflowReviewState {
  /** The kind of the page and the round, see "subjectOf". The state of another subject does not count. */
  subject: string;
  version: number;
  part: string;
  viewed: string[];
  /** The typed comments. They stay when the file changes. */
  comments?: { comment: string; stepComments: StepComment[] };
  /** Of a run request. Never a value of a field. */
  detail?: RunDetail;
  showsSteps?: boolean;
}

/** What the page is about. Each kind of page needs its own text here. */
export function subjectOf({
  suggestion,
  runRequest,
}: Pick<WorkflowReviewToWebview, 'suggestion' | 'runRequest'>): string {
  if (runRequest) {
    return 'run request';
  }
  return suggestion ? 'suggestion ' + String(suggestion.round) : 'workflow';
}

const isStepComment = (value: unknown): value is StepComment => {
  const { step, text } = (value ?? {}) as Partial<Record<string, unknown>>;
  return typeof step === 'string' && typeof text === 'string';
};

function isDecision({ decision, comment, stepComments }: Record<string, unknown>): boolean {
  return (
    ['save', 'requestChanges', 'reject'].includes(decision as string) &&
    typeof comment === 'string' &&
    Array.isArray(stepComments) &&
    stepComments.length <= WORKFLOW_LIMITS.steps &&
    stepComments.every(isStepComment) &&
    commentLength(comment, stepComments) <= MAX_REVIEW_COMMENT_LENGTH &&
    (decision !== 'requestChanges' || hasComment(comment, stepComments))
  );
}

/** Checks a message from the WebView. The WebView is not trusted. */
export function isWorkflowReviewMessage(value: unknown): value is WorkflowReviewFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  const { type, version, name, detail } = message;
  switch (type) {
    case 'ready':
    case 'cancel':
    case 'showHost':
    case 'cancelRun':
    case 'openWorkflow':
      return true;
    case 'approve':
    case 'deny':
      return Number.isSafeInteger(version);
    case 'decide':
      return Number.isSafeInteger(version) && isDecision(message);
    case 'run':
      return Number.isSafeInteger(version) && (detail === 'steps' || detail === 'result');
    case 'setValue':
      return isName(name) && isText(message['value'], MAX_TEXT_LENGTH);
    case 'useSecret':
    case 'choosePath':
      return isName(name);
    default:
      return false;
  }
}

export const WORKFLOW_REVIEW_STRINGS = [
  'Workflow Review',
  'Contents',
  'Overview',
  'Comparison',
  'Complete Workflow',
  'viewed',
  '{0} of {1} viewed',
  'Approve',
  'Cancel',
  'New',
  'Changed',
  'New Host',
  'New Server',
  'Approved',
  'This workflow is new here. It can come from an agent or from Git. Read it before you approve it.',
  'This workflow or its server was changed outside of the view after you approved it. The comparison shows the changes.',
  'Your change made this workflow use the server of the file. You did not review this server for this workflow yet: {0}',
  'You approved this content before, but now it would call a new host: {0}',
  'You approved this workflow already.',
  'The workflow or its hosts changed while this page was open. Nothing was approved. This is the new state: read it again.',
  'The file cannot be read now. Nothing was approved. Correct the file, then try again.',
  'Trust this folder to approve workflows.',
  'New content. You can approve it in a moment.',
  'Description from the workflow file',
  '1 invisible character is in this workflow. It is shown like {0}.',
  '{0} invisible characters are in this workflow. They are shown like {1}.',
  'What the Approval Covers',
  'Approve covers exactly this content and these hosts. After another change from outside, or with a new host, this page opens again.',
  'Scripts can send requests with any method to these hosts, so they can also change and delete data there.',
  'The approval also covers the server of this file, with its path.',
  'The approval covers only the host of this server, not its path.',
  'The server is written in this file.',
  'The server comes from the OpenAPI file.',
  'The server is the one that you typed in the API client.',
  'Addresses that start with "/" go to it, also the ones in scripts.',
  'This host has letters that are not ASCII. Its real form: {0}',
  'The real host can be another one than this text suggests. Check it with "Show Real Host" before you approve.',
  'The field {0} is a part of a host. Its default in the file: {1}',
  'The field {0} is a part of a host. It has no default in the file.',
  'Text Fields with a Default',
  'Used by step {0}.',
  'What It Does',
  'Hosts',
  'Server',
  'This workflow calls no host.',
  'A request to another host fails.',
  'This host comes from a placeholder.',
  'Called by step {0}.',
  'Show Real Host',
  'new',
  'The host of step {0} comes from a placeholder: {1}. The step works only when it is one of the hosts above.',
  'Requests that change data',
  'None in the request steps',
  'Scripts',
  'None',
  'TypeScript',
  'Python',
  'Request',
  'Secrets, Environment and Files',
  'Secrets and files',
  'This workflow uses no secrets, no environment values and no files.',
  'The page shows only names. A script never sees a secret or an environment value, but it sees it when a server repeats it in an answer.',
  'Secret',
  'Environment variable of this computer',
  'Value of the .env file',
  'File',
  'You choose the file before the run.',
  'Sent by step {0}.',
  'Step {0} sends this file.',
  'Steps {0} send this file.',
  'Named in script {0}.',
  'Script {0} signs with it (ctx.hmac). The signature can go to each host of this workflow.',
  'Every script of this workflow can send it.',
  'No step sends it.',
  'Fields without a Function',
  'AI ToolBelt does not know these fields. They do nothing, but they are part of the approval:',
  'Steps',
  'This workflow has no steps.',
  '1 line',
  '{0} lines',
  'Expected status: {0}',
  '200 to 399',
  'Time limit: {0} s',
  'Continues on an error',
  'Exactly what you approve',
  'Approved before, and now',
  'No line is different. Only the form in the file changed, for example a request as one text and not as a list of lines.',
  'Removed: ',
  'Added: ',
  // A suggestion of an agent
  'Workflow Suggestion',
  'from {0}',
  'Round {0} of {1}',
  '{0} suggests this new workflow. Read it before you save it.',
  '{0} suggests a change of a workflow in this file. The comparison shows the changes.',
  'Message from {0}',
  'Will Be Saved In',
  'This file does not exist yet. It will be created.',
  'It will be linked to this OpenAPI file: {0}',
  'The workflow will be added to this file.',
  'The workflow with this id in the file will be replaced.',
  'Saving does not run anything.',
  'Approve and Save covers exactly this content and these hosts, and it runs nothing. After another change from outside, or with a new host, the review opens before the next run.',
  'In the file now, and suggested',
  'Approved before, and suggested',
  'changed',
  'You never approved the version that is in the file now. An agent or Git can have changed it.',
  'You approved the version in the file before, but it would now call a host that you never approved.',
  '{0} suggests a change of a workflow in this file. The comparison shows all changes since your last approval.',
  '{0} suggests a change of a workflow that you never approved. Read all of it before you save it.',
  'The file or a host changed while this page was open. Nothing was saved. This is the new state: read it again.',
  'The file cannot be read now. Nothing was saved. Correct the file, then try again.',
  'Trust this folder to save workflows.',
  'New content. You can decide in a moment.',
  'Comment for the agent',
  'Comment on Step',
  'Comment on step {0}',
  'has a comment',
  'Comment for the agent. Request Changes needs a comment.',
  'Reject',
  'Request Changes',
  'Approve and Save',
  // A run that an agent asks for
  'Run Request',
  '{0} wants to run "{1}"',
  'Reason from {0}',
  'This run can change data on these hosts.',
  'This workflow needs a review before it can run. Run Once opens it.',
  'Values',
  'This workflow needs no values.',
  'Values that you change here count only for this run. Secrets and chosen files are saved, like in the view of the workflow.',
  'Value from {0}',
  'The full text, with marks for invisible characters:',
  'Known secrets are hidden, but not a changed form of them, for example Base64. If you share the steps, the agent can read normal values and the text of files that the workflow uses.',
  'The Agent Gets',
  'Steps with their requests, answers, results and logs',
  'Only passed or failed',
  'Steps of the run',
  'Running step {0} of {1}',
  'The run passed.',
  'The run failed.',
  'The run was cancelled.',
  'Show All Steps',
  'Hide Steps',
  'Exactly what runs',
  'Deny',
  'Run Once',
  'Open Workflow',
  'The workflow, a host or a value changed while this page was open. Nothing ran. This is the new state: read it again.',
  'The workflow cannot run now. Nothing ran.',
  'Trust this folder to run workflows.',
  // The fields and states that the view of the workflows has too
  'Fields',
  'These fields are empty: {0}',
  'Saved',
  'Not set',
  'VS Code keeps this value in its secret storage.',
  'Delete the saved value of {0}',
  'This value comes from the environment of VS Code.',
  'Used the default value.',
  'No file chosen.',
  'Fixed in the template',
  'Choose...',
  'Choose Again...',
  'Use Value from {0}',
  'Passed',
  'Failed',
  'Cancelled',
  'Skipped',
  'Running...',
  'Not run',
  '{0} ms',
  // The code editor
  'Sent as Base64',
  'Sent as multipart',
  'Find',
  'Replace',
  'Next',
  'Previous',
  'All',
  'Match Case',
  'Regular Expression',
  'Whole Word',
  'Replace All',
  'Close',
] as const;

export type WorkflowReviewString = (typeof WORKFLOW_REVIEW_STRINGS)[number];
