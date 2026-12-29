// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import type { ComponentProps, Ref } from 'react';
import { useImperativeHandle, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({ secondary, ...props }: ComponentProps<'button'> & { secondary?: boolean }) => (
    <button data-secondary={secondary} {...props} />
  ),
}));

const goneTo = vi.hoisted(() => [] as number[]);
interface FakeProps {
  text: string;
  language: string;
  label: string;
  readOnly?: boolean;
  names?: { steps: string[]; values: string[]; secrets: string[] };
  problems?: { line: number; message: string }[];
  onChange?: (text: string) => void;
  onSubmit?: () => void;
  ref?: Ref<unknown>;
}
// CodeMirror needs a real layout. Its own logic is in CodeEditor.test.tsx.
vi.mock('../../src/webview/shared/CodeEditor', () => ({
  CodeEditor: (props: FakeProps) => {
    const box = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(props.ref, () => ({
      replaceAll: (text: string) => {
        if (box.current) {
          box.current.value = text;
        }
      },
      focus: () => box.current?.focus(),
      goToLine: (line: number) => goneTo.push(line),
    }));
    return (
      <textarea
        ref={box}
        aria-label={props.label}
        data-language={props.language}
        data-names={JSON.stringify(props.names)}
        data-problems={JSON.stringify(props.problems)}
        defaultValue={props.text}
        readOnly={props.readOnly}
        onChange={(event) => props.onChange?.(event.target.value)}
      />
    );
  },
}));

import { API_STRINGS, type ApiFromWebview, isApiMessage } from '../../src/api/protocol';
import {
  isWorkflowsMessage,
  WORKFLOW_STRINGS,
  type WorkflowsFromWebview,
  type WorkflowsToWebview,
} from '../../src/workflows/protocol';
import type { RunLine } from '../../src/workflows/runData';
import type { Workflow } from '../../src/workflows/types';
import { App, type PageState } from '../../src/webview/api/App';
import { WORKFLOW_DELAY_MS } from '../../src/webview/api/workflows/workflowController';
import { WorkflowsApp, type WorkflowsPage } from '../../src/webview/api/workflows/WorkflowsApp';

type Message<T extends WorkflowsToWebview['type']> = Extract<WorkflowsToWebview, { type: T }>;
type Sent<T extends WorkflowsFromWebview['type']> = WorkflowsFromWebview & { type: T };

const BUY: Workflow = {
  id: 'buy',
  title: 'Buy a product',
  description: 'Only the **test shop**. <b>raw</b>',
  fields: [
    { name: 'user', type: 'text' },
    { name: 'password', type: 'secret' },
    { name: 'API_KEY', type: 'env' },
    { name: 'clip', type: 'upload' },
  ],
  steps: [
    { id: 'login', type: 'request', title: 'Log in', request: 'POST /login' },
    { id: 'pick', type: 'script', language: 'typescript', title: 'Pick', script: 'return 1' },
    { id: 'check', type: 'script', language: 'python', script: 'pass' },
  ],
};
const OTHER: Workflow = { id: 'other', title: 'Cancel an order', steps: [] };

const fileOf = (
  workflows: Workflow[] = [BUY, OTHER],
  more: Partial<Message<'file'>> = {},
): Message<'file'> => ({
  type: 'file',
  name: 'shop.http-workflows',
  workflows,
  approvals: Object.fromEntries(workflows.map(({ id }) => [id, 'approved'])),
  revisions: Object.fromEntries(
    workflows.map(({ id, steps }) => [
      id,
      {
        workflow: 'w-' + id,
        steps: Object.fromEntries(steps.map((step) => [step.id, 's-' + step.id])),
      },
    ]),
  ),
  server: 'https://${HOST:dotenv}/v2',
  trusted: true,
  ...more,
});
const fields = (more: Partial<Message<'fields'>> = {}): Message<'fields'> => ({
  type: 'fields',
  workflow: 'buy',
  fields: [
    {
      name: 'user',
      type: 'text',
      value: '',
      fixed: false,
      status: 'empty',
      description: 'Test user',
    },
    {
      name: 'password',
      type: 'secret',
      value: '',
      fixed: false,
      status: 'empty',
      sameSecret: 'shop.yaml',
    },
  ],
  problems: [],
  ...more,
});
const runId = (index: number): string =>
  String(1000 + index) + '-00000000-0000-4000-8000-000000000000';
const line = (index: number, more: Partial<RunLine> = {}): RunLine => ({
  id: runId(index),
  workflow: 'buy',
  at: Date.now() - 1000,
  durationMs: 131,
  state: 'passed',
  ...more,
});
const RUN: Message<'run'> = {
  type: 'run',
  line: line(2, { state: 'failed', failedStep: 1 }),
  workflow: BUY,
  steps: [
    {
      id: 'login',
      state: 'passed',
      at: 1,
      durationMs: 88,
      debug: [],
      log: [],
      request: 'POST https://shop.example/login',
      status: 200,
      head: 'HTTP/1.1 200 OK\r\nContent-Type: application/json',
      body: {
        kind: 'json',
        pretty: '{\n  "token": "x"\n}',
        raw: '{"token":"x"}',
        cut: false,
        size: 13,
      },
      bodyEnding: '.json',
    },
    {
      id: 'pick',
      state: 'failed',
      at: 2,
      durationMs: 31,
      debug: [{ name: 'price', value: 12.5 }],
      log: ['hello'],
      requests: [
        { method: 'GET', url: 'https://shop.example/products', status: 200, durationMs: 9 },
      ],
      error: { message: 'The cart is empty.', line: 6 },
    },
  ],
};

let sent: WorkflowsFromWebview[];
let client: ApiFromWebview[];
let states: (WorkflowsPage | PageState)[];

function post(...messages: WorkflowsToWebview[]): void {
  act(() => {
    for (const data of messages) {
      window.dispatchEvent(new MessageEvent('message', { data }));
    }
  });
}
/** The own editor. */
function open(...messages: WorkflowsToWebview[]): void {
  render(
    <WorkflowsApp
      api={{
        postMessage: (message) => {
          expect(isWorkflowsMessage(message)).toBe(true);
          sent.push(message);
        },
        getState: () => states.at(-1) as WorkflowsPage | undefined,
        setState: (state) => states.push(state),
      }}
    />,
  );
  post(...messages);
}
const openBuy = (...more: WorkflowsToWebview[]): void => {
  open(fileOf(), fields(), ...more);
};

function openClient(): void {
  render(
    <App
      api={{
        postMessage: (message) => {
          expect(isApiMessage(message)).toBe(true);
          client.push(message);
          if (message.type === 'workflows') {
            sent.push(message.message);
          }
        },
        getState: () => states.at(-1) as PageState | undefined,
        setState: (state) => states.push(state),
      }}
    />,
  );
  act(() => {
    for (const data of [
      {
        type: 'api',
        info: {
          title: 'Shop API',
          version: '1',
          spec: 'OpenAPI 3.1',
          servers: [{ url: 'https://shop.example' }],
          endpoints: [
            {
              id: 'GET /a',
              method: 'GET',
              path: '/a',
              title: 'List all',
              tags: [],
              deprecated: false,
            },
          ],
          problems: [],
        },
        server: 'https://shop.example',
        trusted: true,
        remote: false,
        copyFormat: 'curl',
        environments: { names: [] },
      },
      { type: 'draft', text: 'GET /a', endpointId: 'GET /a' },
    ]) {
      window.dispatchEvent(new MessageEvent('message', { data }));
    }
  });
}
const postClient = (...messages: WorkflowsToWebview[]): void => {
  act(() => {
    for (const message of messages) {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'workflows', message } }));
    }
  });
};

const all = <T extends WorkflowsFromWebview['type']>(type: T): Sent<T>[] =>
  sent.filter((message): message is Sent<T> => message.type === type);
const last = <T extends WorkflowsFromWebview['type']>(type: T): Sent<T> => {
  const message = all(type).at(-1);
  if (!message) {
    throw new Error('No message ' + type);
  }
  return message;
};
const answer = (more: Partial<Message<'applied'>> = {}): void => {
  post({ type: 'applied', request: last('apply').request, ...more });
};
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name });
const card = (name: string): HTMLElement =>
  within(screen.getByRole('list', { name: 'Steps' })).getByRole('button', {
    name: new RegExp('^\\d+ ' + name),
  });
const box = (name: string): HTMLTextAreaElement => screen.getByRole('textbox', { name });
const describedBy = (element: HTMLElement) =>
  document.getElementById(element.getAttribute('aria-describedby') ?? '')?.textContent;
const runPane = () => within(screen.getByRole('region', { name: 'Run' }));

beforeEach(() => {
  sent = [];
  client = [];
  states = [];
  goneTo.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('list', () => {
  it('without a file, has a short text and New Workflow', async () => {
    open({ type: 'none' });
    expect(screen.getByText(/no workflows/i)).toBeTruthy();
    await userEvent.click(button('New Workflow'));
    expect(document.activeElement).toBe(box('Title'));
    await userEvent.keyboard('Buy a product{Enter}');
    expect(last('apply').operation).toEqual({
      op: 'addWorkflow',
      workflow: { id: 'buy-a-product', title: 'Buy a product', steps: [] },
    });
  });

  it('shows the state, the number of steps and the last run', () => {
    open(fileOf([BUY, OTHER], { approvals: { buy: 'approved', other: 'changed' } }), {
      type: 'runs',
      lines: [line(1, { state: 'failed', failedStep: 1 })],
    });
    expect(button(/^Buy a product.*3 steps.*failed/i).getAttribute('aria-current')).toBe('true');
    // With a text, not only with a color.
    expect(button(/^Cancel an order.*Needs a review/)).toBeTruthy();
    expect(screen.getByText('Saved in shop.http-workflows')).toBeTruthy();
  });

  it('marks each workflow with a text that is not saved', async () => {
    openBuy();
    await userEvent.click(card('Pick'));
    fireEvent.change(box('Script'), { target: { value: 'mine' } });
    fireEvent.blur(window);
    expect(button(/^Buy a product/).textContent).not.toContain('Not saved');
    answer({ error: 'No.' });
    await userEvent.click(button(/^Cancel an order/));
    expect(button(/^Buy a product/).textContent).toContain('Not saved');
    expect(button(/^Cancel an order/).textContent).not.toContain('Not saved');
  });

  it('has the full text of a long title', () => {
    openBuy();
    expect(screen.getByRole('heading', { name: BUY.title }).title).toBe(BUY.title);
    expect(
      button(/^Buy a product/)
        .querySelector('.wf-row-title')
        ?.getAttribute('title'),
    ).toBe(BUY.title);
  });

  it('says that a workflow or its server is not reviewed yet', () => {
    open(fileOf(undefined, { approvals: { buy: 'changed', other: 'approved' } }));
    expect(
      screen.getByText(
        'This workflow or its server is not reviewed yet. Review it before it runs.',
      ),
    ).toBeTruthy();
  });

  it('selects another workflow, and asks for its review', async () => {
    open(fileOf(undefined, { approvals: { buy: 'approved', other: 'new' } }));
    await userEvent.click(button(/^Cancel an order/));
    expect(last('select').workflow).toBe('other');
    await userEvent.click(button('Review'));
    expect(last('review').workflow).toBe('other');
    expect(states.at(-1)).toMatchObject({ workflow: 'other' });
  });

  it('shows the description without raw HTML', () => {
    openBuy();
    expect(screen.getByText('test shop').tagName).toBe('STRONG');
    expect(document.querySelector('b')).toBeNull();
  });
});

describe('linked files', () => {
  const linked = (more: Partial<Message<'linked'>> = {}): Message<'linked'> => ({
    type: 'linked',
    files: [
      { name: 'shop.http-workflows', titles: ['Buy <b>two</b>', 'Send back'], more: 3 },
      { name: 'empty.http-workflows', titles: [], more: 0 },
    ],
    isVisibleToAgents: true,
    ...more,
  });
  const HEADING = 'Linked Files';
  const NOTE = 'Agents cannot see this file.';

  it('are an own group, and a click opens the file', async () => {
    openClient();
    await userEvent.click(button('Workflows'));
    postClient(fileOf(), linked());
    expect(screen.getByRole('heading', { name: HEADING })).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: HEADING })).getAllByRole('button');
    expect(rows.map(({ textContent }) => textContent)).toEqual([
      'Buy <b>two</b> · Send back · +3 shop.http-workflows',
      'empty.http-workflows',
    ]);
    rows[1]?.focus();
    await userEvent.keyboard('{Enter}');
    expect(all('openLinked')).toEqual([
      { type: 'openLinked', index: 1, name: 'empty.http-workflows' },
    ]);
    // The workflow that is open here stays open.
    expect(button(/^Buy a product/).getAttribute('aria-current')).toBe('true');
  });

  it('are there without a neighbor file, and when it is broken', () => {
    open({ type: 'none' }, linked());
    expect(screen.getByRole('heading', { name: HEADING })).toBeTruthy();
    post({ type: 'broken', reason: 'broken' });
    expect(screen.getByRole('heading', { name: HEADING })).toBeTruthy();
  });

  it('show nothing when there are none', () => {
    open(fileOf(), linked());
    post(linked({ files: [] }));
    expect(screen.queryByText(HEADING)).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('come with a note when agents cannot see the neighbor file', () => {
    open({ type: 'none' }, linked({ files: [], isVisibleToAgents: false }));
    expect(screen.queryByText(NOTE)).toBeNull();
    post(fileOf());
    expect(screen.getByText(NOTE)).toBeTruthy();
  });
});

describe('steps', () => {
  it('adds a step with the example of its language', async () => {
    openBuy();
    await userEvent.click(button('Add Step'));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Python Script' }));
    expect(last('apply').operation).toMatchObject({
      op: 'addStep',
      workflow: 'buy',
      step: { type: 'script', language: 'python' },
    });
    expect(JSON.stringify(last('apply').operation)).toContain('async def execute(ctx):');
  });

  it('opens with the keyboard, and shows the actions', async () => {
    openBuy();
    card('Pick').focus();
    await userEvent.keyboard('{Enter}');
    expect(card('Pick').getAttribute('aria-expanded')).toBe('true');
    expect(box('Script').value).toBe('return 1');
    expect(box('Script').dataset['language']).toBe('typescript');
    // The names for the completion: only earlier steps, secrets apart, and no files that only a step sends.
    expect(JSON.parse(box('Script').dataset['names'] ?? '')).toEqual({
      steps: ['login'],
      values: ['user'],
      secrets: ['password', 'API_KEY'],
    });
    await userEvent.click(button('Run to Here'));
    expect(last('run')).toMatchObject({ workflow: 'buy', upTo: 'pick' });
    await userEvent.click(button('Copy'));
    expect(last('apply')).toMatchObject({
      base: 'w-buy',
      operation: { op: 'copyStep', id: 'pick' },
    });
    await userEvent.click(button('Delete'));
    expect(last('apply')).toMatchObject({
      base: 's-pick',
      operation: { op: 'deleteStep', id: 'pick' },
    });
  });

  it('keeps the focus on a moved step and says the new place', async () => {
    openBuy();
    card('Log in').focus();
    await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(last('apply').operation).toEqual({
      op: 'moveStep',
      workflow: 'buy',
      id: 'login',
      to: 1,
    });
    const [login, pick, check] = BUY.steps;
    if (login && pick && check) {
      post(fileOf([{ ...BUY, steps: [pick, login, check] }, OTHER]));
    }
    answer();
    expect(document.activeElement).toBe(card('Log in'));
    expect(screen.getByRole('status', { name: 'Messages' }).textContent).toBe(
      '"Log in" is now step 2 of 3.',
    );
  });

  it('changes the details', async () => {
    openBuy();
    await userEvent.click(card('Log in'));
    await userEvent.click(button('Edit Details'));
    await userEvent.type(box('Expected status'), '200, 201');
    await userEvent.tab();
    expect(last('apply').operation).toMatchObject({ change: { expectStatus: [200, 201] } });
    await userEvent.type(box('Time limit in seconds'), '999');
    await userEvent.tab();
    expect(box('Time limit in seconds').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Write a number of seconds, at most 300.')).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Continue on Error' }));
    expect(last('apply').operation).toMatchObject({ change: { continueOnError: true } });
    await userEvent.clear(box('ID'));
    await userEvent.type(box('ID'), 'signIn{Enter}');
    expect(last('apply')).toMatchObject({ base: 'w-buy', operation: { change: { id: 'signIn' } } });
  });

  it.each([
    ['of a step', 'Edit Details', 'Log in'],
    ['of the workflow', 'Edit Title, ID and Description', undefined],
  ])('opens the details %s when a title or an ID has an error', async (_name, edit, step) => {
    openBuy();
    if (step !== undefined) {
      await userEvent.click(card(step));
    }
    await userEvent.click(button(edit));
    await userEvent.type(box('ID'), '-3{Enter}');
    const id = step === undefined ? 'buy-3' : 'login-3';
    await userEvent.click(button(edit));
    if (step === undefined) {
      answer({ error: 'No.' });
    }
    expect(box('ID').value).toBe(id);
    expect(box('ID').getAttribute('aria-invalid')).toBe('true');
    // It stays open while the user corrects the text.
    await userEvent.type(box('ID'), '{Backspace}{Backspace}4');
    expect(box('ID').value).toBe(id.slice(0, -2) + '4');
  });

  it('names the scripts that still use an old id', async () => {
    openBuy();
    await userEvent.click(card('Log in'));
    await userEvent.click(button('Edit Details'));
    await userEvent.type(box('ID'), '2{Enter}');
    answer({ scripts: ['pick'] });
    expect(screen.getByText(/still use the old ID "login"/)).toBeTruthy();
    await userEvent.click(button('pick'));
    expect(card('Pick').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('typed text', () => {
  it('goes out after 500 ms, and when the page is hidden', () => {
    openBuy();
    fireEvent.click(card('Pick'));
    vi.useFakeTimers();
    fireEvent.change(box('Script'), { target: { value: 'return 2' } });
    vi.advanceTimersByTime(WORKFLOW_DELAY_MS - 1);
    expect(all('apply')).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(last('apply')).toMatchObject({
      base: 's-pick',
      operation: { change: { script: 'return 2' } },
    });
    fireEvent.change(box('Script'), { target: { value: 'return 3' } });
    fireEvent.blur(window);
    expect(all('apply')).toHaveLength(2);
  });

  it('stays in a conflict, and the user chooses', async () => {
    openBuy();
    fireEvent.click(card('Pick'));
    fireEvent.change(box('Script'), { target: { value: 'mine' } });
    const theirs = structuredClone(BUY);
    theirs.steps[1] = { id: 'pick', type: 'script', language: 'typescript', script: 'theirs' };
    post(fileOf([theirs, OTHER]));
    expect(box('Script').value).toBe('mine');
    fireEvent.blur(window);
    answer({ error: 'changed', stale: true });
    expect(screen.getByRole('alert').textContent).toContain('Somebody else changed this step');
    expect(box('Script').value).toBe('mine');
    expect(box('Text of the File').value).toBe('theirs');
    await userEvent.click(button('Use the Text of the File'));
    expect(box('Script').value).toBe('theirs');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes a new text of the file when nothing was typed', () => {
    openBuy();
    fireEvent.click(card('Pick'));
    const next = structuredClone(BUY);
    next.steps[1] = { id: 'pick', type: 'script', language: 'typescript', script: 'new' };
    post(fileOf([next, OTHER]));
    expect(box('Script').value).toBe('new');
    expect(all('apply')).toHaveLength(0);
  });
});

/** "file" comes before "applied", like in the extension. */
function renameLogin(): void {
  const next = structuredClone(BUY);
  next.steps[0] = { id: 'signIn', type: 'request', title: 'Log in', request: 'POST /login' };
  post(fileOf([next, OTHER]));
}

describe('a new id with a slow save', () => {
  it('keeps the text, the focus and the open details', async () => {
    openBuy();
    await userEvent.click(card('Log in'));
    await userEvent.click(button('Edit Details'));
    await userEvent.clear(box('ID'));
    await userEvent.type(box('ID'), 'signIn{Enter}');
    await userEvent.type(box('Request'), 'A');
    const editor = box('Request');
    renameLogin();
    expect(box('Request')).toBe(editor);
    expect(document.activeElement).toBe(editor);
    await userEvent.keyboard('B');
    answer();
    await userEvent.keyboard('C');
    expect(editor.value).toBe('POST /loginABC');
    fireEvent.blur(window);
    expect(last('apply').operation).toMatchObject({
      id: 'signIn',
      change: { request: 'POST /loginABC' },
    });
  });

  it('keeps the focus in the field of the id: step', async () => {
    openBuy();
    await userEvent.click(card('Log in'));
    await userEvent.click(button('Edit Details'));
    await userEvent.clear(box('ID'));
    await userEvent.type(box('ID'), 'signIn{Enter}');
    renameLogin();
    answer();
    expect(document.activeElement).toBe(box('ID'));
    expect(box('ID').value).toBe('signIn');
  });

  it('keeps the focus in the field of the id: workflow', async () => {
    openBuy();
    await userEvent.click(button('Edit Title, ID and Description'));
    await userEvent.type(box('ID'), '-2{Enter}');
    post(fileOf([{ ...BUY, id: 'buy-2' }, OTHER]));
    answer();
    expect(document.activeElement).toBe(box('ID'));
    expect(box('ID').value).toBe('buy-2');
  });
});

describe('texts of a workflow that is gone', () => {
  it('can be copied, added to the selected workflow and discarded', async () => {
    openBuy();
    await userEvent.click(card('Pick'));
    await userEvent.type(box('Script'), ' + 1');
    await userEvent.click(button('Edit Title, ID and Description'));
    await userEvent.type(box('Title'), ' now');
    post(fileOf([OTHER]));
    const [step, workflow] = screen.getAllByRole('alert');
    if (!step || !workflow) {
      throw new Error('Two texts are expected.');
    }
    expect(step.textContent).toContain('return 1 + 1');
    expect(workflow.textContent).toContain('Buy a product now');
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await userEvent.click(within(workflow).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('Buy a product now');
    expect(within(workflow).queryByRole('button', { name: /^Add/ })).toBeNull();
    await userEvent.click(within(workflow).getByRole('button', { name: 'Discard' }));
    await userEvent.click(within(step).getByRole('button', { name: 'Add to This Workflow' }));
    expect(last('apply').operation).toMatchObject({
      op: 'addStep',
      workflow: 'other',
      step: { script: 'return 1 + 1' },
    });
    answer();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('texts that VS Code keeps for the tab', () => {
  it('has a typed text at once, and no value of a field', async () => {
    openBuy();
    await userEvent.type(screen.getByLabelText('password'), 'top-secret');
    await userEvent.type(box('user'), 'my-user');
    fireEvent.click(card('Pick'));
    fireEvent.change(box('Script'), { target: { value: 'mine' } });
    expect(states.at(-1)).toMatchObject({
      workflow: 'buy',
      step: 'pick',
      drafts: [{ text: 'mine', field: 'text' }],
    });
    expect(JSON.stringify(states)).not.toMatch(/top-secret|my-user/);
    // The page is gone without an event.
    cleanup();
    sent = [];
    openBuy();
    expect(box('Script').value).toBe('mine');
    expect(last('apply')).toMatchObject({ operation: { change: { script: 'mine' } } });
    const saved = structuredClone(BUY);
    saved.steps[1] = { id: 'pick', type: 'script', language: 'typescript', script: 'mine' };
    post(fileOf([saved, OTHER]));
    answer();
    expect((states.at(-1) as WorkflowsPage).drafts).toBeUndefined();
  });

  it('sends them in the client, also when the requests are open', async () => {
    openClient();
    await userEvent.click(button('Workflows'));
    postClient(fileOf());
    fireEvent.click(card('Pick'));
    fireEvent.change(box('Script'), { target: { value: 'mine' } });
    await userEvent.click(button('Requests'));
    expect(states.at(-1)).toMatchObject({ mode: 'requests', drafts: [{ text: 'mine' }] });
    cleanup();
    sent = [];
    openClient();
    postClient(fileOf());
    expect(last('apply')).toMatchObject({ operation: { change: { script: 'mine' } } });
  });

  it('says when a text is too big to keep', () => {
    openBuy();
    fireEvent.click(card('Pick'));
    fireEvent.change(box('Script'), { target: { value: 'x'.repeat(1_100_000) } });
    expect(screen.getByText(/Not all texts are saved yet/)).toBeTruthy();
    expect((states.at(-1) as WorkflowsPage).drafts).toBeUndefined();
  });
});

describe('focus', () => {
  const title = (name: string): HTMLElement => screen.getByRole('heading', { name });
  const conflict = async (): Promise<void> => {
    openBuy();
    await userEvent.click(card('Pick'));
    fireEvent.change(box('Script'), { target: { value: 'mine' } });
    fireEvent.blur(window);
    answer({ error: 'changed', stale: true });
  };

  it.each(['Keep My Text', 'Use the Text of the File'])('%s: the step', async (name) => {
    await conflict();
    await userEvent.click(button(name));
    expect(document.activeElement).toBe(card('Pick'));
  });

  it('Discard: the title', async () => {
    openBuy();
    await userEvent.click(card('Pick'));
    fireEvent.change(box('Script'), { target: { value: 'mine' } });
    post(fileOf([{ ...BUY, steps: BUY.steps.slice(0, 1) }, OTHER]));
    await userEvent.click(button('Discard'));
    expect(document.activeElement).toBe(title('Buy a product'));
  });

  it('delete of the last workflow: New Workflow', async () => {
    open(fileOf([BUY]), fields());
    await userEvent.click(button('Delete Workflow'));
    post(fileOf([]));
    answer();
    expect(document.activeElement).toBe(button('New Workflow'));
  });

  it('Cancel of the first new workflow: New Workflow', async () => {
    open({ type: 'none' });
    await userEvent.click(button('New Workflow'));
    await userEvent.click(button('Cancel'));
    expect(document.activeElement).toBe(button('New Workflow'));
  });

  it('gives a button of VS Code the focus when it is ready', async () => {
    open({ type: 'none' });
    fireEvent.click(button('New Workflow'));
    // A new <vscode-button> cannot have the focus before its first own update.
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementationOnce(() => undefined);
    fireEvent.click(button('Cancel'));
    await waitFor(() => {
      expect(document.activeElement).toBe(button('New Workflow'));
    });
  });

  it('Run Anyway: Run', async () => {
    openBuy();
    await userEvent.click(button('Run'));
    post({ type: 'emptyFields', names: ['user'] }, { type: 'idle' });
    await userEvent.click(button('Run Anyway'));
    post({ type: 'running', workflow: 'buy', steps: [], current: 'login' });
    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('close of a notice: the title', async () => {
    openBuy();
    await userEvent.click(button('Delete Workflow'));
    answer({ error: 'No.' });
    await userEvent.click(button('Close'));
    expect(document.activeElement).toBe(title('Buy a product'));
  });

  it('does not go to an old target later', async () => {
    openClient();
    await userEvent.click(button('Workflows'));
    postClient(fileOf(), RUN);
    goneTo.length = 0;
    await userEvent.click(runPane().getByRole('button', { name: 'Line 6' }));
    expect(goneTo).toEqual([6]);
    await userEvent.click(card('Pick'));
    await userEvent.click(card('Pick'));
    expect(goneTo).toEqual([6]);
    await userEvent.click(button('Delete Workflow'));
    postClient({ type: 'applied', request: last('apply').request, error: 'No.' });
    await userEvent.click(button('Close'));
    await userEvent.click(button('Requests'));
    await userEvent.click(button('Workflows'));
    expect(document.activeElement).toBe(button('Workflows'));
  });
});

describe('run', () => {
  it('shows the server as it is written', () => {
    openBuy();
    expect(screen.getByText('https://${HOST:dotenv}/v2')).toBeTruthy();
    post(fileOf(undefined, { server: undefined as unknown as string }));
    expect(screen.getByText('Not set', { selector: 'code' })).toBeTruthy();
  });

  it('runs, cancels, and is off for the other workflows', async () => {
    openBuy();
    await userEvent.click(button('Run'));
    expect(last('run')).toEqual({ type: 'run', workflow: 'buy', allowEmpty: false });
    post({ type: 'running', workflow: 'buy', steps: [], current: 'login' });
    expect(card('Log in').textContent).toContain('Running...');
    await userEvent.click(card('Log in'));
    const toHere = button('Run to Here');
    expect(toHere.getAttribute('aria-disabled')).toBe('true');
    expect(describedBy(toHere)).toBe('This workflow runs now. Wait for its end, or cancel it.');
    await userEvent.click(button('Cancel'));
    expect(all('cancel')).toHaveLength(1);
    await userEvent.click(button(/^Cancel an order/));
    const run = button('Run');
    expect(run.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(run.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe(
      '"Buy a product" runs now. Only one workflow can run at a time.',
    );
    await userEvent.click(run);
    expect(all('run')).toHaveLength(1);
  });

  it('shows the size of an upload', () => {
    const photo = { name: 'photo', type: 'upload', value: '', fixed: false, status: 'ok' } as const;
    open(fileOf(), fields({ fields: [{ ...photo, path: 'a.png', size: 2048 }] }));
    expect(screen.getByRole('group', { name: 'photo' }).textContent).toContain('2.0 KB');
  });

  it('says why Run to Here is off while another workflow runs', async () => {
    openBuy();
    await userEvent.click(card('Log in'));
    expect(button('Run to Here').getAttribute('aria-describedby')).toBeNull();
    post({ type: 'running', workflow: 'other', steps: [] });
    expect(describedBy(button('Run to Here'))).toBe(
      '"Cancel an order" runs now. Only one workflow can run at a time.',
    );
  });

  it('has the fields above the steps, marks empty ones and has Run Anyway', async () => {
    openBuy();
    const area = screen.getByRole('region', { name: 'Fields' });
    const steps = screen.getByRole('list', { name: 'Steps' });
    expect(area.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Test user')).toBeTruthy();
    await userEvent.click(button('Run'));
    post({ type: 'emptyFields', names: ['user', 'password'] }, { type: 'idle' });
    expect(document.activeElement).toBe(box('user'));
    expect(box('user').getAttribute('aria-invalid')).toBe('true');
    await userEvent.click(button('Run Anyway'));
    expect(last('run').allowEmpty).toBe(true);
  });

  it('never shows a secret, and can take the one of the OpenAPI file', async () => {
    openBuy();
    const secret = screen.getByLabelText<HTMLInputElement>('password');
    expect(secret.type).toBe('password');
    expect(secret.value).toBe('');
    await userEvent.click(button('Use Value from shop.yaml'));
    expect(last('useSecret').name).toBe('password');
  });

  it('shows problems at the fields and at the step, and does not run', async () => {
    openBuy(
      fields({
        problems: [{ message: 'No field' }, { step: 'login', line: 1, message: 'Bad name' }],
      }),
    );
    expect(
      within(screen.getByRole('region', { name: 'Fields' })).getByText('No field'),
    ).toBeTruthy();
    expect(card('Log in').textContent).toContain('1 problem');
    await userEvent.click(button('Run'));
    expect(all('run')).toHaveLength(0);
    await userEvent.click(card('Log in'));
    expect(screen.getByText('Line 1: Bad name')).toBeTruthy();
    expect(JSON.parse(box('Request').dataset['problems'] ?? '')).toEqual([
      { line: 1, message: 'Bad name' },
    ]);
  });
});

describe('run pane', () => {
  const openRun = (): void => {
    openBuy({ type: 'runs', lines: [RUN.line, line(1)] }, RUN);
  };

  it('has the older runs and their actions', async () => {
    openRun();
    const list = runPane().getByRole('combobox', { name: 'Runs' });
    expect(list.textContent).toContain('failed in step 2');
    await userEvent.selectOptions(list, runId(1));
    expect(last('openRun').id).toBe(runId(1));
    await userEvent.click(runPane().getByRole('button', { name: 'Save Run as JSON' }));
    expect(last('saveRun').id).toBe(runId(2));
    await userEvent.click(runPane().getByRole('button', { name: 'Delete Run' }));
    expect(last('deleteRun').id).toBe(runId(2));
    await userEvent.click(runPane().getByRole('button', { name: 'Clear Runs' }));
    expect(all('clearRuns')).toHaveLength(1);
  });

  it('names the agent that asked for a run', () => {
    openBuy({ type: 'runs', lines: [RUN.line, line(1, { agent: 'Claude Code' })] }, RUN);
    const [own, ofAgent] = runPane().getAllByRole('option');
    expect(own?.textContent).not.toContain('Claude Code');
    expect(ofAgent?.textContent).toMatch(/passed · Claude Code$/);
  });

  it('goes to a run that another page wants to show', () => {
    open(fileOf());
    const goTo = (workflow: string, id?: string): void => {
      act(() => {
        const data = { type: 'goToRun', workflow, ...(id === undefined ? {} : { id }) };
        window.dispatchEvent(new MessageEvent('message', { data }));
      });
    };
    goTo('buy', runId(2));
    expect(screen.getByRole('heading', { name: 'Buy a product' })).toBeTruthy();
    expect(last('select').workflow).toBe('buy');
    expect(last('openRun').id).toBe(runId(2));
    // Without a stored run, it only shows the workflow. An unknown workflow changes nothing.
    sent.length = 0;
    goTo('other');
    goTo('gone', runId(3));
    expect(last('select').workflow).toBe('other');
    expect(all('openRun')).toEqual([]);
  });

  it('shows the failed step with its line, debug data, log and requests', async () => {
    openRun();
    expect(runPane().getByText('The cart is empty.')).toBeTruthy();
    expect(runPane().getByText('price')).toBeTruthy();
    expect(runPane().getByText('12.5')).toBeTruthy();
    expect(runPane().getByText('hello')).toBeTruthy();
    expect(runPane().getByText('https://shop.example/products')).toBeTruthy();
    await userEvent.click(runPane().getByRole('button', { name: 'Line 6' }));
    expect(card('Pick').getAttribute('aria-expanded')).toBe('true');
    expect(goneTo).toEqual([6]);
  });

  it('has the response of a request step', async () => {
    openRun();
    await userEvent.click(runPane().getByRole('button', { name: /Log in/ }));
    expect(box('Response').value).toContain('"token": "x"');
    await userEvent.click(runPane().getByRole('button', { name: 'Open in Editor' }));
    expect(last('openResponse')).toMatchObject({ id: runId(2), step: 'login' });
    await userEvent.click(runPane().getByRole('button', { name: 'Save' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Body only/ }));
    expect(last('saveResponse')).toMatchObject({ step: 'login', choice: 'body' });
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await userEvent.click(runPane().getByRole('button', { name: 'Use This Result' }));
    await userEvent.click(screen.getByRole('menuitem', { name: '${steps.login.body.token}' }));
    expect(writeText).toHaveBeenCalledWith('${steps.login.body.token}');
  });

  it('has no actions for a run that is not stored', () => {
    openBuy({ ...RUN, line: { ...RUN.line, id: '' } });
    expect(runPane().getByText('The cart is empty.')).toBeTruthy();
    expect(runPane().queryByRole('button', { name: 'Save Run as JSON' })).toBeNull();
    expect(runPane().queryByRole('button', { name: 'Delete Run' })).toBeNull();
  });
});

describe('files that cannot be changed', () => {
  it('read-only: the reason, and the runs stay readable', async () => {
    openBuy(fileOf(undefined, { readOnly: 'typing' }), RUN);
    expect(screen.getAllByText(/The file has unsaved changes/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Add Step' })).toBeNull();
    await userEvent.click(card('Pick'));
    expect(box('Script').readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(runPane().getByText('The cart is empty.')).toBeTruthy();
    await userEvent.click(button('Open as JSON'));
    expect(all('openJson')).toHaveLength(1);
  });

  it('broken: the place of the error', async () => {
    open({ type: 'broken', reason: 'broken', problem: { message: 'No JSON', line: 4 } });
    expect(screen.getByText('Line 4: No JSON')).toBeTruthy();
    await userEvent.click(button('Open as JSON'));
    expect(all('openJson')).toHaveLength(1);
  });
});

describe('in the client', () => {
  it('asks for the workflows only when the user opens them', async () => {
    openClient();
    expect(sent).toEqual([]);
    expect(button('Requests').getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(button('Workflows'));
    expect(sent).toEqual([{ type: 'ready' }]);
    postClient(fileOf());
    expect(card('Log in')).toBeTruthy();
    expect(states.at(-1)).toMatchObject({ mode: 'workflows' });
    // The request keeps its text.
    await userEvent.click(button('Requests'));
    expect(box('Request').value).toBe('GET /a');
  });

  it('adds the request to a workflow and opens it', async () => {
    openClient();
    await userEvent.click(button('Add to Workflow'));
    expect(all('ready')).toHaveLength(1);
    postClient(fileOf());
    await userEvent.click(screen.getByRole('menuitem', { name: 'Buy a product' }));
    expect(last('apply').operation).toEqual({
      op: 'addStep',
      workflow: 'buy',
      step: { id: 'getA', type: 'request', title: 'List all', request: 'GET /a' },
    });
    expect(button('Workflows').getAttribute('aria-pressed')).toBe('true');
  });

  it('makes a new workflow of the request', async () => {
    openClient();
    await userEvent.click(button('Add to Workflow'));
    postClient({ type: 'none' });
    await userEvent.click(screen.getByRole('menuitem', { name: 'New Workflow...' }));
    await userEvent.type(box('Title'), 'Mine{Enter}');
    expect(last('apply').operation).toMatchObject({
      op: 'addWorkflow',
      workflow: { id: 'mine', steps: [{ request: 'GET /a' }] },
    });
  });
});

describe('texts', () => {
  it('has each text once', () => {
    expect(new Set(WORKFLOW_STRINGS).size).toBe(WORKFLOW_STRINGS.length);
  });

  it('gives the page all its texts', () => {
    const folder = 'src/webview/api/workflows/';
    const known: readonly string[] = [...API_STRINGS, ...WORKFLOW_STRINGS];
    const texts = readdirSync(folder)
      .filter((name) => /\.tsx?$/.test(name))
      .flatMap((name) => [
        ...readFileSync(folder + name, 'utf8').matchAll(/\bt\(\s*'((?:\\.|[^'\\])*)'/g),
      ])
      .map(([, text = '']) => text);
    expect(texts.length).toBeGreaterThan(20);
    expect(texts.filter((text) => !known.includes(text))).toEqual([]);
  });
});
