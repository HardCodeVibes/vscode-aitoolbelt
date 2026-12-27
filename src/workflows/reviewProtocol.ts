// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the review page of workflows, and its texts. Pure module. */

import type { WorkflowApproval } from './protocol';
import type { ScriptLanguage } from './types';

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
  type: 'secret' | 'env' | 'dotenv' | 'file';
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
  /** The last approved version, for a changed workflow. */
  saved?: string;
}

export interface WorkflowReviewToWebview {
  type: 'show';
  /** Another number means other content. */
  version: number;
  isTrusted: boolean;
  /** Why "approve" did not work. */
  notice?: 'changed' | 'unreadable' | 'untrusted';
  content: WorkflowReviewContent;
}

export type WorkflowReviewFromWebview =
  | { type: 'ready' | 'cancel' | 'showHost' }
  /** The version that the user saw. */
  | { type: 'approve'; version: number };

/**
 * After new content for an open page, "approve" does not work for this time: the second click of a
 * double-click must not approve something that nobody read.
 */
export const APPROVE_PAUSE_MS = 1000;

/** What the page keeps while VS Code hides it. */
export interface WorkflowReviewState {
  version: number;
  part: string;
  viewed: string[];
}

/** Checks a message from the WebView. The WebView is not trusted. */
export function isWorkflowReviewMessage(value: unknown): value is WorkflowReviewFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { type, version } = value as Record<string, unknown>;
  return (
    type === 'ready' ||
    type === 'cancel' ||
    type === 'showHost' ||
    (type === 'approve' && Number.isSafeInteger(version))
  );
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
  // The code editor
  'Sent as Base64',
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
