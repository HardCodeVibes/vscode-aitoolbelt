// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));

import type {
  CardView,
  EnvironmentView,
  ProgressFromWebview,
  ProgressToWebview,
  TaskView,
} from '../../src/progress/protocol';
import { App } from '../../src/webview/progress/App';

afterEach(cleanup);

const task = (id: string, status: TaskView['status'], more: Partial<TaskView> = {}): TaskView => ({
  id,
  title: `Task ${id}`,
  status,
  ...more,
});

const running = task('T5', 'running', { minutes: 4 });
const card = (more: Partial<CardView> = {}): CardView => ({
  id: 'c1',
  title: 'Checkout redesign',
  status: 'running',
  closed: false,
  finished: 4,
  total: 7,
  tasks: [
    task('T1', 'done', { url: 'https://a.b/1' }),
    task('T2', 'done'),
    task('T3', 'skipped'),
    task('T4', 'done'),
    running,
    task('T6', 'queued'),
    task('T7', 'queued'),
  ],
  current: running,
  hasHandover: false,
  minutes: 24,
  ...more,
});

const environment = (cards: CardView[], more: Partial<EnvironmentView> = {}): EnvironmentView => ({
  key: 'file:///envs/webshop',
  name: 'webshop',
  agents: ['Claude Code'],
  here: true,
  cards,
  ...more,
});

function post(message: ProgressToWebview): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
}

function show(environments: EnvironmentView[], canOpenEnvironment = false, open: string[] = []) {
  const sent: ProgressFromWebview[] = [];
  let state = { open };
  render(
    <App
      api={{
        postMessage: (message) => {
          sent.push(message);
        },
        getState: () => state,
        setState: (value) => {
          state = value;
        },
      }}
    />,
  );
  expect(sent).toEqual([{ type: 'ready' }]);
  sent.length = 0;
  post({ type: 'state', environments, canOpenEnvironment });
  return { sent, state: () => state };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('card', () => {
  it('shows title, count, bar and the current task', () => {
    show([environment([card()])]);
    expect(button('Checkout redesign')).toBeDefined();
    expect(screen.getByText('4/7')).toBeDefined();
    expect(button('Task T5')).toBeDefined();
    expect(screen.getByText('Running: 4 min')).toBeDefined();
    const bar = screen.getByRole('progressbar');
    expect(bar.children).toHaveLength(7);
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual([
      '4',
      '7',
    ]);
    expect(screen.getByText('Claude Code, this window')).toBeDefined();
  });

  it('shows the question of a waiting task', () => {
    const current = task('T1', 'waiting', { note: 'Which library?' });
    show([environment([card({ status: 'waiting', current })])]);
    expect(screen.getByText('Waiting for you: Which library?')).toBeDefined();
    expect(screen.getByRole('img', { name: 'Waiting for you' })).toBeDefined();
  });

  it('has one bar for many tasks', () => {
    const tasks = Array.from({ length: 31 }, (_, i) => task(String(i), 'queued'));
    show([environment([card({ tasks, total: 31 })])]);
    const bar = screen.getByRole('progressbar');
    expect(bar.children).toHaveLength(1);
    expect(bar.getAttribute('aria-valuemax')).toBe('31');
  });

  it('says when there is no update, and the icon stops', () => {
    show([environment([card()])]);
    const icon = () => screen.getAllByRole('img', { name: 'Running' })[0];
    expect(icon()?.className).toContain('is-turning');
    cleanup();
    show([environment([card({ staleMinutes: 12 })])]);
    expect(screen.getByText('No update for 12 min')).toBeDefined();
    expect(icon()?.className).not.toContain('is-turning');
  });

  it.each([
    ['done', 'Done in 38 min'],
    ['failed', 'Failed after 38 min'],
    ['cancelled', 'Cancelled after 38 min'],
  ] as const)('that is closed as %s shows the time', (status, text) => {
    const closed = card({ status, closed: true, minutes: 38 });
    delete closed.current;
    show([environment([closed])]);
    expect(screen.getByText(text)).toBeDefined();
  });

  it('shows its agent when there are several', () => {
    show([environment([card({ agent: 'opencode' })], { agents: ['Claude Code', 'opencode'] })]);
    expect(screen.getByText('Claude Code, opencode, this window')).toBeDefined();
    expect(screen.getByText('opencode')).toBeDefined();
  });

  it('shows markup of an agent as text', () => {
    show([environment([card({ title: '<img src=x>' })])]);
    expect(button('<img src=x>')).toBeDefined();
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('task list', () => {
  it('opens and closes, and stays open', async () => {
    const { state } = show([environment([card()])]);
    expect(screen.queryByText('Task T7')).toBeNull();
    await userEvent.click(button('Show Tasks'));
    expect(button('Hide Tasks').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Task T7')).toBeDefined();
    expect(state()).toEqual({ open: ['c1'] });
    post({ type: 'collapseAll' });
    expect(button('Show Tasks').getAttribute('aria-expanded')).toBe('false');
    expect(state()).toEqual({ open: [] });
  });

  it('comes back from the saved state', () => {
    show([environment([card()])], false, ['c1']);
    expect(screen.getByText('Task T7')).toBeDefined();
  });

  it('opens addresses, and shows the window for the current task', async () => {
    const { sent } = show([environment([card()])], false, ['c1']);
    const list = within(screen.getByRole('list'));
    expect(list.getByRole('button', { name: 'Task T1' }).title).toBe('https://a.b/1');
    expect(list.queryByRole('button', { name: 'Task T2' })).toBeNull();
    await userEvent.click(list.getByRole('button', { name: 'Task T1' }));
    await userEvent.click(list.getByRole('button', { name: 'Task T5' }));
    expect(sent).toEqual([
      { type: 'openLink', id: 'c1', taskId: 'T1' },
      { type: 'focusCard', id: 'c1' },
    ]);
  });
});

describe('clicks', () => {
  it('send what to do', async () => {
    const { sent } = show([environment([card({ url: 'https://a.b', hasHandover: true })])]);
    expect(button('Open Link').title).toBe('https://a.b');
    for (const name of [
      /^webshop/,
      'Checkout redesign',
      'Task T5',
      'Open Link',
      'Open Handover',
      'Remove from List',
    ]) {
      await userEvent.click(button(name));
    }
    expect(sent).toEqual([
      { type: 'focusEnvironment', key: 'file:///envs/webshop' },
      { type: 'focusCard', id: 'c1' },
      { type: 'focusCard', id: 'c1' },
      { type: 'openLink', id: 'c1' },
      { type: 'openHandover', id: 'c1' },
      { type: 'remove', id: 'c1' },
    ]);
  });
});

describe('empty view', () => {
  it('has a hint, and a button only with an environment', async () => {
    const { sent } = show([], true);
    expect(screen.getByText('No AI agent reports progress yet.')).toBeDefined();
    await userEvent.click(button('Open Coding Environment'));
    expect(sent).toEqual([{ type: 'openEnvironment' }]);
    post({ type: 'state', environments: [], canOpenEnvironment: false });
    expect(screen.queryByRole('button')).toBeNull();
  });
});
