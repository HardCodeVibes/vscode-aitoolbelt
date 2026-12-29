// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Types and limits of workflows. This file imports nothing.

export type ScriptLanguage = 'typescript' | 'python';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const KB = 1024;
const MB = 1024 * KB;

export const SCRIPT_LIMITS = {
  /** The text of one script. */
  scriptBytes: 200 * KB,
  /** The result of a script as JSON. One message of a script has the same limit. */
  resultBytes: MB,
  /** All results of earlier steps that go into one script. */
  stepsBytes: 5 * MB,
  requests: 100,
  debugEntries: 100,
  debugBytes: 64 * KB,
  /** Memory of the TypeScript engine (QuickJS). */
  typescriptBytes: 64 * MB,
  /** Memory for the data of a Python script (MicroPython). */
  pythonBytes: 32 * MB,
  /** One answer to a call. The memory of both engines has no place for more. */
  answerBytes: 20 * MB,
  /** Calls without an answer: a loop without "await" must not fill the memory of the extension. */
  openCalls: 1000,
  openCallBytes: 10 * MB,
  /** Requests of one script that run at the same time. More wait for their turn. */
  parallelRequests: 6,
  /** Answers together that the script did not read yet. */
  unreadAnswerBytes: 40 * MB,
  /** Characters of an error text. */
  errorLength: 4000,
} as const;

export const WORKFLOW_LIMITS = {
  /** The whole .http-workflows file. */
  fileBytes: 5 * MB,
  workflows: 100,
  /** Steps of one workflow. */
  steps: 100,
  /** The text of one request or script. */
  textBytes: SCRIPT_LIMITS.scriptBytes,
  /** Time of a step without "timeoutMs", and the longest one. */
  stepMs: 30_000,
  maxStepMs: 300_000,
} as const;

export const WORKFLOW_FIELD_TYPES = [
  'text',
  'multiline',
  'secret',
  'env',
  'file',
  'upload',
] as const;

export type WorkflowFieldType = (typeof WORKFLOW_FIELD_TYPES)[number];

export interface WorkflowField {
  name: string;
  type: WorkflowFieldType;
  description?: string;
  default?: string;
}

interface StepBase {
  id: string;
  title?: string;
  description?: string;
  timeoutMs?: number;
  continueOnError?: boolean;
}

/** The texts "request" and "script" are lines in the file. Here they are joined with "\n". */
export type RequestStep = StepBase & { type: 'request'; request: string; expectStatus?: number[] };
export type ScriptStep = StepBase & { type: 'script'; language: ScriptLanguage; script: string };
export type WorkflowStep = RequestStep | ScriptStep;

export interface Workflow {
  id: string;
  title: string;
  description?: string;
  hosts?: string[];
  fields?: WorkflowField[];
  steps: WorkflowStep[];
}

export interface WorkflowFile {
  version: 1;
  openapi?: string;
  server?: string;
  workflows: Workflow[];
}

/** Why a file cannot be used. "message" is an English detail. */
export interface FileProblem {
  message: string;
  /** For example "workflows[0].steps[2].id". */
  path?: string;
  line?: number;
}

/**
 * One change of the structure of a file. An optional field is removed with "", an empty list or
 * null ("undefined" gets lost in a message of a WebView).
 */
export type WorkflowOperation =
  | { op: 'addWorkflow'; workflow: Workflow }
  | {
      op: 'updateWorkflow';
      id: string;
      change: {
        id?: string;
        title?: string;
        description?: string;
        hosts?: string[];
        fields?: WorkflowField[];
      };
    }
  | { op: 'copyWorkflow' | 'deleteWorkflow'; id: string }
  | { op: 'addStep'; workflow: string; step: WorkflowStep; at?: number }
  | { op: 'updateStep'; workflow: string; id: string; change: Partial<WorkflowStep> }
  | { op: 'copyStep' | 'deleteStep'; workflow: string; id: string }
  | { op: 'moveStep'; workflow: string; id: string; to: number };
