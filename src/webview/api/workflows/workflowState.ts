// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Pure: what the view of the workflows knows. It is made from the messages of the extension and from
 * what the user does. Typed text is a "draft" until the extension says that it is in the file, so a
 * new state of the file never replaces it.
 */

import type { ApiString } from '../../../api/protocol';
import type { RunLine } from '../../../workflows/runData';
import type { StepRunView, WorkflowsToWebview, WorkflowString } from '../../../workflows/protocol';
import {
  WORKFLOW_LIMITS,
  type Workflow,
  type WorkflowOperation,
  type WorkflowStep,
} from '../../../workflows/types';

export type MessageOf<T extends WorkflowsToWebview['type']> = Extract<
  WorkflowsToWebview,
  { type: T }
>;

/** A text of the view with its arguments. The components translate it. */
export type Text = readonly [text: WorkflowString | ApiString, ...args: (string | number)[]];

/** A workflow, or one of its steps. */
export interface Part {
  workflow: string;
  step?: string;
}

/** "text" is the request or the script. "timeout" is in seconds. */
export type TextField = 'text' | 'title' | 'id' | 'description' | 'expectStatus' | 'timeout';

export interface Draft {
  part: Part;
  field: TextField;
  text: string;
  /** The revision that the view showed when the user started to type. */
  base: string;
  /** The last text that went to the extension. There is no answer yet. */
  sent?: { request: number; text: string } | undefined;
  /** "stale": somebody else changed the part. Nothing is sent until the user decides. */
  problem?: { kind: 'stale' } | { kind: 'error'; text: Text } | undefined;
  /** It should go out, but a new id of the part is on its way. */
  isHeld?: boolean;
  /** The step as it was, in case that somebody deletes it. */
  step?: WorkflowStep;
}

type Pending =
  /** "id" is the one of the part when the text went out. */
  | { kind: 'text'; key: string; id: string }
  | {
      kind: 'operation';
      operation: WorkflowOperation;
      /** The ids of the workflows or of the steps before the change. */
      ids: string[];
      /** What gets the focus after the change. */
      focus?: string;
      /** The new step has the texts of this part, which is gone. */
      lost?: Part;
    };

/** A draft as VS Code keeps it for this tab. A value of a field is never a draft. */
export interface SavedDraft extends Pick<Draft, 'part' | 'field' | 'text' | 'base' | 'step'> {
  /** This text was on its way to the file. */
  sent?: string;
}

export interface RunWish {
  workflow: string;
  upTo?: string;
  allowEmpty: boolean;
}

export interface WorkflowsState {
  view: 'loading' | 'none' | 'broken' | 'file';
  file?: MessageOf<'file'>;
  broken?: MessageOf<'broken'>;
  linked?: MessageOf<'linked'>;
  selected?: string | undefined;
  openStep?: string | undefined;
  /** The last typed one is the last one. */
  drafts: Record<string, Draft>;
  /** The drafts come from the last page, and there was no file yet. */
  isRestored?: boolean;
  /** For parts with a new id, and for the old ids: see "viewKey". */
  viewKeys: Record<string, string>;
  /** Makes the view keys unique. */
  renames: number;
  /** Changes without an answer, by their number. */
  pending: Record<number, Pending>;
  /** The user writes the title of a new workflow. "step" is its first step. */
  creating?: { step?: WorkflowStep } | undefined;
  fields?: MessageOf<'fields'>;
  emptyFields?: { workflow: string; names: string[]; upTo?: string | undefined } | undefined;
  /** The run starts when all texts are saved. */
  wish?: RunWish | undefined;
  /** The last run that the user started here. */
  started?: RunWish;
  running?: MessageOf<'running'> | undefined;
  /** Of the selected workflow. */
  lines: RunLine[];
  /** The newest known run of each workflow. */
  lastRuns: Record<string, RunLine>;
  run?: MessageOf<'run'> | undefined;
  /** The step that the user chose in the run. */
  runStep?: string | undefined;
  notice?: { isError: boolean; text: Text; steps?: string[] } | undefined;
  /** For screen readers. A new object for each time, also for the two below. */
  announcement?: { text: Text };
  /** The value of "data-wf-focus" of the element that gets the focus. Only until it has it. */
  focus?: { target: string } | undefined;
  /** Only until the editor is there. */
  goTo?: { step: string; line: number } | undefined;
}

export type WorkflowsAction =
  | WorkflowsToWebview
  | { type: 'typed'; part: Part; field: TextField; text: string }
  | { type: 'sent'; key: string; request: number }
  | { type: 'held'; key: string }
  | { type: 'refused'; key: string; text: Text }
  | { type: 'keepMine' | 'useFile'; part: Part }
  | {
      type: 'operation';
      request: number;
      operation: WorkflowOperation;
      focus?: string | undefined;
      lost?: Part | undefined;
    }
  | { type: 'selected'; workflow: string }
  | { type: 'opened'; step: string | undefined }
  | { type: 'creating'; step?: WorkflowStep | undefined }
  | { type: 'notCreating' }
  | { type: 'wish'; wish: RunWish }
  | { type: 'started' }
  | { type: 'stopped'; stop: RunStop }
  | { type: 'runStep'; step: string }
  | { type: 'goTo'; step: string; line: number }
  | { type: 'notice'; isError: boolean; text: Text }
  | { type: 'announce'; text: Text }
  | { type: 'dismiss' }
  | { type: 'focused' }
  | { type: 'wentTo' };

export function startState(
  selected?: string,
  openStep?: string,
  saved: readonly SavedDraft[] = [],
): WorkflowsState {
  const drafts = saved.map(({ sent, ...draft }): [string, Draft] => [
    draftKey(draft.part, draft.field),
    // There is no answer for this number. The first file says what became of the text.
    { ...draft, ...(sent === undefined ? {} : { sent: { request: 0, text: sent } }) },
  ]);
  return {
    view: 'loading',
    drafts: Object.fromEntries(drafts),
    isRestored: drafts.length > 0,
    viewKeys: {},
    renames: 0,
    pending: {},
    lines: [],
    lastRuns: {},
    selected,
    openStep,
  };
}

// ---------- texts and their values in the file ----------

/** Ids have no "/". */
export const draftKey = ({ workflow, step = '' }: Part, field: TextField): string =>
  [workflow, step, field].join('/');

const partKey = ({ workflow, step }: Part): string =>
  step === undefined ? workflow : workflow + '/' + step;

/** For React: a part that gets a new id keeps its elements, with the focus and what is open. */
export const viewKey = ({ viewKeys }: WorkflowsState, part: Part): string =>
  viewKeys[partKey(part)] ?? part.step ?? part.workflow;

export const samePart = (a: Part, b: Part): boolean =>
  a.workflow === b.workflow && a.step === b.step;

export function workflowOf({ file }: WorkflowsState, id: string | undefined): Workflow | undefined {
  return file?.workflows.find((workflow) => workflow.id === id);
}

export function stepOf(state: WorkflowsState, part: Part): WorkflowStep | undefined {
  return workflowOf(state, part.workflow)?.steps.find(({ id }) => id === part.step);
}

const sourceOf = (step: WorkflowStep): string =>
  step.type === 'request' ? step.request : step.script;

/** The text in the file. undefined: the part is not there. */
export function fileText(state: WorkflowsState, part: Part, field: TextField): string | undefined {
  const step = part.step === undefined ? undefined : stepOf(state, part);
  const target = part.step === undefined ? workflowOf(state, part.workflow) : step;
  if (!target) {
    return undefined;
  }
  switch (field) {
    case 'id':
      return target.id;
    case 'title':
      return target.title ?? '';
    case 'description':
      return target.description ?? '';
    case 'text':
      return step ? sourceOf(step) : '';
    case 'expectStatus':
      return step?.type === 'request' ? (step.expectStatus ?? []).join(', ') : '';
    case 'timeout':
      return step?.timeoutMs === undefined ? '' : String(step.timeoutMs / 1000);
  }
}

/** What the user sees: the own text wins. */
export function shownText(state: WorkflowsState, part: Part, field: TextField): string {
  return state.drafts[draftKey(part, field)]?.text ?? fileText(state, part, field) ?? '';
}

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

export const isTooLarge = (text: string): boolean => bytesOf(text) > WORKFLOW_LIMITS.textBytes;

export const TOO_LARGE: Text = [
  'The text is too long. The limit is {0} KB.',
  WORKFLOW_LIMITS.textBytes / 1024,
];

/** VS Code writes this state at each key, so it must stay small. */
const KEPT_BYTES = 1_000_000;

/** What VS Code keeps for this tab: the newest texts when all of them are too big. */
export function keptDrafts({ drafts }: Pick<WorkflowsState, 'drafts'>): {
  saved: SavedDraft[];
  isComplete: boolean;
} {
  const saved: SavedDraft[] = [];
  const all = Object.values(drafts);
  let left = KEPT_BYTES;
  for (const { part, field, text, base, step, sent } of all.toReversed()) {
    const draft: SavedDraft = {
      part,
      field,
      text,
      base,
      ...(step ? { step } : {}),
      ...(sent ? { sent: sent.text } : {}),
    };
    const size = bytesOf(JSON.stringify(draft));
    if (size <= left) {
      left -= size;
      saved.unshift(draft);
    }
  }
  return { saved, isComplete: saved.length === all.length };
}

type Change = Extract<WorkflowOperation, { op: 'updateStep' }>['change'];

/** The change of the file that a typed text makes, or why it is wrong. null removes a field. */
export function changeOf(
  state: WorkflowsState,
  part: Part,
  field: TextField,
  text: string,
): { change: Record<string, unknown> } | { problem: Text } {
  const isStep = part.step !== undefined;
  switch (field) {
    case 'text': {
      const step = stepOf(state, part);
      return isTooLarge(text)
        ? { problem: TOO_LARGE }
        : { change: { [step?.type === 'script' ? 'script' : 'request']: text } };
    }
    case 'title':
      return !isStep && text.trim() === ''
        ? { problem: ['A workflow needs a title.'] }
        : { change: { title: text.trim() === '' ? '' : text } };
    case 'description':
      return { change: { description: text } };
    case 'id': {
      const id = text.trim();
      const others = isStep
        ? workflowOf(state, part.workflow)?.steps.filter((step) => step.id !== part.step)
        : state.file?.workflows.filter((workflow) => workflow.id !== part.workflow);
      if (isStep ? !/^[A-Za-z_]\w*$/.test(id) : !/^[a-z0-9-]+$/.test(id)) {
        return {
          problem: isStep
            ? ['Use only letters, digits and "_". The first character is not a digit.']
            : ['Use only small letters, digits and "-".'],
        };
      }
      return others?.some((other) => other.id === id) === true
        ? { problem: ['There is already "{0}".', id] }
        : { change: { id } };
    }
    case 'expectStatus': {
      const parts = text.split(/[\s,;]+/).filter((item) => item !== '');
      return parts.every((item) => /^[1-5]\d\d$/.test(item))
        ? { change: { expectStatus: [...new Set(parts.map(Number))] } }
        : { problem: ['Write status numbers from 100 to 599, for example "200, 201".'] };
    }
    case 'timeout': {
      if (text.trim() === '') {
        return { change: { timeoutMs: null } };
      }
      const ms = Math.round(Number(text.trim().replace(',', '.')) * 1000);
      return ms >= 1 && ms <= WORKFLOW_LIMITS.maxStepMs
        ? { change: { timeoutMs: ms } }
        : {
            problem: ['Write a number of seconds, at most {0}.', WORKFLOW_LIMITS.maxStepMs / 1000],
          };
    }
  }
}

/** The operation for a draft. */
export function operationOf(part: Part, change: Record<string, unknown>): WorkflowOperation {
  return part.step === undefined
    ? { op: 'updateWorkflow', id: part.workflow, change }
    : { op: 'updateStep', workflow: part.workflow, id: part.step, change: change as Change };
}

/** The revision that the extension wants as "base": see the table of "baseRevision" (revision.ts). */
export function baseOf(state: WorkflowsState, operation: WorkflowOperation): string | undefined {
  const revisions = state.file?.revisions;
  switch (operation.op) {
    case 'addWorkflow':
    case 'addStep':
      return undefined;
    case 'updateWorkflow':
    case 'copyWorkflow':
    case 'deleteWorkflow':
      return revisions?.[operation.id]?.workflow;
    case 'copyStep':
    case 'moveStep':
      return revisions?.[operation.workflow]?.workflow;
    case 'deleteStep':
      return revisions?.[operation.workflow]?.steps[operation.id];
    case 'updateStep': {
      const { id = operation.id } = operation.change;
      const known = revisions?.[operation.workflow];
      return id === operation.id ? known?.steps[operation.id] : known?.workflow;
    }
  }
}

function baseOfText(state: WorkflowsState, part: Part, field: TextField): string {
  const known = state.file?.revisions[part.workflow];
  return (
    (part.step === undefined || field === 'id' ? known?.workflow : known?.steps[part.step]) ?? ''
  );
}

// ---------- what the view shows ----------

export const selectedWorkflow = (state: WorkflowsState): Workflow | undefined =>
  workflowOf(state, state.selected);

/** Why nothing can be changed. */
export function lockedReason({ file }: WorkflowsState): Text | undefined {
  if (file?.readOnly !== undefined) {
    return ['The file has unsaved changes. Save the file to change the workflows here.'];
  }
  return file?.trusted === false ? ['Trust this folder to change and run workflows.'] : undefined;
}

/** Why the selected workflow cannot run now. */
export function blockedReason(state: WorkflowsState): Text | undefined {
  const { running, selected } = state;
  if (running && running.workflow !== selected) {
    const title = workflowOf(state, running.workflow)?.title ?? running.workflow;
    return ['"{0}" runs now. Only one workflow can run at a time.', title];
  }
  return lockedReason(state);
}

export const isRunning = ({ running, selected }: WorkflowsState): boolean =>
  running !== undefined && running.workflow === selected;

/** The fields of the selected workflow. Right after a click, the ones of the last one are still there. */
export function shownFields({ fields, selected }: WorkflowsState): MessageOf<'fields'> | undefined {
  return fields?.workflow === selected ? fields : undefined;
}

export interface ShownRun {
  /** The workflow as it ran. */
  workflow: Workflow;
  steps: StepRunView[];
  /** Runs now. */
  current?: string | undefined;
  /** Without it, the run is not finished. */
  line?: RunLine;
}

export function shownRun(state: WorkflowsState): ShownRun | undefined {
  const { running, run, selected } = state;
  if (running && running.workflow === selected) {
    const workflow = selectedWorkflow(state);
    return workflow && { workflow, steps: running.steps, current: running.current };
  }
  return run?.line.workflow === selected ? run : undefined;
}

/** The step whose data the run shows: the chosen one, else the one that runs or failed, else the last. */
export function runStepOf(state: WorkflowsState): string | undefined {
  const run = shownRun(state);
  if (!run) {
    return undefined;
  }
  const { steps, workflow, current } = run;
  // The steps after a stop are skipped.
  const failed = steps.filter((step) => step.state === 'failed');
  const notSkipped = steps.filter((step) => step.state !== 'skipped');
  return (
    (workflow.steps.some(({ id }) => id === state.runStep) ? state.runStep : undefined) ??
    current ??
    failed.at(-1)?.id ??
    (notSkipped.at(-1) ?? steps.at(-1))?.id
  );
}

const isGone = (state: WorkflowsState, part: Part): boolean =>
  fileText(state, part, 'id') === undefined &&
  // Until the answer comes, the own change is not somebody else's.
  !isLeaving(state, part);

/** Texts that are not saved, because their workflow or step is gone. */
export const lostDrafts = (state: WorkflowsState): Draft[] =>
  state.file ? Object.values(state.drafts).filter(({ part }) => isGone(state, part)) : [];

/** Without the part, an id or a number is of no use. */
const isUseful = ({ field, text }: Draft): boolean =>
  ['text', 'title', 'description'].includes(field) && text.trim() !== '';

const withoutUseless = (state: WorkflowsState): WorkflowsState =>
  withoutDrafts(state, (draft) => !isUseful(draft) && isGone(state, draft.part));

/** A new id is on its way. The old one is wrong as soon as the new one is in the file. */
export const isRenaming = ({ drafts }: WorkflowsState, { workflow, step }: Part): boolean =>
  [{ workflow }, ...(step === undefined ? [] : [{ workflow, step }])].some(
    (part) => drafts[draftKey(part, 'id')]?.sent !== undefined,
  );

function isLeaving({ pending, drafts }: WorkflowsState, part: Part): boolean {
  return (
    drafts[draftKey(part, 'id')]?.sent !== undefined ||
    Object.values(pending).some(
      (item) =>
        item.kind === 'operation' &&
        ((item.operation.op === 'deleteStep' &&
          item.operation.workflow === part.workflow &&
          item.operation.id === part.step) ||
          (item.operation.op === 'deleteWorkflow' && item.operation.id === part.workflow)),
    )
  );
}

export const draftsOf = ({ drafts }: WorkflowsState, part: Part): Draft[] =>
  Object.values(drafts).filter((draft) => samePart(draft.part, part));

export const isStale = (state: WorkflowsState, part: Part): boolean =>
  draftsOf(state, part).some(({ problem }) => problem?.kind === 'stale');

/** Why a run does not start, and where the user can fix it. */
export interface RunStop {
  text: Text;
  step?: string | undefined;
  focus?: string;
}

/** What happens with the run that the user wants: it waits until all texts have an answer. */
export function nextRun(
  state: WorkflowsState,
): 'wait' | { start: RunWish } | { stop: RunStop } | undefined {
  const { wish, pending, drafts } = state;
  if (!wish) {
    return undefined;
  }
  const own = Object.values(drafts).filter(({ part }) => part.workflow === wish.workflow);
  const failed = own.find(({ problem, part }) => problem !== undefined || isGone(state, part));
  if (failed) {
    return {
      stop: {
        text: ['The run did not start, because a change is not saved.'],
        step: stepOf(state, failed.part)?.id,
      },
    };
  }
  if (own.length > 0 || Object.keys(pending).length > 0) {
    return 'wait';
  }
  const problems = shownFields(state)?.problems ?? [];
  const [problem] = problems;
  if (problem) {
    return {
      stop: {
        text: ['The run did not start. Fix the problems first.'],
        step: problem.step,
        focus: problem.step === undefined ? 'problems' : stepFocus(problem.step, 'head'),
      },
    };
  }
  return { start: wish };
}

export const stepFocus = (id: string, part: string): string => ['step', id, part].join(':');

/** The focus after an action whose button is gone. */
function withHomeFocus(state: WorkflowsState, part?: Part): WorkflowsState {
  const step = part && stepOf(state, part);
  const target = step
    ? stepFocus(step.id, 'head')
    : selectedWorkflow(state)
      ? 'workflow'
      : 'new-workflow';
  return { ...state, focus: { target } };
}

// ---------- changes ----------

export function reduceWorkflows(state: WorkflowsState, action: WorkflowsAction): WorkflowsState {
  switch (action.type) {
    case 'file':
      return withFile(state, action);
    case 'none':
      return withParts({ ...state, view: 'none', file: emptyFile(state) }, state);
    case 'broken':
      return { ...state, view: 'broken', broken: action };
    case 'linked':
      return { ...state, linked: action };
    case 'fields':
      return { ...state, fields: action };
    case 'emptyFields':
      return withEmptyFields(state, action.names);
    case 'running':
      return withRunning(state, action);
    case 'idle':
      return { ...state, running: undefined };
    case 'runs':
      return withLines(state, action.lines);
    case 'run':
      if (action.line.workflow !== state.selected) {
        // For example the end of a run, when the user looks at another workflow.
        const isOlder = state.run?.line.workflow === action.line.workflow;
        return {
          ...state,
          lastRuns: withNewest(state.lastRuns, action.line),
          // After the way back, the newest run opens.
          ...(isOlder ? { run: undefined, runStep: undefined } : {}),
        };
      }
      return {
        ...state,
        run: action,
        lastRuns: withNewest(state.lastRuns, action.line),
        runStep: state.run?.line.id === action.line.id ? state.runStep : undefined,
      };
    case 'applied':
      return withoutUseless(withAnswer(state, action));

    case 'typed':
      return withTyped(state, action);
    case 'sent': {
      const draft = state.drafts[action.key];
      return draft
        ? {
            ...withDraft(state, action.key, {
              ...draft,
              sent: { request: action.request, text: draft.text },
              isHeld: false,
            }),
            pending: {
              ...state.pending,
              [action.request]: {
                kind: 'text',
                key: action.key,
                id: draft.part.step ?? draft.part.workflow,
              },
            },
          }
        : state;
    }
    case 'held': {
      const draft = state.drafts[action.key];
      return draft ? withDraft(state, action.key, { ...draft, isHeld: true }) : state;
    }
    case 'refused': {
      const draft = state.drafts[action.key];
      return draft
        ? withDraft(state, action.key, { ...draft, problem: { kind: 'error', text: action.text } })
        : state;
    }
    case 'keepMine':
      return withHomeFocus(
        {
          ...state,
          drafts: mapDrafts(state.drafts, (draft) =>
            samePart(draft.part, action.part)
              ? {
                  ...draft,
                  base: baseOfText(state, draft.part, draft.field),
                  sent: undefined,
                  problem: undefined,
                }
              : draft,
          ),
        },
        action.part,
      );
    case 'useFile':
      return withHomeFocus(
        withoutDrafts(state, (draft) => samePart(draft.part, action.part)),
        action.part,
      );
    case 'operation': {
      const { request, operation, focus, lost } = action;
      const item: Pending = {
        kind: 'operation',
        operation,
        ids: idsAround(state, operation),
        ...(focus === undefined ? {} : { focus }),
        ...(lost === undefined ? {} : { lost }),
      };
      return { ...state, notice: undefined, pending: { ...state.pending, [request]: item } };
    }

    case 'selected':
      return {
        ...state,
        selected: action.workflow,
        openStep: undefined,
        creating: undefined,
        notice: undefined,
        lines: [],
        runStep: undefined,
        goTo: undefined,
      };
    case 'opened':
      return {
        ...state,
        goTo: undefined,
        openStep: action.step,
        ...(action.step === undefined ? {} : { runStep: action.step }),
      };
    case 'creating':
      return { ...state, creating: action.step === undefined ? {} : { step: action.step } };
    case 'notCreating':
      return { ...state, creating: undefined, focus: { target: 'new-workflow' } };
    case 'wish':
      return {
        ...state,
        wish: action.wish,
        emptyFields: undefined,
        notice: undefined,
        // "Run Anyway" goes away.
        ...(action.wish.allowEmpty ? { focus: { target: 'run' } } : {}),
      };
    case 'started':
      return state.wish
        ? { ...state, wish: undefined, started: state.wish, runStep: undefined }
        : state;
    case 'stopped': {
      const { text, step, focus } = action.stop;
      return {
        ...state,
        wish: undefined,
        notice: { isError: true, text },
        ...(step === undefined ? {} : { openStep: step }),
        ...(focus === undefined ? {} : { focus: { target: focus } }),
      };
    }
    case 'runStep':
      return { ...state, runStep: action.step };
    case 'goTo':
      return {
        ...state,
        openStep: action.step,
        runStep: action.step,
        goTo: { step: action.step, line: action.line },
      };
    case 'notice':
      return { ...state, notice: { isError: action.isError, text: action.text } };
    case 'announce':
      return { ...state, announcement: { text: action.text } };
    case 'dismiss':
      return withHomeFocus({ ...state, notice: undefined });
    case 'focused':
      return { ...state, focus: undefined };
    case 'wentTo':
      return { ...state, goTo: undefined };
    default:
      // Other messages, for example from VS Code itself.
      return state;
  }
}

const emptyFile = ({ file }: WorkflowsState): MessageOf<'file'> => ({
  type: 'file',
  name: file?.name ?? '',
  workflows: [],
  approvals: {},
  revisions: {},
  trusted: true,
});

function idsAround(state: WorkflowsState, operation: WorkflowOperation): string[] {
  const isStep = 'workflow' in operation && typeof operation.workflow === 'string';
  const list = isStep
    ? workflowOf(state, operation.workflow as string)?.steps
    : state.file?.workflows;
  return (list ?? []).map(({ id }) => id);
}

function withFile(state: WorkflowsState, file: MessageOf<'file'>): WorkflowsState {
  const next = withParts({ ...state, view: 'file', file }, state);
  const { selected, openStep } = next;
  const has = (id: string | undefined): boolean => file.workflows.some((item) => item.id === id);
  if (!has(selected)) {
    const index = Math.max(state.file?.workflows.findIndex(({ id }) => id === selected) ?? 0, 0);
    const other = file.workflows[Math.min(index, file.workflows.length - 1)]?.id;
    return { ...next, selected: other, openStep: undefined };
  }
  return selectedWorkflow(next)?.steps.some(({ id }) => id === openStep) === true
    ? next
    : { ...next, openStep: undefined };
}

/** "next" has a new file. Its drafts still belong to the parts of the old one. */
function withParts(next: WorkflowsState, before: WorkflowsState): WorkflowsState {
  let state = next;
  for (const { part, field, sent } of Object.values(next.drafts)) {
    const id = sent?.text.trim();
    const isNew = (target: Part): boolean => fileText(next, target, 'id') !== undefined;
    // The own new id is in the file before the answer comes.
    if (field === 'id' && id !== undefined && !isNew(part) && isNew(withId(part, id))) {
      state = withNewId(state, before, part, id);
    }
  }
  return withoutUseless(state.isRestored === true ? withoutArrived(state) : state);
}

const withId = ({ workflow, step }: Part, id: string): Part =>
  step === undefined ? { workflow: id } : { workflow, step: id };

/** Nobody waits for the answers of the last page. The file shows which texts are in it. */
function withoutArrived(state: WorkflowsState): WorkflowsState {
  const isInFile = ({ part, field }: Draft, text: string): boolean =>
    fileText(state, part, field) === wantedText(state, part, field, text);
  const rest = withoutDrafts(state, (draft) => isInFile(draft, draft.text));
  return {
    ...rest,
    isRestored: false,
    drafts: mapDrafts(rest.drafts, ({ sent, ...draft }) =>
      sent && isInFile(draft, sent.text)
        ? { ...draft, base: baseOfText(state, draft.part, draft.field) }
        : draft,
    ),
  };
}

function withEmptyFields(state: WorkflowsState, names: string[]): WorkflowsState {
  const { selected, started } = state;
  // The user can choose another workflow before the answer is here.
  const workflow = started?.workflow ?? selected;
  return workflow === undefined
    ? state
    : {
        ...state,
        emptyFields: { workflow, names, upTo: started?.upTo },
        ...(names[0] === undefined || workflow !== selected
          ? {}
          : { focus: { target: 'field:' + names[0] } }),
      };
}

function withRunning(state: WorkflowsState, message: MessageOf<'running'>): WorkflowsState {
  const before = state.running?.workflow === message.workflow ? state.running : undefined;
  const steps = message.steps.map((step) => {
    if (step.status === undefined || step.body !== undefined) {
      return step;
    }
    const body = before?.steps.find(({ id }) => id === step.id)?.body;
    return body === undefined ? step : { ...step, body };
  });
  return {
    ...state,
    running: { ...message, steps },
    ...(before ? {} : { runStep: undefined }),
  };
}

function withNewest(lastRuns: Record<string, RunLine>, line: RunLine): Record<string, RunLine> {
  const known = lastRuns[line.workflow];
  return known && known.at > line.at ? lastRuns : { ...lastRuns, [line.workflow]: line };
}

function withLines(state: WorkflowsState, lines: RunLine[]): WorkflowsState {
  const { selected, run, lastRuns } = state;
  const [newest] = lines;
  if (selected === undefined || (newest && newest.workflow !== selected)) {
    return newest ? { ...state, lastRuns: withNewest(lastRuns, newest) } : state;
  }
  const isDeleted =
    run?.line.workflow === selected &&
    run.line.id !== '' &&
    !lines.some(({ id }) => id === run.line.id);
  return {
    ...state,
    lines,
    lastRuns: newest
      ? { ...lastRuns, [selected]: newest }
      : Object.fromEntries(Object.entries(lastRuns).filter(([id]) => id !== selected)),
    ...(isDeleted ? { run: undefined, runStep: undefined } : {}),
  };
}

// ---------- drafts ----------

const withDraft = (state: WorkflowsState, key: string, draft: Draft): WorkflowsState => ({
  ...state,
  drafts: { ...state.drafts, [key]: draft },
});

function mapDrafts(
  drafts: Record<string, Draft>,
  change: (draft: Draft) => Draft,
): Record<string, Draft> {
  return Object.fromEntries(
    Object.values(drafts).map((draft) => {
      const next = change(draft);
      return [draftKey(next.part, next.field), next];
    }),
  );
}

const withoutDrafts = (
  state: WorkflowsState,
  isOut: (draft: Draft) => boolean,
): WorkflowsState => ({
  ...state,
  drafts: Object.fromEntries(Object.entries(state.drafts).filter(([, draft]) => !isOut(draft))),
});

function withTyped(
  state: WorkflowsState,
  { part, field, text }: Extract<WorkflowsAction, { type: 'typed' }>,
): WorkflowsState {
  const key = draftKey(part, field);
  const draft = state.drafts[key];
  const inFile = fileText(state, part, field);
  if (!draft && text === inFile) {
    return state;
  }
  // Back to the text of the file, and nothing is on its way.
  if (draft && draft.sent === undefined && draft.problem?.kind !== 'stale' && text === inFile) {
    return withoutDrafts(state, (item) => item === draft);
  }
  const step = stepOf(state, part);
  const others = withoutDrafts(state, (item) => item === draft);
  return withDraft(others, key, {
    ...(draft ?? { part, field, base: baseOfText(state, part, field) }),
    ...(step ? { step } : {}),
    text,
    isHeld: false,
    problem: draft?.problem?.kind === 'stale' ? draft.problem : undefined,
  });
}

// ---------- answers ----------

function withAnswer(state: WorkflowsState, answer: MessageOf<'applied'>): WorkflowsState {
  const item = state.pending[answer.request];
  if (!item) {
    return state;
  }
  const next: WorkflowsState = {
    ...state,
    pending: Object.fromEntries(
      Object.entries(state.pending).filter(([request]) => request !== String(answer.request)),
    ),
  };
  return item.kind === 'text'
    ? withTextAnswer(next, item, answer)
    : withOperationAnswer(next, item, answer);
}

function withTextAnswer(
  state: WorkflowsState,
  { key, id }: Extract<Pending, { kind: 'text' }>,
  { request, error, stale, scripts }: MessageOf<'applied'>,
): WorkflowsState {
  const draft = state.drafts[key];
  // A newer text is on its way: its answer counts.
  if (draft?.sent?.request !== request) {
    return state;
  }
  const { part, field, text, sent } = draft;
  if (stale === true || error !== undefined) {
    return withDraft(state, key, {
      ...draft,
      sent: undefined,
      problem:
        stale === true
          ? { kind: 'stale' }
          : { kind: 'error', text: ['The change is not saved: {0}', error ?? ''] },
    });
  }
  const named = scripts?.length
    ? {
        notice: {
          isError: false,
          text: [
            'These scripts still use the old ID "{0}". Change them:',
            id,
          ] as const satisfies Text,
          steps: scripts,
        },
      }
    : {};
  if (text === sent.text) {
    return { ...withoutDrafts(state, (item) => item === draft), ...named };
  }
  // The user typed on. The text goes on from the own one in the file, if it is really there.
  return {
    ...withDraft(state, key, {
      ...draft,
      sent: undefined,
      ...(fileText(state, part, field) === wantedText(state, part, field, sent.text)
        ? { base: baseOfText(state, part, field) }
        : { problem: { kind: 'stale' } }),
    }),
    ...named,
  };
}

/** What the file has when this typed text is saved. */
function wantedText(
  state: WorkflowsState,
  part: Part,
  field: TextField,
  text: string,
): string | undefined {
  const change = changeOf(state, part, field, text);
  return 'change' in change ? shownValue(field, change.change) : undefined;
}

/** The text of a field after this change, like "fileText". */
function shownValue(field: TextField, change: Record<string, unknown>): string {
  const [value] = Object.values(change);
  if (field === 'expectStatus') {
    return (value as number[]).join(', ');
  }
  return field === 'timeout'
    ? value === null
      ? ''
      : String((value as number) / 1000)
    : String(value);
}

/** Texts that the user typed in the meantime belong to the new id. */
function withNewId(
  state: WorkflowsState,
  before: WorkflowsState,
  part: Part,
  id: string,
): WorkflowsState {
  const isStep = part.step !== undefined;
  const { wish } = state;
  const renames = state.renames + 1;
  const drafts = mapDrafts(state.drafts, (draft) => {
    const isOwn = isStep ? samePart(draft.part, part) : draft.part.workflow === part.workflow;
    if (!isOwn) {
      return draft;
    }
    const next: Part = isStep ? { ...draft.part, step: id } : { ...draft.part, workflow: id };
    // An old base stays old: somebody else changed the part before.
    const isNewest = draft.base === baseOfText(before, draft.part, draft.field);
    return {
      ...draft,
      part: next,
      ...(isNewest ? { base: baseOfText(state, next, draft.field) } : {}),
    };
  });
  const pending = Object.fromEntries(
    Object.entries(state.pending).map(([request, item]) => {
      const draft = item.kind === 'text' ? state.drafts[item.key] : undefined;
      const moved = draft && Object.entries(drafts).find(([, { sent }]) => sent === draft.sent);
      return [
        request,
        item.kind === 'text' && draft?.sent && moved ? { ...item, key: moved[0] } : item,
      ];
    }),
  );
  return {
    ...state,
    drafts,
    pending,
    renames,
    viewKeys: {
      ...Object.fromEntries(
        Object.entries(state.viewKeys).map(([key, value]) =>
          !isStep && key.startsWith(part.workflow + '/')
            ? [id + key.slice(part.workflow.length), value]
            : [key, value],
        ),
      ),
      [partKey(withId(part, id))]: viewKey(state, part),
      // A later part can have the old id. Ids have no "/".
      [partKey(part)]: (part.step ?? part.workflow) + '/' + String(renames),
    },
    ...(isStep && state.openStep === part.step ? { openStep: id } : {}),
    ...(!isStep && state.selected === part.workflow ? { selected: id } : {}),
    // The run waits for the new id.
    ...(wish?.workflow === part.workflow && (!isStep || wish.upTo === part.step)
      ? { wish: { ...wish, ...(isStep ? { upTo: id } : { workflow: id }) } }
      : {}),
  };
}

function withOperationAnswer(
  state: WorkflowsState,
  item: Extract<Pending, { kind: 'operation' }>,
  { error, stale, cancelled }: MessageOf<'applied'>,
): WorkflowsState {
  const { operation, ids, focus, lost } = item;
  if (cancelled === true) {
    return state;
  }
  if (stale === true) {
    return {
      ...state,
      notice: {
        isError: true,
        text: [
          'Somebody else changed this part, so nothing was changed. Look at it and try again.',
        ],
      },
    };
  }
  if (error !== undefined) {
    return { ...state, notice: { isError: true, text: ['The change is not saved: {0}', error] } };
  }
  const target = focus === undefined ? {} : { focus: { target: focus } };
  switch (operation.op) {
    case 'addWorkflow':
    case 'copyWorkflow': {
      const added = state.file?.workflows.find(({ id }) => !ids.includes(id));
      return {
        ...state,
        creating: undefined,
        selected: added?.id ?? state.selected,
        openStep: added?.steps.length === 1 ? added.steps[0]?.id : undefined,
        runStep: undefined,
        lines: added ? [] : state.lines,
        focus: { target: 'workflow' },
      };
    }
    case 'deleteWorkflow':
      return {
        ...withoutDrafts(state, ({ part }) => part.workflow === operation.id),
        focus: { target: state.file?.workflows.length === 0 ? 'new-workflow' : 'workflow' },
        announcement: { text: ['The workflow was deleted.'] },
      };
    case 'addStep':
    case 'copyStep': {
      const steps = workflowOf(state, operation.workflow)?.steps ?? [];
      const added = steps.find(({ id }) => !ids.includes(id));
      const next = lost
        ? withHomeFocus(withoutDrafts(state, ({ part }) => samePart(part, lost)))
        : state;
      return added && state.selected === operation.workflow
        ? {
            ...next,
            openStep: added.id,
            runStep: undefined,
            focus: { target: stepFocus(added.id, 'head') },
          }
        : next;
    }
    case 'deleteStep': {
      const steps = workflowOf(state, operation.workflow)?.steps ?? [];
      const other = steps[Math.min(ids.indexOf(operation.id), steps.length - 1)];
      return {
        ...withoutDrafts(state, ({ part }) =>
          samePart(part, { workflow: operation.workflow, step: operation.id }),
        ),
        focus: { target: other ? stepFocus(other.id, 'head') : 'add-step' },
        announcement: { text: ['The step was deleted.'] },
      };
    }
    case 'moveStep': {
      const steps = workflowOf(state, operation.workflow)?.steps ?? [];
      const index = steps.findIndex(({ id }) => id === operation.id);
      const title = steps[index]?.title ?? operation.id;
      return {
        ...state,
        ...target,
        announcement: { text: ['"{0}" is now step {1} of {2}.', title, index + 1, steps.length] },
      };
    }
    default:
      return { ...state, ...target };
  }
}
