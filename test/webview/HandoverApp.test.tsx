// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));

import type { HandoverFile } from '../../src/handovers/types';
import type { HandoverFromWebview, HandoverToWebview } from '../../src/handovers/protocol';
import { App } from '../../src/webview/handover/App';

const FILE: HandoverFile = {
  formatVersion: 1,
  title: 'Checkout redesign',
  url: 'https://a.b/work',
  agent: 'Claude Code',
  result: 'done',
  openedAt: '2026-12-25T16:20:00.000Z',
  closedAt: '2026-12-25T16:58:00.000Z',
  summary:
    'It **works**. <b>raw</b> ![pic](https://a.b/pic.png) [docs](https://a.b/docs) [js](javascript:x) [user](https://a@b.c)',
  openPoints: ['Set the key.'],
  nextSteps: ['Add Apple Pay.'],
  decisions: [{ text: 'One schema.', why: 'One set of rules.' }],
  files: [
    { path: '/workspace/a.ts', change: 'added', note: 'New' },
    { path: '/workspace/b.ts', change: 'removed' },
  ],
  checks: [{ name: 'npm test', result: 'failed', note: '1 failed' }],
  tasks: [
    { id: 'T1', title: 'One', status: 'done', url: 'https://a.b/1' },
    { id: 'T2', title: 'Two', status: 'skipped' },
  ],
};

beforeEach(() => {
  document.documentElement.lang = 'en';
});
afterEach(cleanup);

function show(message: HandoverToWebview): HandoverFromWebview[] {
  const sent: HandoverFromWebview[] = [];
  render(
    <App
      api={{
        postMessage: (value) => {
          sent.push(value);
        },
        getState: () => undefined,
        setState: () => undefined,
      }}
    />,
  );
  expect(sent.splice(0)).toEqual([{ type: 'ready' }]);
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
  return sent;
}

const showFile = (more: Partial<HandoverFile> = {}, canContinue = true): HandoverFromWebview[] =>
  show({
    type: 'handover',
    file: { ...FILE, ...more },
    canContinue,
    openable: [true, false],
  });

describe('handover', () => {
  it('shows all sections in the right order', () => {
    showFile();
    expect(screen.getAllByRole('heading').map((item) => item.textContent)).toEqual([
      'Checkout redesign',
      'Needs your attention',
      'Changed files',
      'Decisions',
      'Checks',
      'Next steps',
      'All tasks (2)',
    ]);
    expect(document.querySelector('details')?.open).toBe(false);
    for (const text of ['Claude Code', '38 min', 'One set of rules.', '1 failed', 'Removed']) {
      expect(screen.getByText(text)).toBeDefined();
    }
  });

  it('leaves out what is empty', () => {
    showFile({ openPoints: [], nextSteps: [], decisions: [], files: [], checks: [] }, false);
    expect(screen.getAllByRole('heading').map((item) => item.textContent)).toEqual([
      'Checkout redesign',
      'All tasks (2)',
    ]);
    expect(screen.queryByRole('button', { name: 'Continue with Agent' })).toBeNull();
  });

  it('shows Markdown, but no HTML, images or script addresses', () => {
    showFile();
    expect(screen.getByText('works').tagName).toBe('STRONG');
    expect(document.querySelector('b, img')).toBeNull();
    expect(screen.getByText(/<b>raw<\/b>/)).toBeDefined();
    // VS Code opens every <a href> itself, without our checks.
    expect(document.querySelector('a')).toBeNull();
    expect(screen.queryByRole('button', { name: 'js' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'user' })).toBeNull();
    expect(screen.getByRole('button', { name: 'docs' }).title).toBe('https://a.b/docs');
  });

  it('sends the clicks', async () => {
    const sent = showFile();
    await userEvent.click(screen.getByText(/^All tasks/));
    await userEvent.click(screen.getByRole('button', { name: 'docs' }));
    for (const name of [
      'Open Link',
      'Continue with Agent',
      'Open as JSON',
      '/workspace/a.ts',
      'One',
    ]) {
      await userEvent.click(screen.getByRole('button', { name }));
    }
    expect(screen.queryByRole('button', { name: '/workspace/b.ts' })).toBeNull();
    expect(sent).toEqual([
      { type: 'openSummaryLink', url: 'https://a.b/docs' },
      { type: 'openUrl' },
      { type: 'continue' },
      { type: 'openJson' },
      { type: 'openFile', index: 0 },
      { type: 'openTaskUrl', taskId: 'T1' },
    ]);
  });

  it.each([
    ['broken', 'This file is not a valid handover.'],
    ['newer', 'This handover needs a newer version of AI ToolBelt.'],
  ] as const)('says when the file is %s', async (reason, text) => {
    const sent = show({ type: 'error', reason });
    expect(screen.getByText(text)).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: 'Open as JSON' }));
    expect(sent).toEqual([{ type: 'openJson' }]);
  });
});
