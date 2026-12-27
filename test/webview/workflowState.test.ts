// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isWorkflowsMessage,
  type StepRunView,
  type WorkflowsFromWebview,
  type WorkflowsToWebview,
} from '../../src/workflows/protocol';
import type { RunLine } from '../../src/workflows/runData';
import type { Workflow } from '../../src/workflows/types';
import { newStep, stepOfRequest } from '../../src/webview/api/workflows/newSteps';
import { resultPaths } from '../../src/webview/api/workflows/resultPaths';
import {
  WORKFLOW_DELAY_MS,
  WorkflowController,
} from '../../src/webview/api/workflows/workflowController';
import {
  blockedReason,
  changeOf,
  isStale,
  keptDrafts,
  lostDrafts,
  runStepOf,
  type SavedDraft,
  shownRun,
  shownText,
  startState,
  viewKey,
} from '../../src/webview/api/workflows/workflowState';

type Message<T extends WorkflowsToWebview['type']> = Extract<WorkflowsToWebview, { type: T }>;
type Sent<T extends WorkflowsFromWebview['type']> = WorkflowsFromWebview & { type: T };

const LOGIN = { workflow: 'buy', step: 'login' };
const PICK = { workflow: 'buy', step: 'pick' };

const buy = (login = 'POST /login', pick = 'return 1'): Workflow => ({
  id: 'buy',
  title: 'Buy a product',
  steps: [
    { id: 'login', type: 'request', title: 'Log in', request: login },
    { id: 'pick', type: 'script', language: 'typescript', script: pick },
  ],
});
const OTHER: Workflow = { id: 'other', title: 'Other', steps: [] };

/** The revisions are the content, so each change gives a new one. */
function fileOf(workflows: Workflow[], more: Partial<Message<'file'>> = {}): Message<'file'> {
  return {
    type: 'file',
    name: 'shop.http-workflows',
    workflows,
    approvals: Object.fromEntries(workflows.map(({ id }) => [id, 'approved'])),
    revisions: Object.fromEntries(
      workflows.map((workflow) => [
        workflow.id,
        {
          workflow: 'W' + JSON.stringify(workflow),
          steps: Object.fromEntries(workflow.steps.map((step) => [step.id, JSON.stringify(step)])),
        },
      ]),
    ),
    trusted: true,
    ...more,
  };
}
const A = '1000-00000000-0000-4000-8000-00000000000a';
const B = '1001-00000000-0000-4000-8000-00000000000b';
const line = (id: string, more: Partial<RunLine> = {}): RunLine => ({
  id,
  workflow: 'buy',
  at: 1000,
  durationMs: 5,
  state: 'passed',
  ...more,
});
const fields = (more: Partial<Message<'fields'>> = {}): Message<'fields'> => ({
  type: 'fields',
  workflow: 'buy',
  fields: [],
  problems: [],
  ...more,
});

let sent: WorkflowsFromWebview[];
let controller: WorkflowController;

const all = <T extends WorkflowsFromWebview['type']>(type: T): Sent<T>[] =>
  sent.filter((message): message is Sent<T> => message.type === type);
const last = <T extends WorkflowsFromWebview['type']>(type: T): Sent<T> => {
  const message = all(type).at(-1);
  if (!message) {
    throw new Error('No message ' + type);
  }
  return message;
};
const receive = (...messages: WorkflowsToWebview[]): void => {
  for (const message of messages) {
    controller.receive(message);
  }
};
const answer = (more: Partial<Message<'applied'>> = {}): void => {
  receive({ type: 'applied', request: last('apply').request, ...more });
};
const stepRevision = (workflow: Workflow, index: number): string =>
  JSON.stringify(workflow.steps[index]);
const wait = (ms = WORKFLOW_DELAY_MS): void => {
  vi.advanceTimersByTime(ms);
};
const state = () => controller.getState();

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  controller = new WorkflowController((message) => {
    expect(isWorkflowsMessage(message)).toBe(true);
    sent.push(message);
  });
  controller.open();
  receive(fileOf([buy(), OTHER]), fields());
});
afterEach(() => {
  vi.useRealTimers();
});

describe('start', () => {
  it('asks once, and selects the first workflow', () => {
    controller.open();
    expect(all('ready')).toHaveLength(1);
    expect(all('select')).toEqual([{ type: 'select', workflow: 'buy' }]);
    receive(fileOf([buy(), OTHER]));
    expect(all('select')).toHaveLength(1);
  });

  it('goes back to the workflow and the step of the last time', () => {
    controller = new WorkflowController((message) => sent.push(message), {
      workflow: 'buy',
      step: 'pick',
    });
    receive(fileOf([OTHER, buy()]));
    expect(state()).toMatchObject({ selected: 'buy', openStep: 'pick' });
    receive(fileOf([OTHER]));
    expect(state()).toMatchObject({ selected: 'other', openStep: undefined });
  });
});

describe('typed text', () => {
  it('goes out 500 ms after the last key, with the revision of the start', () => {
    controller.type(PICK, 'text', 'return 2');
    wait(300);
    controller.type(PICK, 'text', 'return 23');
    wait(499);
    expect(all('apply')).toHaveLength(0);
    wait(1);
    expect(last('apply')).toEqual({
      type: 'apply',
      request: 1,
      base: stepRevision(buy(), 1),
      operation: { op: 'updateStep', workflow: 'buy', id: 'pick', change: { script: 'return 23' } },
    });
    receive(fileOf([buy(undefined, 'return 23'), OTHER]));
    answer();
    expect(state().drafts).toEqual({});
  });

  it('is not replaced by a new state of the file', () => {
    controller.type(PICK, 'text', 'mine');
    receive(fileOf([buy(undefined, 'theirs'), OTHER]));
    expect(shownText(state(), PICK, 'text')).toBe('mine');
    wait();
    // The old revision: the extension sees that somebody else was faster.
    expect(last('apply').base).toBe(stepRevision(buy(), 1));
    answer({ error: 'changed', stale: true });
    expect(isStale(state(), PICK)).toBe(true);
    expect(shownText(state(), PICK, 'text')).toBe('mine');
    controller.type(PICK, 'text', 'mine 2');
    controller.flush();
    wait();
    expect(all('apply')).toHaveLength(1);
  });

  it('after a conflict, the user chooses the own text or the one of the file', () => {
    const theirs = buy(undefined, 'theirs');
    controller.type(PICK, 'text', 'mine');
    controller.flush();
    receive(fileOf([theirs, OTHER]));
    answer({ error: 'changed', stale: true });
    controller.keepMine(PICK);
    expect(last('apply')).toMatchObject({
      request: 2,
      base: stepRevision(theirs, 1),
      operation: { change: { script: 'mine' } },
    });
    answer({ error: 'changed', stale: true });
    controller.useFile(PICK);
    expect(shownText(state(), PICK, 'text')).toBe('theirs');
    expect(all('apply')).toHaveLength(2);
  });

  it('that comes while a change is on its way goes on from the new revision', () => {
    controller.type(PICK, 'text', 'one');
    controller.flush();
    controller.type(PICK, 'text', 'one two');
    const first = buy(undefined, 'one');
    receive(fileOf([first, OTHER]));
    answer();
    expect(shownText(state(), PICK, 'text')).toBe('one two');
    wait();
    expect(last('apply').base).toBe(stepRevision(first, 1));
    receive(fileOf([buy(undefined, 'one two'), OTHER]));
    answer();
    expect(state().drafts).toEqual({});
  });

  it('is a conflict when somebody else replaced the saved text at once', () => {
    controller.type(PICK, 'text', 'one');
    controller.flush();
    controller.type(PICK, 'text', 'one two');
    receive(fileOf([buy(undefined, 'theirs'), OTHER]));
    answer();
    expect(isStale(state(), PICK)).toBe(true);
  });

  it('stays after an error, and goes out again', () => {
    controller.type(PICK, 'text', 'one');
    controller.flush();
    answer({ error: 'The disk is full.' });
    expect(Object.values(state().drafts)[0]?.problem).toEqual({
      kind: 'error',
      text: ['The change is not saved: {0}', 'The disk is full.'],
    });
    controller.flush();
    expect(all('apply')).toHaveLength(1);
    controller.keepMine(PICK);
    expect(all('apply')).toHaveLength(2);
  });

  it('goes out before another step opens, and is not sent when nothing changed', () => {
    controller.openStep('login');
    controller.type(LOGIN, 'text', 'GET /');
    controller.openStep('pick');
    expect(all('apply')).toHaveLength(1);
    controller.type(PICK, 'text', 'return 12');
    controller.type(PICK, 'text', 'return 1');
    wait();
    expect(all('apply')).toHaveLength(1);
  });

  it('is kept when its step is deleted by somebody else', () => {
    controller.type(PICK, 'text', 'mine');
    receive(fileOf([{ ...buy(), steps: buy().steps.slice(0, 1) }, OTHER]));
    expect(lostDrafts(state()).map(({ text }) => text)).toEqual(['mine']);
    controller.addAgain(PICK);
    expect(last('apply').operation).toMatchObject({
      op: 'addStep',
      step: { id: 'pick', script: 'mine', language: 'typescript' },
    });
    receive(fileOf([buy(undefined, 'mine'), OTHER]));
    answer();
    expect(state()).toMatchObject({ drafts: {}, openStep: 'pick' });
  });

  it('over 200 KB is not sent', () => {
    controller.type(PICK, 'text', '€'.repeat(70_000));
    wait();
    expect(all('apply')).toHaveLength(0);
    expect(Object.values(state().drafts)[0]?.problem).toMatchObject({ kind: 'error' });
  });
});

describe('details', () => {
  it('renames a step only when the user is ready, and keeps it open', () => {
    controller.openStep('login');
    controller.type(LOGIN, 'id', 'signIn');
    wait();
    expect(all('apply')).toHaveLength(0);
    controller.commit(LOGIN, 'id');
    expect(last('apply')).toMatchObject({
      base: 'W' + JSON.stringify(buy()),
      operation: { op: 'updateStep', id: 'login', change: { id: 'signIn' } },
    });
    const renamed = buy();
    renamed.steps[0] = { ...renamed.steps[0], id: 'signIn' } as (typeof renamed.steps)[number];
    controller.type(LOGIN, 'title', 'Sign in');
    receive(fileOf([renamed, OTHER]));
    expect(state().openStep).toBe('signIn');
    answer({ scripts: ['pick'] });
    expect(state().notice).toMatchObject({ steps: ['pick'] });
    // The title that was typed in the meantime belongs to the new id.
    expect(shownText(state(), { workflow: 'buy', step: 'signIn' }, 'title')).toBe('Sign in');
  });

  it('keeps a renamed workflow selected', () => {
    controller.select('other');
    controller.type({ workflow: 'other' }, 'id', 'new-id');
    controller.commit({ workflow: 'other' }, 'id');
    receive(fileOf([buy(), { ...OTHER, id: 'new-id' }]));
    expect(state().selected).toBe('new-id');
    answer();
    expect(state()).toMatchObject({ selected: 'new-id', drafts: {} });
  });

  it.each([
    [LOGIN, 'expectStatus', '200, 201', { expectStatus: [200, 201] }],
    [LOGIN, 'expectStatus', '', { expectStatus: [] }],
    [LOGIN, 'timeout', '1.5', { timeoutMs: 1500 }],
    [LOGIN, 'timeout', '', { timeoutMs: null }],
    [LOGIN, 'title', ' ', { title: '' }],
    [{ workflow: 'buy' }, 'id', 'buy-2', { id: 'buy-2' }],
  ] as const)('%j %s: "%s"', (part, field, text, change) => {
    expect(changeOf(state(), part, field, text)).toEqual({ change });
  });

  it.each([
    [LOGIN, 'expectStatus', '20'],
    [LOGIN, 'timeout', '301'],
    [LOGIN, 'timeout', 'x'],
    [LOGIN, 'id', '1a'],
    [LOGIN, 'id', 'pick'],
    [{ workflow: 'buy' }, 'id', 'Buy'],
    [{ workflow: 'buy' }, 'title', ' '],
  ] as const)('%j %s: "%s" is wrong', (part, field, text) => {
    expect(changeOf(state(), part, field, text)).toHaveProperty('problem');
  });
});

/** The first step of "buy" with a new id. */
function renamed(id: string, login?: string): Workflow {
  const workflow = buy(login);
  return { ...workflow, steps: workflow.steps.map((s, i) => (i === 0 ? { ...s, id } : s)) };
}
const SIGN_IN = { workflow: 'buy', step: 'signIn' };

describe('a new id on its way', () => {
  it('takes the typed text with it, and sends it after the answer', () => {
    controller.openStep('login');
    controller.type(LOGIN, 'id', 'signIn');
    controller.commit(LOGIN, 'id');
    controller.type(LOGIN, 'text', 'GET /new');
    wait();
    // The old id would be an error, because the file has the new one then.
    expect(all('apply')).toHaveLength(1);
    receive(fileOf([renamed('signIn'), OTHER]));
    expect(shownText(state(), SIGN_IN, 'text')).toBe('GET /new');
    expect(shownText(state(), LOGIN, 'text')).toBe('');
    controller.type(SIGN_IN, 'text', 'GET /newer');
    answer({ scripts: ['pick'] });
    expect(state().notice?.text[1]).toBe('login');
    wait();
    expect(all('apply')).toHaveLength(2);
    expect(last('apply')).toMatchObject({
      base: stepRevision(renamed('signIn'), 0),
      operation: { id: 'signIn', change: { request: 'GET /newer' } },
    });
    receive(fileOf([renamed('signIn', 'GET /newer'), OTHER]));
    answer();
    expect(state().drafts).toEqual({});
  });

  it('sends the text under the old id when the new id is refused', () => {
    controller.type(LOGIN, 'id', 'signIn');
    controller.commit(LOGIN, 'id');
    controller.type(LOGIN, 'text', 'GET /new');
    wait();
    answer({ error: 'The disk is full.' });
    expect(last('apply').operation).toMatchObject({ id: 'login', change: { request: 'GET /new' } });
  });

  it('keeps an id that the user typed in the meantime', () => {
    controller.type(LOGIN, 'id', 'signIn');
    controller.commit(LOGIN, 'id');
    controller.type(LOGIN, 'id', 'signIn2');
    controller.commit(LOGIN, 'id');
    receive(fileOf([renamed('signIn'), OTHER]));
    answer();
    expect(last('apply').operation).toMatchObject({ id: 'signIn', change: { id: 'signIn2' } });
  });

  it('does not hide that somebody else changed the text', () => {
    controller.type(LOGIN, 'text', 'mine');
    receive(fileOf([buy('theirs'), OTHER]));
    controller.type(LOGIN, 'id', 'signIn');
    controller.commit(LOGIN, 'id');
    receive(fileOf([renamed('signIn', 'theirs'), OTHER]));
    answer();
    wait();
    expect(last('apply')).toMatchObject({
      base: stepRevision(buy(), 0),
      operation: { change: { request: 'mine' } },
    });
  });

  it('keeps the key of the view, and a new part with the old id gets another one', () => {
    const before = viewKey(state(), LOGIN);
    controller.type(LOGIN, 'id', 'signIn');
    controller.commit(LOGIN, 'id');
    receive(fileOf([renamed('signIn'), OTHER]));
    answer();
    expect(viewKey(state(), SIGN_IN)).toBe(before);
    expect(viewKey(state(), LOGIN)).not.toBe(before);
    controller.type({ workflow: 'buy' }, 'id', 'buy-2');
    controller.commit({ workflow: 'buy' }, 'id');
    receive(fileOf([{ ...renamed('signIn'), id: 'buy-2' }, OTHER]));
    answer();
    expect(viewKey(state(), { workflow: 'buy-2' })).toBe('buy');
    expect(viewKey(state(), { workflow: 'buy-2', step: 'signIn' })).toBe(before);
  });
});

describe('texts of parts that are gone', () => {
  it('are listed for all workflows, also the title and the description', () => {
    controller.type(PICK, 'text', 'mine');
    controller.type(PICK, 'timeout', '5');
    controller.type({ workflow: 'buy' }, 'title', 'My title');
    controller.type({ workflow: 'buy' }, 'description', 'My description');
    receive(fileOf([{ ...buy(), id: 'purchase' }, OTHER]));
    controller.select('other');
    expect(lostDrafts(state()).map(({ text }) => text)).toEqual([
      'mine',
      'My title',
      'My description',
    ]);
    wait();
    expect(all('apply')).toHaveLength(0);
    controller.useFile({ workflow: 'buy' });
    expect(lostDrafts(state())).toHaveLength(1);
    controller.addAgain(PICK);
    expect(last('apply').operation).toMatchObject({
      op: 'addStep',
      workflow: 'other',
      step: { id: 'pick', script: 'mine' },
    });
    const { steps } = buy(undefined, 'mine');
    receive(fileOf([buy(), { ...OTHER, steps: steps.slice(1) }]));
    answer();
    expect(state()).toMatchObject({ drafts: {}, openStep: 'pick' });
  });

  it('are listed when the whole file is gone', () => {
    controller.type(PICK, 'description', 'mine');
    receive({ type: 'none' });
    expect(lostDrafts(state())).toHaveLength(1);
  });

  it('come back into the step with all their fields', () => {
    controller.type(PICK, 'title', 'My pick');
    controller.type(PICK, 'description', 'Text');
    receive(fileOf([{ ...buy(), steps: buy().steps.slice(0, 1) }, OTHER]));
    controller.addAgain(PICK);
    expect(last('apply').operation).toMatchObject({
      step: { id: 'pick', title: 'My pick', description: 'Text', script: 'return 1' },
    });
  });

  it('stop a run of their workflow', () => {
    controller.type(PICK, 'text', 'mine');
    receive(fileOf([{ ...buy(), steps: buy().steps.slice(0, 1) }, OTHER]));
    controller.run();
    expect(all('run')).toHaveLength(0);
    expect(state()).toMatchObject({ wish: undefined, notice: { isError: true } });
  });
});

describe('texts that VS Code keeps', () => {
  let kept: SavedDraft[] | undefined;
  /** The page as VS Code makes it again. */
  const again = (): void => {
    sent = [];
    controller = new WorkflowController(
      (message) => sent.push(message),
      { workflow: 'buy', step: 'pick', drafts: kept },
      (drafts) => {
        kept = drafts;
      },
    );
    controller.open();
  };
  beforeEach(() => {
    kept = undefined;
    again();
    receive(fileOf([buy(), OTHER]));
  });

  it('are written at each key, and removed when they are saved or discarded', () => {
    controller.type(PICK, 'text', 'm');
    controller.type(PICK, 'text', 'mi');
    expect(kept).toEqual([
      {
        part: PICK,
        field: 'text',
        text: 'mi',
        base: stepRevision(buy(), 1),
        step: buy().steps[1],
      },
    ]);
    wait();
    receive(fileOf([buy(undefined, 'mi'), OTHER]));
    answer();
    expect(kept).toBeUndefined();
    controller.type(PICK, 'text', 'min');
    controller.useFile(PICK);
    expect(kept).toBeUndefined();
  });

  it('go out after the first file', () => {
    controller.type(PICK, 'text', 'mine');
    again();
    controller.flush();
    expect(all('apply')).toHaveLength(0);
    receive(fileOf([buy(), OTHER]));
    expect(shownText(state(), PICK, 'text')).toBe('mine');
    expect(last('apply')).toMatchObject({ base: stepRevision(buy(), 1) });
  });

  it('do not replace a newer text of the file without a question', () => {
    controller.type(PICK, 'text', 'mine');
    again();
    receive(fileOf([buy(undefined, 'theirs'), OTHER]));
    expect(last('apply').base).toBe(stepRevision(buy(), 1));
    answer({ error: 'changed', stale: true });
    expect(isStale(state(), PICK)).toBe(true);
    again();
    receive(fileOf([buy(undefined, 'theirs'), OTHER]));
    expect(last('apply').base).toBe(stepRevision(buy(), 1));
    expect(shownText(state(), PICK, 'text')).toBe('mine');
  });

  it('are no conflict with the own text that came into the file without an answer', () => {
    controller.type(PICK, 'text', 'one');
    controller.flush();
    again();
    receive(fileOf([buy(undefined, 'one'), OTHER]));
    expect(state().drafts).toEqual({});
    expect(kept).toBeUndefined();
    controller.type(PICK, 'text', 'two');
    controller.flush();
    controller.type(PICK, 'text', 'two three');
    again();
    receive(fileOf([buy(undefined, 'two'), OTHER]));
    expect(last('apply')).toMatchObject({
      base: stepRevision(buy(undefined, 'two'), 1),
      operation: { change: { script: 'two three' } },
    });
  });

  it('go to the new id that came into the file without an answer', () => {
    controller.type(LOGIN, 'id', 'signIn');
    controller.commit(LOGIN, 'id');
    controller.type(LOGIN, 'text', 'GET /new');
    again();
    receive(fileOf([renamed('signIn'), OTHER]));
    expect(lostDrafts(state())).toEqual([]);
    expect(last('apply').operation).toMatchObject({
      id: 'signIn',
      change: { request: 'GET /new' },
    });
  });

  it('have at most 1 MB: the newest ones', () => {
    const { steps } = buy();
    const many = Array.from(
      { length: 8 },
      (_, i) => ({ ...steps[1], id: 's' + String(i) }) as never,
    );
    receive(fileOf([{ ...buy(), steps: many }]));
    for (let i = 0; i < 8; i++) {
      controller.type(
        { workflow: 'buy', step: 's' + String(i) },
        'text',
        'é'.repeat(80_000) + String(i),
      );
    }
    controller.type({ workflow: 'buy', step: 's0' }, 'text', 'é'.repeat(80_000) + 'new');
    expect(kept?.map(({ part }) => part.step)).toEqual(['s3', 's4', 's5', 's6', 's7', 's0']);
    expect(new TextEncoder().encode(JSON.stringify(kept)).length).toBeLessThan(1_001_000);
    expect(keptDrafts(state()).isComplete).toBe(false);
    expect(keptDrafts(startState()).isComplete).toBe(true);
  });
});

describe('steps', () => {
  it('opens a new step when it is in the file', () => {
    controller.addNewStep('python');
    expect(last('apply')).not.toHaveProperty('base');
    const step = newStep('python', []);
    receive(fileOf([{ ...buy(), steps: [...buy().steps, step] }, OTHER]));
    expect(state().openStep).toBeUndefined();
    answer();
    expect(state()).toMatchObject({ openStep: 'script', focus: { target: 'step:script:head' } });
  });

  it('says the new place after a move, and gives the focus back', () => {
    controller.move('login', -1, 'up');
    expect(all('apply')).toHaveLength(0);
    controller.move('login', 1, 'down');
    expect(last('apply').operation).toEqual({
      op: 'moveStep',
      workflow: 'buy',
      id: 'login',
      to: 1,
    });
    receive(fileOf([{ ...buy(), steps: buy().steps.toReversed() }, OTHER]));
    answer();
    expect(state().announcement?.text).toEqual(['"{0}" is now step {1} of {2}.', 'Log in', 2, 2]);
    expect(state().focus?.target).toBe('step:login:down');
  });

  it('keeps everything when the user does not want to delete', () => {
    controller.openStep('pick');
    controller.apply({ op: 'deleteStep', workflow: 'buy', id: 'pick' });
    expect(last('apply').base).toBe(stepRevision(buy(), 1));
    const before = state();
    answer({ cancelled: true });
    expect(state()).toEqual({ ...before, pending: {} });
  });

  it('says that somebody else changed it', () => {
    controller.move('login', 1, 'down');
    answer({ error: 'changed', stale: true });
    expect(state().notice?.isError).toBe(true);
  });

  it('selects a new workflow with the request of the client', () => {
    const step = stepOfRequest('GET /a');
    controller.addRequest(undefined, step);
    expect(state().creating).toEqual({ step });
    controller.createWorkflow('Buy');
    expect(last('apply').operation).toEqual({
      op: 'addWorkflow',
      workflow: { id: 'buy-2', title: 'Buy', steps: [step] },
    });
    receive(fileOf([buy(), OTHER, { id: 'buy-2', title: 'Buy', steps: [step] }]));
    answer();
    expect(state()).toMatchObject({ selected: 'buy-2', openStep: 'getA', creating: undefined });
    expect(last('select').workflow).toBe('buy-2');
  });
});

describe('runs', () => {
  it('waits until the typed text is saved', () => {
    controller.type(PICK, 'text', 'return 2');
    controller.run({ upTo: 'pick' });
    expect(all('apply')).toHaveLength(1);
    expect(all('run')).toHaveLength(0);
    receive(fileOf([buy(undefined, 'return 2'), OTHER]), fields());
    answer();
    expect(all('run')).toEqual([{ type: 'run', workflow: 'buy', upTo: 'pick', allowEmpty: false }]);
  });

  it('does not start with a text that is not saved, or with a problem', () => {
    controller.type(PICK, 'text', 'return 2');
    controller.run();
    answer({ error: 'changed', stale: true });
    expect(all('run')).toHaveLength(0);
    expect(state()).toMatchObject({ openStep: 'pick', notice: { isError: true }, wish: undefined });
    controller.useFile(PICK);
    receive(fields({ problems: [{ step: 'login', line: 1, message: 'Bad' }] }));
    controller.run();
    expect(all('run')).toHaveLength(0);
    expect(state()).toMatchObject({ openStep: 'login', focus: { target: 'step:login:head' } });
  });

  it('keeps the bodies that come only once', () => {
    const body = { kind: 'text', pretty: 'a', raw: 'a', cut: false, size: 1 } as const;
    const login: StepRunView = {
      id: 'login',
      state: 'passed',
      at: 1,
      durationMs: 2,
      debug: [],
      log: [],
      status: 200,
    };
    receive(
      { type: 'running', workflow: 'buy', steps: [], current: 'login' },
      { type: 'running', workflow: 'buy', steps: [{ ...login, body }], current: 'pick' },
      { type: 'running', workflow: 'buy', steps: [login], current: 'pick' },
    );
    expect(shownRun(state())?.steps[0]?.body).toEqual(body);
    expect(runStepOf(state())).toBe('pick');
    controller.select('other');
    expect(blockedReason(state())?.[1]).toBe('Buy a product');
    controller.run();
    expect(all('run')).toHaveLength(0);
    receive({ type: 'idle' });
    expect(blockedReason(state())).toBeUndefined();
  });

  it('opens the newest run once, and the next one after a delete', () => {
    receive({ type: 'runs', lines: [line(B), line(A)] });
    receive({ type: 'runs', lines: [line(B), line(A)] });
    expect(all('openRun')).toEqual([{ type: 'openRun', id: B }]);
    receive({ type: 'run', line: line(B), workflow: buy(), steps: [] });
    expect(shownRun(state())?.line?.id).toBe(B);
    receive({ type: 'runs', lines: [line(A)] });
    expect(shownRun(state())).toBeUndefined();
    expect(last('openRun').id).toBe(A);
  });

  it('keeps the shown run when the run of another workflow ends', () => {
    receive({ type: 'running', workflow: 'buy', steps: [], current: 'login' });
    controller.select('other');
    const own = { ...line(A), workflow: 'other' };
    receive(
      { type: 'runs', lines: [own] },
      { type: 'run', line: own, workflow: OTHER, steps: [] },
      { type: 'run', line: line(B, { at: 2000 }), workflow: buy(), steps: [] },
      { type: 'runs', lines: [line(B, { at: 2000 })] },
      { type: 'idle' },
    );
    expect(shownRun(state())?.line?.id).toBe(A);
    expect(state().lines).toEqual([own]);
    expect(state().lastRuns['buy']?.id).toBe(B);
    controller.select('buy');
    receive({ type: 'runs', lines: [line(B, { at: 2000 })] });
    expect(last('openRun').id).toBe(B);
  });

  it('opens the newest run after the way back, not the one that was shown before', () => {
    receive(
      { type: 'runs', lines: [line(A)] },
      { type: 'run', line: line(A), workflow: buy(), steps: [] },
      { type: 'running', workflow: 'buy', steps: [], current: 'login' },
    );
    controller.select('other');
    const newest = line(B, { at: 2000 });
    receive(
      { type: 'runs', lines: [] },
      { type: 'run', line: newest, workflow: buy(), steps: [] },
      { type: 'idle' },
    );
    controller.select('buy');
    receive({ type: 'runs', lines: [newest, line(A)] });
    expect(shownRun(state())).toBeUndefined();
    expect(last('openRun').id).toBe(B);
  });

  it('starts with the new id of its workflow', () => {
    controller.type({ workflow: 'buy' }, 'id', 'buy-2');
    controller.run();
    receive(fileOf([{ ...buy(), id: 'buy-2' }, OTHER]), fields({ workflow: 'buy-2' }));
    expect(all('run')).toHaveLength(0);
    answer();
    expect(all('run')).toEqual([{ type: 'run', workflow: 'buy-2', allowEmpty: false }]);
  });

  it.each([
    ['login', 'signIn'],
    ['pick', 'pick'],
  ])('starts with the new id of a step: to %s', (upTo, expected) => {
    controller.type(LOGIN, 'id', 'signIn');
    controller.run({ upTo });
    receive(fileOf([renamed('signIn'), OTHER]), fields());
    answer();
    expect(all('run')).toEqual([
      { type: 'run', workflow: 'buy', upTo: expected, allowEmpty: false },
    ]);
  });

  it('keeps a run that could not be stored', () => {
    receive(
      { type: 'run', line: line(''), workflow: buy(), steps: [] },
      { type: 'runs', lines: [] },
    );
    expect(shownRun(state())?.line?.id).toBe('');
  });

  it('shows the step that ended the run, not the skipped ones after it', () => {
    const steps = (state: 'failed' | 'cancelled'): StepRunView[] => [
      { id: 'login', state, at: 1, durationMs: 1, debug: [], log: [] },
      { id: 'pick', state: 'skipped', at: 1, durationMs: 0, debug: [], log: [] },
    ];
    receive({ type: 'run', line: line(A), workflow: buy(), steps: steps('cancelled') });
    expect(runStepOf(state())).toBe('login');
    receive({ type: 'run', line: line(B), workflow: buy(), steps: steps('failed') });
    expect(runStepOf(state())).toBe('login');
  });

  it('marks the first empty field', () => {
    controller.run({ upTo: 'login' });
    receive({ type: 'emptyFields', names: ['user', 'password'] }, { type: 'idle' });
    expect(state()).toMatchObject({
      emptyFields: { names: ['user', 'password'], upTo: 'login' },
      focus: { target: 'field:user' },
    });
  });

  it('keeps the empty fields of the workflow that should run', () => {
    controller.run({ upTo: 'login' });
    controller.select('other');
    receive({ type: 'emptyFields', names: ['user'] }, { type: 'idle' });
    expect(state()).toMatchObject({
      selected: 'other',
      emptyFields: { workflow: 'buy', names: ['user'], upTo: 'login' },
    });
    expect(state().focus).toBeUndefined();
  });
});

describe('locked files', () => {
  it.each([{ readOnly: 'typing' }, { trusted: false }] as const)('%j', (more) => {
    receive(fileOf([buy()], more));
    expect(blockedReason(state())).toBeDefined();
    controller.run();
    expect(all('run')).toHaveLength(0);
  });
});

describe('small parts', () => {
  it('makes a step of a request', () => {
    expect(
      stepOfRequest('POST https://a.example/v2/carts/${cartId}/items?x=1\nA: b', 'Add'),
    ).toEqual({
      id: 'postItems',
      type: 'request',
      title: 'Add',
      request: 'POST https://a.example/v2/carts/${cartId}/items?x=1\nA: b',
    });
    expect(stepOfRequest('').id).toBe('step');
  });

  it('lists the values that later steps can use', () => {
    const base: StepRunView = {
      id: 'login',
      state: 'passed',
      at: 1,
      durationMs: 1,
      debug: [],
      log: [],
    };
    const raw = '{"token":"x","items":[{"id":1},{"id":2}],"a.b":1}';
    expect(
      resultPaths({
        ...base,
        status: 200,
        body: { kind: 'json', raw, pretty: raw, cut: false, size: 1 },
      }),
    ).toEqual([
      'steps.login.body',
      'steps.login.body.token',
      'steps.login.body.items',
      'steps.login.body.items.0',
      'steps.login.body.items.0.id',
      'steps.login.status',
    ]);
    expect(resultPaths({ ...base, result: 5 })).toEqual(['steps.login']);
    expect(resultPaths(base)).toEqual([]);
  });
});
