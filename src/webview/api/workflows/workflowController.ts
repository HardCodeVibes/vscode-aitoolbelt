// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The state of the workflows, and what goes to the extension: typed text, changes and runs. */

import { freeId } from '../../../workflows/ids';
import type {
  GoToRun,
  WorkflowsFromWebview,
  WorkflowsToWebview,
} from '../../../workflows/protocol';
import type { WorkflowOperation, WorkflowStep } from '../../../workflows/types';
import { newStep, type StepKind } from './newSteps';
import {
  baseOf,
  blockedReason,
  changeOf,
  type Draft,
  draftKey,
  draftsOf,
  fileText,
  isRenaming,
  isTooLarge,
  keptDrafts,
  nextRun,
  operationOf,
  type Part,
  reduceWorkflows,
  type SavedDraft,
  selectedWorkflow,
  startState,
  stepFocus,
  type Text,
  type TextField,
  TOO_LARGE,
  workflowOf,
  type WorkflowsAction,
  type WorkflowsState,
} from './workflowState';

/** Time to wait after the last key before the text goes to the extension. */
export const WORKFLOW_DELAY_MS = 500;

/** They are sent when the user leaves the field: half of an id or of a number is a wrong value. */
const ON_COMMIT: readonly TextField[] = ['id', 'expectStatus', 'timeout'];

interface Start {
  workflow?: string | undefined;
  step?: string | undefined;
  /** Texts of the last page that are perhaps not saved. */
  drafts?: readonly SavedDraft[] | undefined;
}

export class WorkflowController {
  private current: WorkflowsState;
  private readonly listeners = new Set<() => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastRequest = 0;
  private isOpen = false;
  /** The extension sends the fields and runs of this workflow. */
  private known: string | undefined;
  /** This run was asked for without a click. */
  private askedRun: string | undefined;

  constructor(
    readonly post: (message: WorkflowsFromWebview) => void,
    start: Start = {},
    /** Gets the texts that are not saved, at each change. The page can be gone right after it. */
    private readonly keep: (drafts: SavedDraft[] | undefined) => void = () => undefined,
  ) {
    this.current = startState(start.workflow, start.step, start.drafts);
  }

  readonly getState = (): WorkflowsState => this.current;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispatch(action: WorkflowsAction): void {
    const before = this.current;
    const next = reduceWorkflows(before, action);
    if (next !== before) {
      this.current = next;
      if (
        next.drafts !== before.drafts &&
        Object.keys({ ...next.drafts, ...before.drafts }).length > 0
      ) {
        const { saved } = keptDrafts(next);
        this.keep(saved.length > 0 ? saved : undefined);
      }
      for (const listener of this.listeners) {
        listener();
      }
    }
  }

  /** The extension reads nothing before the page needs it. */
  open(): void {
    if (!this.isOpen) {
      this.isOpen = true;
      this.post({ type: 'ready' });
    }
  }

  receive(message: WorkflowsToWebview): void {
    const { isRestored } = this.current;
    this.dispatch(message);
    this.selectAtExtension();
    this.openNewestRun(message);
    if (message.type === 'file' && isRestored === true) {
      this.flush();
    } else if (message.type === 'file' || message.type === 'applied') {
      this.sendRest();
    }
    if (message.type === 'applied') {
      this.goOn();
    }
  }

  /** The user wants to see this run, for example the one of an agent. */
  goToRun({ workflow, id }: GoToRun): void {
    if (workflowOf(this.current, workflow)) {
      this.select(workflow);
      // Also when it was selected before: the list has a new run.
      this.post({ type: 'select', workflow });
      if (id !== undefined) {
        this.post({ type: 'openRun', id });
      }
    }
  }

  private selectAtExtension(): void {
    const { view, selected } = this.current;
    if (view === 'file' && selected !== undefined && selected !== this.known) {
      this.known = selected;
      this.post({ type: 'select', workflow: selected });
    }
  }

  private openNewestRun(message: WorkflowsToWebview): void {
    const { lines, run, running, selected } = this.current;
    const [newest] = lines;
    if (
      message.type === 'runs' &&
      newest &&
      running?.workflow !== selected &&
      run?.line.workflow !== selected &&
      newest.id !== this.askedRun
    ) {
      this.askedRun = newest.id;
      this.post({ type: 'openRun', id: newest.id });
    } else if (message.type === 'run') {
      this.askedRun = undefined;
    }
  }

  // ----- texts -----

  type(part: Part, field: TextField, text: string): void {
    this.dispatch({ type: 'typed', part, field, text });
    const key = draftKey(part, field);
    this.stopTimer(key);
    if (!ON_COMMIT.includes(field) && this.current.drafts[key]) {
      this.startTimer(key);
    }
  }

  private startTimer(key: string): void {
    this.timers.set(
      key,
      setTimeout(() => {
        this.save(key);
      }, WORKFLOW_DELAY_MS),
    );
  }

  /** After a new id: its texts have new keys, and some of them waited for it. */
  private sendRest(): void {
    for (const [key, draft] of Object.entries(this.current.drafts)) {
      if (draft.isHeld === true) {
        this.save(key);
      } else if (!ON_COMMIT.includes(draft.field) && !this.timers.has(key) && this.canSend(draft)) {
        this.startTimer(key);
      }
    }
  }

  private canSend({ part, field, text, sent, problem }: Draft): boolean {
    return (
      problem === undefined &&
      sent?.text !== text &&
      // Not before the first file, and not when the part is gone.
      fileText(this.current, part, field) !== undefined
    );
  }

  /** The user is ready with this text. */
  commit(part: Part, field: TextField): void {
    this.save(draftKey(part, field));
  }

  /** Sends all typed text at once. The new ids are the last ones: a text waits for them. */
  flush(): void {
    const drafts = Object.entries(this.current.drafts);
    const isId = ([, { field }]: [string, Draft]): boolean => field === 'id';
    for (const [key] of [...drafts.filter((item) => !isId(item)), ...drafts.filter(isId)]) {
      this.save(key);
    }
  }

  private stopTimer(key: string): void {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
  }

  private save(key: string): void {
    this.stopTimer(key);
    const draft = this.current.drafts[key];
    if (!draft || !this.canSend(draft)) {
      return;
    }
    const { part, field, text, base } = draft;
    if (isRenaming(this.current, part)) {
      this.dispatch({ type: 'held', key });
      return;
    }
    const result = changeOf(this.current, part, field, text);
    if ('problem' in result) {
      this.dispatch({ type: 'refused', key, text: result.problem });
      return;
    }
    const request = ++this.lastRequest;
    this.dispatch({ type: 'sent', key, request });
    this.post({ type: 'apply', request, operation: operationOf(part, result.change), base });
  }

  /** The text of the user replaces the one of the file. */
  keepMine(part: Part): void {
    this.dispatch({ type: 'keepMine', part });
    this.flush();
  }

  useFile(part: Part): void {
    this.dispatch({ type: 'useFile', part });
  }

  // ----- changes -----

  apply(operation: WorkflowOperation, more: { focus?: string; lost?: Part } = {}): void {
    this.flush();
    const request = ++this.lastRequest;
    const base = baseOf(this.current, operation);
    this.dispatch({ type: 'operation', request, operation, ...more });
    this.post({ type: 'apply', request, operation, ...(base === undefined ? {} : { base }) });
  }

  createWorkflow(title: string): void {
    const { creating, file } = this.current;
    const ids = (file?.workflows ?? []).map(({ id }) => id);
    this.apply({
      op: 'addWorkflow',
      workflow: {
        id: freeId(title, ids, 'workflow'),
        title,
        steps: creating?.step ? [creating.step] : [],
      },
    });
  }

  addNewStep(kind: StepKind): void {
    const workflow = selectedWorkflow(this.current);
    if (workflow) {
      this.apply({
        op: 'addStep',
        workflow: workflow.id,
        step: newStep(
          kind,
          workflow.steps.map(({ id }) => id),
        ),
      });
    }
  }

  /** A request of the client becomes the last step of a workflow, or the first one of a new workflow. */
  addRequest(workflow: string | undefined, step: Extract<WorkflowStep, { type: 'request' }>): void {
    if (isTooLarge(step.request)) {
      this.notice(TOO_LARGE);
      return;
    }
    if (workflow === undefined) {
      this.dispatch({ type: 'creating', step });
      return;
    }
    this.select(workflow);
    const ids = (workflowOf(this.current, workflow)?.steps ?? []).map(({ id }) => id);
    this.apply({ op: 'addStep', workflow, step: { ...step, id: freeId(step.id, ids, 'step') } });
  }

  /** Somebody else deleted this step. It comes back, or into the selected workflow. */
  addAgain(part: Part): void {
    const drafts = draftsOf(this.current, part);
    const step = drafts.at(-1)?.step;
    const workflow = workflowOf(this.current, part.workflow) ?? selectedWorkflow(this.current);
    if (!step || !workflow) {
      return;
    }
    const textOf = (field: TextField): string | undefined =>
      drafts.find((draft) => draft.field === field)?.text;
    const [text, title, description] = [textOf('text'), textOf('title'), textOf('description')];
    const ids = workflow.steps.map(({ id }) => id);
    const typed = {
      id: freeId(step.id, ids, 'step'),
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
    };
    this.apply(
      {
        op: 'addStep',
        workflow: workflow.id,
        step:
          step.type === 'request'
            ? { ...step, ...typed, request: text ?? step.request }
            : { ...step, ...typed, script: text ?? step.script },
      },
      { lost: part },
    );
  }

  /** "by" is -1 or 1. "from" is the part of the step that has the focus. */
  move(id: string, by: number, from: string): void {
    const workflow = selectedWorkflow(this.current);
    const to = (workflow?.steps.findIndex((step) => step.id === id) ?? -1) + by;
    if (workflow && to >= 0 && to < workflow.steps.length) {
      this.apply({ op: 'moveStep', workflow: workflow.id, id, to }, { focus: stepFocus(id, from) });
    }
  }

  // ----- what is open -----

  select(workflow: string): void {
    if (workflow !== this.current.selected || this.current.creating) {
      this.flush();
      this.dispatch({ type: 'selected', workflow });
      this.selectAtExtension();
    }
  }

  openStep(step: string | undefined): void {
    this.flush();
    this.dispatch({ type: 'opened', step });
  }

  openLinked(index: number, name: string): void {
    this.post({ type: 'openLinked', index, name });
  }

  goTo(step: string, line: number): void {
    if (this.current.openStep !== step) {
      this.flush();
    }
    this.dispatch({ type: 'goTo', step, line });
  }

  notice(text: Text): void {
    this.dispatch({ type: 'notice', isError: true, text });
  }

  // ----- runs -----

  run(options: { upTo?: string | undefined; allowEmpty?: boolean } = {}): void {
    const { selected, running, wish } = this.current;
    if (selected === undefined || running || wish || blockedReason(this.current)) {
      return;
    }
    const { upTo, allowEmpty = false } = options;
    this.flush();
    this.dispatch({
      type: 'wish',
      wish: { workflow: selected, allowEmpty, ...(upTo === undefined ? {} : { upTo }) },
    });
    this.goOn();
  }

  cancel(): void {
    this.post({ type: 'cancel' });
  }

  private goOn(): void {
    const next = nextRun(this.current);
    if (next === undefined || next === 'wait') {
      return;
    }
    if ('stop' in next) {
      this.dispatch({ type: 'stopped', stop: next.stop });
    } else {
      this.dispatch({ type: 'started' });
      this.post({ type: 'run', ...next.start });
    }
  }
}
