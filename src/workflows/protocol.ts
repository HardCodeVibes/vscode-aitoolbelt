// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the view of the workflows, and its texts. Pure module. */

import {
  isEntryId,
  isName,
  isSaveChoice,
  isText,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
} from '../api/messageChecks';
import type { ResponseText, SaveChoice } from '../api/responseView';
import type { FieldView } from '../prompts/protocol';
import type { RunLine, StepRun } from './runData';
import {
  type FileProblem,
  WORKFLOW_FIELD_TYPES,
  WORKFLOW_LIMITS,
  type Workflow,
  type WorkflowOperation,
} from './types';

export const WORKFLOWS_VIEW_TYPE = 'aitoolbelt.httpWorkflows';

/** Like ApprovalState of approval.ts, which needs Node.js. */
export type WorkflowApproval = 'approved' | 'new' | 'changed' | 'newHost';

/** "base" of an operation is one of them: see the table in "baseRevision" (revision.ts). */
export interface WorkflowRevisions {
  /** Of the workflow with all its steps. */
  workflow: string;
  /** By the id of the step. */
  steps: Record<string, string>;
}

/** Bodies as shown text, at most 1 MB. */
export type StepRunView = Omit<StepRun, 'response' | 'form'> & {
  /** Status line and headers. */
  head?: string;
  /**
   * In "running", each body comes only once: with a "status" and without a "body", keep the one that
   * you have. "run" always has all bodies.
   */
  body?: ResponseText;
  /** The ending of a file with the body, for example ".json". */
  bodyEnding?: string;
  status?: number;
};

export interface LinkedFileView {
  /** The path below .aitools/api. */
  name: string;
  /** Of its first workflows. */
  titles: string[];
  /** The number of its other workflows. */
  more: number;
}

export type WorkflowsToWebview =
  | {
      type: 'file';
      name: string;
      workflows: Workflow[];
      approvals: Record<string, WorkflowApproval>;
      /** By the id of the workflow. */
      revisions: Record<string, WorkflowRevisions>;
      /** As it is written, with its placeholders. Without it, there is no server. */
      server?: string;
      trusted: boolean;
      /** The file is open as text with unsaved changes. */
      readOnly?: 'typing';
    }
  | { type: 'broken'; reason: 'broken' | 'large'; problem?: FileProblem }
  /** There is no file yet. "addWorkflow" makes it. */
  | { type: 'none' }
  | {
      type: 'fields';
      workflow: string;
      /**
       * The value of "secret", "dotenv" and "env" is always ''. "sameSecret" is the name of the OpenAPI
       * file that has a value for this name: "useSecret" copies it.
       */
      fields: (FieldView & { description?: string; sameSecret?: string })[];
      /**
       * The workflow does not run with a problem. "message" is an English detail. The type is written
       * here again, because workflowFields.ts needs Node.js.
       */
      problems: { step?: string; line?: number; message: string }[];
    }
  /**
   * Only in the client: the other workflow files that link to its OpenAPI file. "isVisibleToAgents"
   * is about the file beside the OpenAPI file.
   */
  | {
      type: 'linked';
      files: LinkedFileView[];
      isVisibleToAgents: boolean;
    }
  /** The run stopped. */
  | { type: 'emptyFields'; names: string[] }
  /** "steps" has the steps that started. The state of the step "current" is not known yet. */
  | { type: 'running'; workflow: string; steps: StepRunView[]; current?: string }
  /** The run ended, or it did not start. */
  | { type: 'idle' }
  /** Of the selected workflow, the newest one first. */
  | { type: 'runs'; lines: RunLine[] }
  /** With the id '' the run could not be stored: it has no actions. */
  | { type: 'run'; line: RunLine; workflow: Workflow; steps: StepRunView[] }
  | {
      type: 'applied';
      request: number;
      /** Nothing was written. */
      error?: string;
      /** Somebody else changed this part. Keep the text that the user typed, and say it. */
      stale?: true;
      /** The user did not want to delete it. */
      cancelled?: true;
      /** The ids of the scripts that still name the old id of a renamed step. */
      scripts?: string[];
    };

/** Only for the editor of workflow files: shows a run in the list. Without "id", the run is not stored. */
export interface GoToRun {
  type: 'goToRun';
  /** The id of the workflow. */
  workflow: string;
  id?: string;
}

export type WorkflowsFromWebview =
  | { type: 'ready' | 'openJson' | 'cancel' | 'clearRuns' }
  /** Its fields and runs. */
  | { type: 'select'; workflow: string }
  /** "base" is the revision of the part that the view showed when the user changed it. */
  | { type: 'apply'; request: number; operation: WorkflowOperation; base?: string }
  /** Of the selected workflow. Also for secrets: '' deletes one. */
  | { type: 'setValue'; name: string; value: string }
  /** "Use Value from shop-api.yaml" */
  | { type: 'useSecret'; name: string }
  | { type: 'choosePath'; name: string }
  /** The place and the name in "files" of "linked", as the page shows them. */
  | { type: 'openLinked'; index: number; name: string }
  | { type: 'run'; workflow: string; upTo?: string; allowEmpty: boolean }
  | { type: 'review'; workflow: string }
  | { type: 'openRun' | 'deleteRun' | 'saveRun'; id: string }
  | { type: 'openResponse'; id: string; step: string }
  | { type: 'saveResponse'; id: string; step: string; choice: SaveChoice };

type Data = Record<string, unknown>;
type Check = (value: unknown) => boolean;

const isData = (value: unknown): value is Data =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
/** null removes a field, see WorkflowOperation. */
const removable =
  (check: Check): Check =>
  (value) =>
    value === undefined || value === null || check(value);
const listOf =
  (check: Check, max: number): Check =>
  (value) =>
    Array.isArray(value) && value.length <= max && value.every(check);

const isLongText: Check = (value) => isText(value, MAX_TEXT_LENGTH);
/** Empty: the field is removed, or "readWorkflows" says what is wrong. */
const isShortText: Check = (value) => isText(value, MAX_NAME_LENGTH);
const isStepText: Check = (value) => isText(value, WORKFLOW_LIMITS.textBytes);
const isPlace: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const isLanguage: Check = (value) => value === 'typescript' || value === 'python';
const isField: Check = (value) =>
  isData(value) &&
  isName(value['name']) &&
  (WORKFLOW_FIELD_TYPES as readonly unknown[]).includes(value['type']) &&
  optional(isLongText)(value['description']) &&
  optional(isLongText)(value['default']);

/** The fields that a new part can miss and a change can remove. */
function hasWorkflowOptions(value: Data): boolean {
  return (
    removable(isLongText)(value['description']) &&
    removable(listOf(isShortText, 1000))(value['hosts']) &&
    removable(listOf(isField, 1000))(value['fields'])
  );
}

function hasStepOptions(value: Data): boolean {
  return (
    removable(isShortText)(value['title']) &&
    removable(isLongText)(value['description']) &&
    removable((ms) => typeof ms === 'number')(value['timeoutMs']) &&
    removable((flag) => typeof flag === 'boolean')(value['continueOnError']) &&
    removable(listOf((status) => typeof status === 'number', 500))(value['expectStatus'])
  );
}

const isStep: Check = (value) =>
  isData(value) &&
  isName(value['id']) &&
  hasStepOptions(value) &&
  (value['type'] === 'request'
    ? isStepText(value['request'])
    : value['type'] === 'script' && isLanguage(value['language']) && isStepText(value['script']));

const isWorkflow: Check = (value) =>
  isData(value) &&
  isName(value['id']) &&
  isName(value['title']) &&
  hasWorkflowOptions(value) &&
  // Without a list, "changeWorkflows" cannot add it.
  listOf(isStep, WORKFLOW_LIMITS.steps)(value['steps']);

const isWorkflowChange: Check = (value) =>
  isData(value) &&
  optional(isName)(value['id']) &&
  optional(isShortText)(value['title']) &&
  hasWorkflowOptions(value) &&
  // Each step has its own operations.
  value['steps'] === undefined;

const isStepChange: Check = (value) =>
  isData(value) &&
  optional(isName)(value['id']) &&
  optional((type) => type === 'request' || type === 'script')(value['type']) &&
  optional(isStepText)(value['request']) &&
  optional(isStepText)(value['script']) &&
  optional(isLanguage)(value['language']) &&
  hasStepOptions(value);

/** An own key "__proto__" would become the prototype when the object is copied. */
function hasProtoKey(value: unknown): boolean {
  const open = [value];
  while (open.length > 0) {
    const item = open.pop();
    if (typeof item === 'object' && item !== null) {
      if (Object.hasOwn(item, '__proto__')) {
        return true;
      }
      for (const child of Object.values(item) as unknown[]) {
        open.push(child);
      }
    }
  }
  return false;
}

/** Only the shape. "readWorkflows" checks the changed file with all its rules. */
function isOperation(value: unknown): value is WorkflowOperation {
  if (!isData(value) || hasProtoKey(value)) {
    return false;
  }
  if (value['op'] === 'addWorkflow') {
    return isWorkflow(value['workflow']);
  }
  if (value['op'] === 'addStep') {
    return isName(value['workflow']) && isStep(value['step']) && optional(isPlace)(value['at']);
  }
  if (!isName(value['id'])) {
    return false;
  }
  switch (value['op']) {
    case 'updateWorkflow':
      return isWorkflowChange(value['change']);
    case 'copyWorkflow':
    case 'deleteWorkflow':
      return true;
    case 'updateStep':
      return isName(value['workflow']) && isStepChange(value['change']);
    case 'copyStep':
    case 'deleteStep':
      return isName(value['workflow']);
    case 'moveStep':
      return isName(value['workflow']) && isPlace(value['to']);
    default:
      return false;
  }
}

export function isWorkflowsMessage(value: unknown): value is WorkflowsFromWebview {
  if (!isData(value)) {
    return false;
  }
  switch (value['type']) {
    case 'ready':
    case 'openJson':
    case 'cancel':
    case 'clearRuns':
      return true;
    case 'select':
    case 'review':
      return isName(value['workflow']);
    case 'apply':
      return (
        Number.isSafeInteger(value['request']) &&
        optional(isName)(value['base']) &&
        isOperation(value['operation'])
      );
    case 'setValue':
      return isName(value['name']) && isText(value['value'], MAX_TEXT_LENGTH);
    case 'useSecret':
    case 'choosePath':
      return isName(value['name']);
    case 'openLinked':
      return isPlace(value['index']) && isName(value['name']);
    case 'run':
      return (
        isName(value['workflow']) &&
        optional(isName)(value['upTo']) &&
        typeof value['allowEmpty'] === 'boolean'
      );
    case 'openRun':
    case 'deleteRun':
    case 'saveRun':
      return isEntryId(value['id']);
    case 'openResponse':
      return isEntryId(value['id']) && isName(value['step']);
    case 'saveResponse':
      return isEntryId(value['id']) && isName(value['step']) && isSaveChoice(value['choice']);
    default:
      return false;
  }
}

/** The texts of the workflows in the view. It also uses the ones of the client (API_STRINGS). */
export const WORKFLOW_STRINGS = [
  'Requests',
  'Workflows',
  'New Workflow',
  'Add Step',
  'Run to Here',
  'Clear Runs',
  'No runs yet.',
  'Open as JSON',
  'Saved in {0}',
  'Use Value from {0}',
  'Review',
  'The file has unsaved changes. Save the file to change the workflows here.',
  'Title',
  'Description',
  'Create',
  'Copy',
  'Move Up',
  'Move Down',
  'Try Again',
  '{0} steps',
  'Needs a review',
  'Correct the file as text. Then the workflows are here again.',
  'There are no workflows yet.',
  'A workflow sends several requests one after the other. Small scripts can check the results.',
  'Edit Title, ID and Description',
  'Copy Workflow',
  'Delete Workflow',
  'Add a step first.',
  'This workflow would call a new host. Review it before it runs.',
  'This workflow or its server is not reviewed yet. Review it before it runs.',
  'This workflow runs now. Wait for its end, or cancel it.',
  'Continue on Error',
  'Line {0}',
  'Result',
  'Debug Data',
  'This step saved no debug data.',
  'Log',
  'Use This Result',
  'Script',
  'Press Escape and then Tab to leave the editor.',
  'Text of the File',
  '1 step',
  'This workflow is new. Review it before it runs.',
  'Steps',
  'TypeScript Script',
  'Python Script',
  'Size of the run',
  'Messages',
  'API Workflows',
  'Skipped',
  'Passed',
  'failed',
  'failed in step {0}',
  'passed',
  'Runs',
  'Save Run as JSON',
  'Delete Run',
  'Steps of the run',
  'Not run',
  'Copied: {0}',
  'This step did not run.',
  '1 problem',
  '{0} problems',
  'Not saved',
  'Edit Details',
  'ID',
  'Expected status',
  '200 to 399',
  'Time limit in seconds',
  'Use only small letters, digits and "-".',
  'The change is not saved: {0}',
  'These scripts still use the old ID "{0}". Change them:',
  'Somebody else changed this part, so nothing was changed. Look at it and try again.',
  'The workflow was deleted.',
  'The step was deleted.',
  '"{0}" is now step {1} of {2}.',
  'Requests or workflows',
  'Add to Workflow',
  'Show Workflows',
  'New Workflow...',
  'Somebody else changed this workflow. Your text is not saved.',
  'Somebody else changed this step. Your text is not saved.',
  'Your text: {0}',
  'Keep My Text',
  'Use the Text of the File',
  'The step "{0}" is no longer in the file. Your text is not saved.',
  'The workflow "{0}" is no longer in the file. Your text is not saved.',
  'Not all texts are saved yet. Keep this tab open until they are saved.',
  'Add as New Step',
  'Add to This Workflow',
  'Discard',
  'Run Anyway',
  'Not stored',
  'cancelled',
  'The text is too long. The limit is {0} KB.',
  'A workflow needs a title.',
  'Use only letters, digits and "_". The first character is not a digit.',
  'There is already "{0}".',
  'Write status numbers from 100 to 599, for example "200, 201".',
  'Write a number of seconds, at most {0}.',
  'Trust this folder to change and run workflows.',
  '"{0}" runs now. Only one workflow can run at a time.',
  'The run did not start, because a change is not saved.',
  'The run did not start. Fix the problems first.',
  'Linked Files',
  'Opens in the editor "API Workflows"',
  'Agents cannot see this file.',
] as const;

export type WorkflowString = (typeof WORKFLOW_STRINGS)[number];
