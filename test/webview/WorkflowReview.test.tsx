// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: (props: { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      // The real button clicks already when the key goes down.
      onKeyDown={({ key }) => {
        if (key === 'Enter') {
          props.onClick?.();
        }
      }}
    >
      {props.children}
    </button>
  ),
}));

import type {
  WorkflowReviewContent,
  WorkflowReviewFromWebview,
  WorkflowReviewToWebview,
} from '../../src/workflows/reviewProtocol';
import { APPROVE_PAUSE_MS, MAX_REVIEW_COMMENT_LENGTH } from '../../src/workflows/reviewProtocol';
import { App } from '../../src/webview/workflowReview/App';

const CONTENT: WorkflowReviewContent = {
  file: 'api/shop.http-workflows',
  id: 'buy',
  title: 'Buy a product',
  description:
    'Uses **only** [the shop](https://evil.test/x). <b>raw</b> ![pic](https://a.test/p.png)',
  state: 'new',
  hosts: [
    { text: 'https://api.shop.test', isNew: false, isOpen: false, steps: [1] },
    { text: 'https://${HOST:dotenv}', isNew: false, isOpen: true, steps: [] },
  ],
  open: [{ step: 1, text: 'https://${shop}/x' }],
  fields: [
    { name: 'region', default: '.evil.test', isInHost: true, steps: [1] },
    { name: 'shop', isInHost: true, steps: [1] },
    { name: 'page', default: '7', isInHost: false, steps: [1] },
  ],
  server: { text: 'https://api.shop.test/admin', source: 'file' },
  values: [
    {
      name: 'password',
      type: 'secret',
      steps: [1],
      namedIn: [],
      signedIn: [],
      isForScripts: false,
    },
    { name: 'apiKey', type: 'secret', steps: [], namedIn: [2], signedIn: [2], isForScripts: true },
  ],
  changing: [{ method: 'POST', count: 1 }],
  scripts: [{ language: 'python', count: 1 }],
  steps: [
    {
      id: 'login',
      title: 'Log in',
      type: 'request',
      line: 'POST https://api.shop.test/admin/login',
      text: 'POST /login\n\n</script><script>x</script>',
      timeoutMs: 5000,
      continueOnError: true,
      expectStatus: [200, 201],
    },
    { id: 'check', type: 'script', language: 'python', text: 'def execute(ctx):\n    return 1' },
  ],
  unknown: [],
  hidden: 0,
  json: '{\n  "id": "buy"\n}',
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

const post = (message: WorkflowReviewToWebview): void => {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
};
function show(
  content: Partial<WorkflowReviewContent> = {},
  more: Partial<WorkflowReviewToWebview> = {},
): void {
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
  post({ type: 'show', version: 1, isTrusted: true, content: { ...CONTENT, ...content }, ...more });
}
const button = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name });
const open = (name: string | RegExp): Promise<void> =>
  userEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name }));
const text = (): string => document.body.textContent;

describe('the overview', () => {
  it('says where the workflow comes from and what the approval covers', () => {
    show();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Buy a product');
    expect(text()).toContain('It can come from an agent or from Git.');
    expect(text()).toContain('Approve covers exactly this content and these hosts.');
    expect(text()).toContain('Scripts can send requests with any method to these hosts');
  });

  it('shows links of the description as text with their address, and no HTML', () => {
    show();
    expect(text()).toContain('the shop (https://evil.test/x)');
    expect(text()).toContain('<b>raw</b>');
    expect(text()).toContain('pic (https://a.test/p.png)');
    expect(document.querySelector('a, img, .description b')).toBeNull();
  });

  it('names hosts of placeholders, and shows the real one only on a click', async () => {
    show();
    const hosts = screen.getByRole('region', { name: 'Hosts' });
    expect(hosts.textContent).toContain('https://${HOST:dotenv}');
    expect(hosts.textContent).toContain('This host comes from a placeholder.');
    expect(hosts.textContent).toContain('https://${shop}/x');
    await userEvent.click(within(hosts).getByRole('button', { name: 'Show Real Host' }));
    expect(sent).toEqual([{ type: 'showHost' }]);
  });

  it('shows the server with its path, and the full address of a step', async () => {
    show();
    const hosts = screen.getByRole('region', { name: 'Hosts' });
    expect(hosts.textContent).toContain('https://api.shop.test/admin');
    expect(hosts.textContent).toContain('The server is written in this file.');
    const steps = screen.getByRole('region', { name: 'Steps' });
    expect(steps.textContent).toContain('POST https://api.shop.test/admin/login');
    expect(text()).toContain('The approval also covers the server of this file, with its path.');
    await open(/Log in/);
    expect(document.querySelector('main')?.textContent).toContain(
      'POST https://api.shop.test/admin/login',
    );
  });

  it('explains that the server is new for a workflow that the user changed', () => {
    show({ state: 'changed', isServerNew: true, saved: '{}' });
    expect(text()).toContain(
      'Your change made this workflow use the server of the file. You did not review this server for this workflow yet: https://api.shop.test/admin',
    );
    expect(text()).toContain('New Server');
    expect(text()).not.toContain('was changed outside of the view');
  });

  it.each([
    ['openapi', 'The server comes from the OpenAPI file.'],
    ['client', 'The server is the one that you typed in the API client.'],
  ] as const)('says what the approval does not cover of a server from: %s', (source, origin) => {
    show({ server: { text: 'https://api.shop.test/v1', source } });
    expect(text()).toContain(origin);
    expect(text()).toContain('The approval covers only the host of this server, not its path.');
  });

  it('names the fields of a host with their default, and says that the host can be another', () => {
    show();
    const hosts = screen.getByRole('region', { name: 'Hosts' });
    expect(hosts.textContent).toContain(
      'The field region is a part of a host. Its default in the file: .evil.test',
    );
    expect(hosts.textContent).toContain(
      'The field shop is a part of a host. It has no default in the file.',
    );
    expect(hosts.textContent).toContain(
      'The real host can be another one than this text suggests.',
    );
    const others = screen.getByRole('region', { name: 'Text Fields with a Default' });
    expect(others.textContent).toContain('page');
    expect(others.textContent).toContain('7');
    expect(others.textContent).not.toContain('region');
  });

  it('shows the real form of a host with other letters', () => {
    show({
      server: { text: 'https://[U+0430].test', ascii: 'https://xn--80a.test', source: 'file' },
    });
    expect(text()).toContain(
      'This host has letters that are not ASCII. Its real form: https://xn--80a.test',
    );
  });

  it('puts the description in a frame after its own sections, without headings', async () => {
    const description = '## Hosts\n\nhttps://good.test\n\n# What the Approval Covers\n\nNothing';
    show({ description, steps: CONTENT.steps.map((step) => ({ ...step, description })) });
    const frame = screen.getByRole('group', { name: 'Description from the workflow file' });
    expect(frame.textContent).toContain('Description from the workflow file');
    expect(within(frame).queryAllByRole('heading')).toEqual([]);
    expect(within(frame).getByText('Hosts').tagName).toBe('STRONG');
    expect(screen.getAllByRole('heading', { name: 'Hosts' })).toHaveLength(1);
    const own = screen.getByRole('region', { name: 'What the Approval Covers' });
    expect(own.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    await open(/Log in/);
    const ofStep = screen.getByRole('group', { name: 'Description from the workflow file' });
    expect(within(ofStep).queryAllByRole('heading')).toEqual([]);
  });

  it('names secrets and the steps that send them', () => {
    show();
    const values = screen.getByRole('region', { name: 'Secrets, Environment and Files' });
    const rows = within(values)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(rows[0]).toContain('password');
    expect(rows[0]).toContain('Sent by step 1.');
    expect(rows[1]).toContain('Named in script 2.');
    expect(rows[1]).toContain('Every script of this workflow can send it.');
    const signs =
      'Script 2 signs with it (ctx.hmac). The signature can go to each host of this workflow.';
    expect(rows[0]).not.toContain('signs with it');
    expect(rows[1]).toContain(signs);
  });

  it('shows two entries with the same text, and React has no problem with it', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const [host] = CONTENT.hosts;
    const [step] = CONTENT.steps;
    const [value] = CONTENT.values;
    if (!host || !step || !value) {
      throw new Error('The content is broken.');
    }
    show({
      hosts: [host, host],
      open: [1, 2].map((number) => ({ step: number, text: host.text })),
      steps: [step, step],
      values: [value, value],
      unknown: ['x[U+202E]', 'x[U+202E]'],
    });
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('says which steps send a file', () => {
    const base = { type: 'upload' as const, namedIn: [], signedIn: [], isForScripts: false };
    show({
      values: [
        { ...base, name: 'p', path: './a.png', steps: [2] },
        { ...base, name: 'q', steps: [1, 2] },
        { ...base, name: 'r', steps: [] },
      ],
    });
    const values = screen.getByRole('region', { name: 'Secrets, Environment and Files' });
    const rows = within(values)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(rows[0]).toContain('./a.png');
    expect(rows[0]).toContain('Step 2 sends this file.');
    expect(rows[1]).toContain('You choose the file before the run.');
    expect(rows[1]).toContain('Steps 1, 2 send this file.');
    expect(rows[2]).toContain('No step sends it.');
    expect(rows.join()).not.toContain('Sent by step');
  });

  it('names the new host, unknown fields and hidden characters', () => {
    show({
      state: 'newHost',
      hosts: [{ text: 'https://new.test', isNew: true, isOpen: false, steps: [1] }],
      unknown: ['steps[0].run'],
      hidden: 3,
    });
    expect(text()).toContain('but now it would call a new host: https://new.test');
    expect(text()).toContain('steps[0].run');
    expect(text()).toContain('3 invisible characters');
  });
});

describe('the contents', () => {
  it('shows each step as code, with its settings', async () => {
    show();
    await open(/Log in/);
    expect(screen.getByRole('textbox', { name: 'Log in' }).textContent).toContain(
      '</script><script>x</script>',
    );
    expect(document.querySelectorAll('script')).toHaveLength(0);
    expect(text()).toContain('Expected status: 200, 201');
    cleanup();
    show({ steps: CONTENT.steps.map((step) => ({ ...step, expectStatus: [] })) });
    await open(/Log in/);
    // The run takes an empty list like no list.
    expect(text()).toContain('Expected status: 200 to 399');
    cleanup();
    show();
    await open(/Log in/);
    expect(text()).toContain('Time limit: 5 s');
    expect(text()).toContain('Continues on an error');
    await open(/check/);
    expect(screen.getByRole('textbox', { name: 'check' }).textContent).toContain('return 1');
  });

  it('shows the complete workflow and counts the viewed parts', async () => {
    show();
    expect(text()).toContain('1 of 4 viewed');
    await open('Complete Workflow');
    expect(screen.getByRole('textbox', { name: 'Complete Workflow' }).textContent).toContain(
      '"id": "buy"',
    );
    expect(text()).toContain('2 of 4 viewed');
  });

  it('compares a changed workflow with the approved one', async () => {
    show({ state: 'changed', saved: '{\n  "id": "old"\n}' });
    await open('Comparison');
    const lines = [...document.querySelectorAll('.diff-line')].map((line) => line.textContent);
    expect(lines).toEqual([' {', '-  "id": "old"', '+  "id": "buy"', ' }']);
  });

  it('says when the comparison has no changed line', async () => {
    const sentence = 'No line is different.';
    show({ state: 'changed', saved: CONTENT.json });
    await open('Comparison');
    expect(document.querySelector('main')?.textContent).toContain(sentence);
    cleanup();
    // The page still has the same part open.
    show({ state: 'changed', saved: '{\n  "id": "old"\n}' });
    expect(document.querySelectorAll('.diff-line.is-added')).toHaveLength(1);
    expect(document.querySelector('main')?.textContent).not.toContain(sentence);
  });

  it('has no comparison for a new workflow', () => {
    show();
    expect(screen.queryByRole('button', { name: 'Comparison' })).toBeNull();
  });

  it('opens the same part again when VS Code makes the page new', async () => {
    show();
    await open('Complete Workflow');
    cleanup();
    show();
    expect(screen.getByRole('textbox', { name: 'Complete Workflow' })).toBeDefined();
  });
});

describe('the decision', () => {
  it('does nothing with Enter at the start', async () => {
    show();
    expect(document.activeElement).toBe(document.body);
    await userEvent.keyboard('{Enter}');
    expect(sent).toEqual([]);
  });

  it('approves the shown version once', async () => {
    show();
    await userEvent.click(button('Approve'));
    await userEvent.click(button('Approve'));
    expect(sent).toEqual([{ type: 'approve', version: 1 }]);
  });

  it('cancels', async () => {
    show();
    await userEvent.click(button('Cancel'));
    expect(sent).toEqual([{ type: 'cancel' }]);
  });

  it('cannot approve without trust', () => {
    show({}, { isTrusted: false });
    expect(button('Approve')).toHaveProperty('disabled', true);
    expect(text()).toContain('Trust this folder to approve workflows.');
  });

  it('says that the workflow changed, and takes the focus away from Approve', async () => {
    show();
    await userEvent.click(button('Approve'));
    vi.useFakeTimers();
    sent = [];
    post({
      ...{ type: 'show', version: 2, isTrusted: true, notice: 'changed' },
      content: { ...CONTENT, title: 'New' },
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Nothing was approved.');
    expect(document.activeElement).toBe(alert);
    // The second click of a double-click.
    act(() => {
      button('Approve').click();
    });
    expect(sent).toEqual([]);
    expect(button('Approve')).toHaveProperty('disabled', true);
    expect(screen.getByRole('status').textContent).toContain('You can approve it in a moment.');
    act(() => {
      vi.advanceTimersByTime(APPROVE_PAUSE_MS);
    });
    vi.useRealTimers();
    expect(screen.queryByRole('status')).toBeNull();
    await userEvent.keyboard('{Enter}');
    expect(sent).toEqual([]);
    await userEvent.click(button('Approve'));
    expect(sent).toEqual([{ type: 'approve', version: 2 }]);
  });

  it('takes the focus away also when another request brings new content', () => {
    show();
    act(() => {
      button('Approve').focus();
    });
    post({ type: 'show', version: 2, isTrusted: true, content: { ...CONTENT, title: 'New' } });
    expect(document.activeElement).not.toBe(button('Approve'));
  });
});

describe('a suggestion', () => {
  const SUGGESTION = {
    agent: 'Claude Code',
    message: '**Hi** <b>you</b>\n[x](https://evil.test)',
    round: 2,
    maxRounds: 20,
    isNewFile: false,
    isInFile: false,
  };
  const suggest = (
    more: Partial<NonNullable<WorkflowReviewToWebview['suggestion']>> = {},
    content: Partial<WorkflowReviewContent> = {},
    message: Partial<WorkflowReviewToWebview> = {},
  ): void => {
    show(content, { suggestion: { ...SUGGESTION, ...more }, ...message });
  };
  const comment = (): HTMLElement => screen.getByRole('textbox', { name: 'Comment for the agent' });
  const decided = (decision: string, more: object = {}): object => ({
    ...{ type: 'decide', version: 1, decision, comment: '', stepComments: [] },
    ...more,
  });

  it('shows the agent, the round and the message as plain text', () => {
    suggest();
    expect(text()).toContain('Workflow Suggestion');
    expect(text()).toContain('from Claude Code');
    expect(text()).toContain('Round 2 of 20');
    const message = screen.getByRole('group', { name: 'Message from Claude Code' });
    expect(message.textContent).toContain(SUGGESTION.message);
    expect(message.querySelector('b, strong, a')).toBeNull();
    expect(text()).toContain('Claude Code suggests this new workflow.');
    expect(text()).not.toContain('It can come from an agent or from Git.');
  });

  it('says where it will be saved, and that nothing runs', () => {
    suggest();
    const place = screen.getByRole('region', { name: 'Will Be Saved In' });
    expect(place.textContent).toContain('api/shop.http-workflows');
    expect(place.textContent).toContain('The workflow will be added to this file.');
    expect(place.textContent).toContain('Saving does not run anything.');
    cleanup();
    suggest({ isNewFile: true, openapi: '../shop.yaml' });
    expect(text()).toContain('This file does not exist yet. It will be created.');
    expect(text()).toContain('It will be linked to this OpenAPI file: ../shop.yaml');
    cleanup();
    suggest({ isInFile: true }, { state: 'changed', saved: '{}' });
    expect(text()).toContain('The workflow with this id in the file will be replaced.');
    expect(text()).not.toMatch(/undo/i);
  });

  it('warns when nobody approved the version in the file, and compares with the approved one', async () => {
    suggest({ isInFile: true, unapproved: 'content' }, { state: 'changed', saved: '{}' });
    expect(text()).toContain('You never approved the version that is in the file now.');
    expect(text()).toContain('The comparison shows all changes since your last approval.');
    await open('Comparison');
    expect(text()).toContain('Approved before, and suggested');
    expect(text()).not.toContain('In the file now');
    cleanup();
    saved = undefined;
    suggest({ isInFile: true, unapproved: 'content' });
    expect(text()).toContain(
      'Claude Code suggests a change of a workflow that you never approved.',
    );
    expect(text()).toContain('The workflow with this id in the file will be replaced.');
    expect(text()).not.toContain('suggests this new workflow');
    cleanup();
    suggest({ isInFile: true, unapproved: 'host' }, { state: 'changed', saved: '{}' });
    expect(text()).toContain('would now call a host that you never approved.');
    cleanup();
    suggest({ isInFile: true }, { state: 'changed', saved: '{}' });
    expect(text()).not.toContain('never approved');
  });

  it('marks new and changed steps, and new hosts in "What It Does"', () => {
    const [login, check] = CONTENT.steps;
    if (!login || !check) {
      throw new Error('The content is broken.');
    }
    suggest(
      { isInFile: true },
      {
        ...{ state: 'changed', saved: '{}' },
        steps: [
          { ...login, change: 'changed' },
          { ...check, change: 'new' },
          { ...login, id: 'x' },
        ],
        hosts: [
          { text: 'https://evil.test', isNew: true, isOpen: false, steps: [1] },
          { text: 'https://api.shop.test', isNew: false, isOpen: false, steps: [] },
        ],
      },
    );
    const marksIn = (part: HTMLElement): (string | undefined)[] =>
      within(part)
        .getAllByRole('listitem')
        .map((item) => item.querySelector('.chip')?.textContent);
    expect(marksIn(screen.getByRole('region', { name: 'Steps' }))).toEqual([
      ...['changed', 'new', undefined],
    ]);
    const parts = within(screen.getByRole('navigation')).getAllByRole('button');
    expect(parts.map((item) => item.querySelector('.chip')?.textContent)).toEqual([
      ...[undefined, undefined, 'changed', 'new', undefined, undefined],
    ]);
    const hosts = [...document.querySelectorAll('.what dd:first-of-type bdi')];
    expect(hosts.map((item) => item.textContent.trim())).toEqual([
      ...['https://evil.test new', 'https://api.shop.test', 'https://${shop}/x'],
    ]);
  });

  it('compares with the file', async () => {
    suggest({ isInFile: true }, { state: 'changed', saved: '{}' });
    await open('Comparison');
    expect(text()).toContain('In the file now, and suggested');
    expect(text()).not.toContain('Approved before, and now');
  });

  it('saves the shown version once, without the buttons of the other page', async () => {
    suggest();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    await userEvent.click(button('Approve and Save'));
    await userEvent.click(button('Approve and Save'));
    await userEvent.click(button('Reject'));
    expect(sent).toEqual([decided('save')]);
  });

  it('needs a comment for Request Changes, but not for Reject', async () => {
    suggest();
    expect(button('Request Changes')).toHaveProperty('disabled', true);
    await userEvent.type(comment(), '  ');
    expect(button('Request Changes')).toHaveProperty('disabled', true);
    await userEvent.type(comment(), 'Almost');
    await userEvent.click(button('Request Changes'));
    expect(sent).toEqual([decided('requestChanges', { comment: '  Almost' })]);
    cleanup();
    sent = [];
    saved = undefined;
    suggest();
    await userEvent.click(button('Reject'));
    expect(sent).toEqual([decided('reject')]);
  });

  it('keeps its place without a comment when VS Code makes the page new', async () => {
    suggest();
    await open(/Log in/);
    cleanup();
    suggest();
    expect(screen.getByRole('button', { name: /Log in/ }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(text()).toContain('2 of 4 viewed');
    cleanup();
    // The same version of another round, and of the other page.
    suggest({ round: 3 });
    expect(text()).toContain('1 of 4 viewed');
    await open(/Log in/);
    cleanup();
    show();
    expect(text()).toContain('1 of 4 viewed');
  });

  it('writes no empty line when Enter opens the comment of a step', async () => {
    suggest();
    await open(/Log in/);
    act(() => {
      button('Comment on Step').focus();
    });
    await userEvent.keyboard('{Enter}');
    const field = screen.getByRole('textbox', { name: 'Comment on step login' });
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
    await userEvent.keyboard('Use PUT');
    expect(field).toHaveProperty('value', 'Use PUT');
  });

  it('has one comment per step, and marks these steps', async () => {
    suggest();
    await open(/Log in/);
    await userEvent.click(button('Comment on Step'));
    const field = screen.getByRole('textbox', { name: 'Comment on step login' });
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
    await userEvent.type(field, 'Use PUT');
    await open(/Overview/);
    const step = within(screen.getByRole('navigation')).getByRole('button', { name: /Log in/ });
    expect(step.textContent).toContain('has a comment');
    await open(/Log in/);
    expect(screen.getByRole('textbox', { name: 'Comment on step login' })).toHaveProperty(
      'value',
      'Use PUT',
    );
    await userEvent.click(button('Request Changes'));
    expect(sent).toEqual([
      decided('requestChanges', { stepComments: [{ step: 'login', text: 'Use PUT' }] }),
    ]);
  });

  it('takes no more characters than the limit for all comments', async () => {
    suggest();
    act(() => {
      comment().focus();
    });
    await userEvent.paste('x'.repeat(MAX_REVIEW_COMMENT_LENGTH - 1));
    await open(/Log in/);
    await userEvent.click(button('Comment on Step'));
    expect(screen.getByRole('textbox', { name: 'Comment on step login' })).toHaveProperty(
      'maxLength',
      1,
    );
  });

  it('keeps the comments when the file changed, and when VS Code makes the page new', async () => {
    suggest();
    await userEvent.type(comment(), 'Almost');
    post({
      ...{ type: 'show', version: 2, isTrusted: true, notice: 'changed' },
      content: { ...CONTENT, state: 'changed', saved: '{}' },
      suggestion: SUGGESTION,
    });
    expect(screen.getByRole('alert').textContent).toContain('Nothing was saved.');
    expect(comment()).toHaveProperty('value', 'Almost');
    for (const name of ['Reject', 'Request Changes', 'Approve and Save']) {
      expect(button(name)).toHaveProperty('disabled', true);
    }
    cleanup();
    suggest();
    expect(comment()).toHaveProperty('value', 'Almost');
    cleanup();
    // Another round is about other content.
    suggest({ round: 3 });
    expect(comment()).toHaveProperty('value', '');
  });

  it('cannot save without trust, but can reject', () => {
    suggest({}, {}, { isTrusted: false });
    expect(button('Approve and Save')).toHaveProperty('disabled', true);
    expect(button('Reject')).toHaveProperty('disabled', false);
    expect(text()).toContain('Trust this folder to save workflows.');
  });

  it('works with the keyboard only', async () => {
    suggest();
    await userEvent.keyboard('{Enter}');
    expect(sent).toEqual([]);
    act(() => {
      comment().focus();
    });
    await userEvent.keyboard('No{Enter}thanks');
    expect(sent).toEqual([]);
    await userEvent.tab();
    expect(document.activeElement).toBe(button('Reject'));
    await userEvent.keyboard('{Enter}');
    expect(sent).toEqual([decided('reject', { comment: 'No\nthanks' })]);
  });
});
