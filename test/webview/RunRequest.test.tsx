// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The page of a run that an agent asks for, as the user sees and uses it.

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MouseEvent, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: (props: {
    children?: ReactNode;
    onClick?: (event: MouseEvent) => void;
    disabled?: boolean;
  }) => (
    <button onClick={props.onClick} disabled={props.disabled}>
      {props.children}
    </button>
  ),
}));

import {
  APPROVE_PAUSE_MS,
  type ReviewRunRequest,
  type WorkflowReviewContent,
  type WorkflowReviewFromWebview,
  type WorkflowReviewToWebview,
} from '../../src/workflows/reviewProtocol';
import { App } from '../../src/webview/workflowReview/App';

const CONTENT: WorkflowReviewContent = {
  file: '.aitools/api/shop.http-workflows',
  id: 'buy',
  title: 'Buy a product',
  state: 'approved',
  hosts: [{ text: 'https://api.shop.test', isNew: false, isOpen: false, steps: [1, 2] }],
  open: [],
  fields: [],
  values: [],
  changing: [{ method: 'POST', count: 2 }],
  scripts: [{ language: 'typescript', count: 1 }],
  steps: [
    { id: 'login', title: 'Log in', type: 'request', text: 'POST /login' },
    { id: 'check', type: 'script', language: 'typescript', text: 'const secretStep = 1;' },
    { id: 'order', type: 'request', text: 'POST /orders' },
  ],
  unknown: [],
  hidden: 0,
  json: '{ "id": "buy" }',
};
const REQUEST: ReviewRunRequest = {
  agent: 'Claude Code',
  reason: '<b>I changed it.</b>\nPlease run.',
  fields: [
    { name: 'user', type: 'text', value: 'tester', fixed: false, status: 'ok' },
    { name: 'note', type: 'multiline', value: 'mine', fixed: false, status: 'ok' },
    { name: 'password', type: 'secret', value: '', fixed: false, status: 'ok' },
  ],
  dotenvFile: '.env',
  agentValues: [{ name: 'user', text: 'tester[U+200B]' }],
  empty: [],
};

let sent: WorkflowReviewFromWebview[];
let saved: unknown;
beforeEach(() => {
  sent = [];
  saved = undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const post = (
  request: Partial<ReviewRunRequest> = {},
  more: Partial<Omit<WorkflowReviewToWebview, 'content'>> & {
    content?: Partial<WorkflowReviewContent>;
  } = {},
): void => {
  const data: WorkflowReviewToWebview = {
    ...{ type: 'show', version: 1, isTrusted: true },
    ...more,
    content: { ...CONTENT, ...more.content },
    runRequest: { ...REQUEST, ...request },
  };
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
};
function show(...args: Parameters<typeof post>): void {
  render(
    <App
      api={{
        postMessage: (message) => {
          sent.push(message);
        },
        getState: () => saved as never,
        setState: (state) => {
          saved = state;
        },
      }}
    />,
  );
  expect(sent.splice(0)).toEqual([{ type: 'ready' }]);
  post(...args);
}
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const noButton = (name: string): void => {
  expect(screen.queryByRole('button', { name })).toBeNull();
};
const text = (): string => document.body.textContent;

describe('a request that waits', () => {
  it('says who wants what, why, and what the workflow does', () => {
    show();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Claude Code wants to run "Buy a product"',
    );
    const reason = screen.getByRole('group', { name: 'Reason from Claude Code' });
    expect(reason.textContent).toContain('<b>I changed it.</b>\nPlease run.');
    expect(reason.querySelector('b')).toBeNull();
    expect(text()).toContain('https://api.shop.test');
    expect(text()).toContain('2 POST');
    expect(text()).toContain('1 TypeScript');
    expect(text()).toContain('This run can change data on these hosts.');
    expect(text()).toContain('.aitools/api/shop.http-workflows');
  });

  it('does not warn when no request changes data and there is no script', () => {
    show({}, { content: { changing: [], scripts: [] } });
    expect(text()).not.toContain('This run can change data');
  });

  it('says what is hidden, and what the agent can read', () => {
    show();
    const gets = screen.getByRole('region', { name: 'The Agent Gets' });
    expect(gets.textContent).toContain('Steps with their requests, answers, results and logs');
    expect(gets.textContent).toContain(
      'Known secrets are hidden, but not a changed form of them, for example Base64. If you share the steps, the agent can read normal values and the text of files that the workflow uses.',
    );
    expect(text()).not.toContain('never sees');
  });

  it('shows the address of the server and where it comes from', () => {
    const server = { text: 'https://api.shop.test/live', source: 'openapi' as const };
    show({}, { content: { server } });
    const facts = screen.getByRole('region', { name: 'What It Does' });
    expect(facts.textContent).toContain('https://api.shop.test/live');
    expect(facts.textContent).toContain('The server comes from the OpenAPI file.');
    cleanup();
    show();
    expect(screen.getByRole('region', { name: 'What It Does' }).textContent).not.toContain(
      'Server',
    );
  });

  it('marks the values of the agent, and shows their invisible characters', () => {
    show();
    const line = document.querySelector('[data-field="user"]');
    expect(line?.textContent).toContain('Value from Claude Code');
    expect(line?.textContent).toContain('tester[U+200B]');
    expect(document.querySelector('[data-field="note"]')?.textContent).not.toContain('Value from');
  });

  describe('with a file', () => {
    const line = (type: 'upload' | 'file', steps: number[], name = 'photo'): string => {
      const usage = { path: './a.png', steps, namedIn: [], signedIn: [] };
      const field = { name, type, value: '', path: './a.png', fixed: false, status: 'ok' as const };
      const shownName = name.replace('\u200b', '[U+200B]');
      show(
        { fields: [field], agentValues: [] },
        {
          content: { values: [{ ...usage, name: shownName, type, isForScripts: type === 'file' }] },
        },
      );
      return document.querySelector('[data-field]')?.textContent ?? '';
    };

    it('says which step sends it, beside its path', () => {
      const shown = line('upload', [2]);
      expect(shown).toContain('./a.png');
      expect(shown).toContain('Step 2 sends this file.');
    });

    it('names several steps', () => {
      expect(line('upload', [1, 3])).toContain('Steps 1, 3 send this file.');
    });

    it('says it also for a name with an invisible character', () => {
      expect(line('upload', [2], 'pho\u200bto')).toContain('Step 2 sends this file.');
    });

    it('shows a field of the type "file" as before', () => {
      const shown = line('file', [2]);
      expect(shown).toContain('./a.png');
      expect(shown).not.toMatch(/step|script/i);
    });
  });

  it('sends a changed value before the click on Run Once, and keeps no value in its state', async () => {
    show();
    const user = screen.getByRole('textbox', { name: 'user' });
    await userEvent.clear(user);
    await userEvent.type(user, 'typed-value');
    await userEvent.type(screen.getByLabelText('password'), 'typed-secret');
    await userEvent.click(screen.getByRole('radio', { name: 'Only passed or failed' }));
    await userEvent.click(button('Run Once'));
    expect(sent).toEqual([
      { type: 'setValue', name: 'user', value: 'typed-value' },
      { type: 'setValue', name: 'password', value: 'typed-secret' },
      { type: 'run', version: 1, detail: 'result' },
    ]);
    expect(JSON.stringify(saved)).toContain('result');
    expect(JSON.stringify(saved)).not.toContain('typed');
  });

  it('gives the agent each step if the user picks nothing', async () => {
    show();
    await userEvent.dblClick(button('Run Once'));
    expect(sent).toEqual([{ type: 'run', version: 1, detail: 'steps' }]);
  });

  it('can be denied, once', async () => {
    show();
    await userEvent.dblClick(button('Deny'));
    expect(sent).toEqual([{ type: 'deny', version: 1 }]);
  });

  it('shows all steps on request', async () => {
    show();
    expect(screen.queryByRole('navigation')).toBeNull();
    await userEvent.click(button('Show All Steps'));
    const nav = within(screen.getByRole('navigation'));
    await userEvent.click(nav.getByRole('button', { name: /2\. check/ }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('2. check');
    await userEvent.click(nav.getByRole('button', { name: /Complete Workflow/ }));
    expect(text()).toContain('Exactly what runs');
    await userEvent.click(button('Hide Steps'));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('wants to run');
  });

  it('marks the empty fields and goes to the first one', async () => {
    show();
    await userEvent.click(button('Run Once'));
    const [user, ...others] = REQUEST.fields;
    const fields = [{ ...user, value: '', status: 'missing' } as never, ...others];
    post({ fields, agentValues: [], empty: ['user'] });
    expect(screen.getByRole('alert').textContent).toBe('These fields are empty: user');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'user' }));
    // The user can try again, and a field with a value has no mark any more.
    expect(button('Run Once').hasAttribute('disabled')).toBe(false);
    post({ empty: ['user'] });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a new state, and takes no click right after it', async () => {
    show();
    post({}, { version: 2, notice: 'changed' });
    const notice = screen.getByRole('alert');
    expect(notice.textContent).toContain('Nothing ran. This is the new state');
    expect(document.activeElement).toBe(notice);
    await userEvent.click(button('Run Once'));
    expect(sent).toEqual([]);
    await waitFor(
      () => {
        expect(button('Run Once').hasAttribute('disabled')).toBe(false);
      },
      { timeout: APPROVE_PAUSE_MS + 5000 },
    );
  });

  it('moves the focus to a note only when the note is new', async () => {
    show();
    post({}, { notice: 'unreadable' });
    expect(document.activeElement).toBe(screen.getByRole('alert'));
    await userEvent.click(button('Show All Steps'));
    const chosen = document.activeElement;
    expect(chosen).toBe(button('Hide Steps'));
    post({}, { notice: 'unreadable' });
    expect(document.activeElement).toBe(chosen);
    post({}, { notice: 'untrusted' });
    expect(document.activeElement).toBe(screen.getByRole('alert'));
    // The same note again, after it was gone.
    post();
    post({}, { notice: 'untrusted' });
    expect(document.activeElement).toBe(screen.getByRole('alert'));
  });

  it('says that a review is needed, and why the workflow cannot run', () => {
    show({ problem: 'The file has an error.' }, { content: { state: 'newHost' } });
    expect(text()).toContain('This workflow needs a review before it can run.');
    expect(text()).toContain('The file has an error.');
    expect(text()).toContain('New Host');
  });

  it('cannot run without trust, but can be denied', () => {
    show({}, { isTrusted: false });
    expect(button('Run Once').hasAttribute('disabled')).toBe(true);
    expect(button('Deny').hasAttribute('disabled')).toBe(false);
    expect(text()).toContain('Trust this folder to run workflows.');
  });
});

describe('a run', () => {
  const steps = (): string[] =>
    within(screen.getByRole('list', { name: 'Steps of the run' }))
      .getAllByRole('listitem')
      .map(({ textContent }) => textContent);
  const passed = { id: 'login', state: 'passed', durationMs: 12, status: 200 } as const;

  it('shows the state of each step, and only Cancel', async () => {
    show();
    await userEvent.click(button('Run Once'));
    sent.length = 0;
    post({ run: { steps: [passed], current: 'check' } });
    expect(steps()).toEqual([
      expect.stringMatching(/Log in.*Passed.*200.*12 ms/),
      expect.stringMatching(/check.*Running\.\.\./),
      expect.stringMatching(/order/),
    ]);
    noButton('Run Once');
    noButton('Deny');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    // The clicked button is gone: the focus must not get lost.
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Running step 2 of 3');
    expect(document.activeElement).toBe(status);
    await userEvent.click(button('Cancel'));
    expect(sent).toEqual([{ type: 'cancelRun' }]);
  });

  it('is not cancelled by the second click on Run Once', async () => {
    show({ run: { steps: [], current: 'login' } });
    button('Cancel').dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(sent).toEqual([]);
    await userEvent.click(button('Cancel'));
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['passed', 'The run passed.'],
    ['failed', 'The run failed.'],
    ['cancelled', 'The run was cancelled.'],
  ] as const)('leads to the list after the end: %s', async (end, message) => {
    show({ run: { steps: [passed], end } });
    expect(screen.getByRole('status').textContent).toBe(message);
    expect(steps()[2]).toContain('Not run');
    noButton('Cancel');
    await userEvent.click(button('Open Workflow'));
    expect(sent).toEqual([{ type: 'openWorkflow' }]);
  });
});
