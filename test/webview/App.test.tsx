// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
// Simple stand-ins keep the test about our own logic.
vi.mock('@vscode-elements/react-elements', () => {
  const pass = ({ children }: { children?: ReactNode }) => <span>{children}</span>;
  return {
    VscodeButton: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <button onClick={onClick}>{children}</button>
    ),
    VscodeIcon: ({ label, onClick }: { label?: string; onClick?: () => void }) =>
      onClick ? <button aria-label={label} onClick={onClick} /> : null,
    VscodeOption: pass,
    VscodeProgressRing: () => null,
    VscodeSingleSelect: pass,
    VscodeTextfield: pass,
  };
});

import type { SessionView } from '../../src/sessions/model';
import type { FromWebviewMessage, ToWebviewMessage } from '../../src/sessions/protocol';
import { App, type SessionsState } from '../../src/webview/sessions/App';
import type { VsCodeApi } from '../../src/webview/vscodeApi';

afterEach(() => {
  cleanup();
});

function fakeApi(): VsCodeApi<FromWebviewMessage, SessionsState> & { sent: FromWebviewMessage[] } {
  const sent: FromWebviewMessage[] = [];
  let state: SessionsState | undefined;
  return {
    sent,
    postMessage: vi.fn((message: FromWebviewMessage) => {
      sent.push(message);
    }),
    getState: () => state,
    setState: (value) => {
      state = value;
    },
  };
}

function send(message: ToWebviewMessage): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
}

function view(id: string, title: string, favorite = false): SessionView {
  return {
    agent: 'pi',
    id,
    title,
    cwd: '/workspace',
    cwdExists: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    resumeArg: id,
    key: `pi:${id}`,
    displayTitle: title,
    hasCustomTitle: false,
    favorite,
  };
}

describe('App', () => {
  it('asks for data, shows loading, then the sessions', () => {
    const api = fakeApi();
    render(<App api={api} />);
    expect(api.sent[0]).toEqual({ type: 'ready' });
    expect(screen.getByText('Loading sessions from the container…')).toBeTruthy();

    send({ type: 'sessions', sessions: [view('a', 'First'), view('b', 'Second')], warnings: [] });
    expect(screen.getByText('First')).toBeTruthy();
    expect(screen.getByText('2 sessions')).toBeTruthy();
  });

  it('shows warnings, the empty state and errors with "Try Again"', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send({ type: 'sessions', sessions: [], warnings: ['opencode: failed'] });
    expect(screen.getByText(/No sessions yet/)).toBeTruthy();
    expect(screen.getByText(/opencode: failed/)).toBeTruthy();

    send({ type: 'error', message: 'Docker is not running.' });
    expect(screen.getByRole('alert').textContent).toContain('Docker is not running.');
    await userEvent.click(screen.getByText('Try Again'));
    expect(api.sent).toContainEqual({ type: 'refresh' });
  });

  it('sends resume and favorite messages', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send({ type: 'sessions', sessions: [view('a', 'First')], warnings: [] });
    await userEvent.click(screen.getByText('Resume'));
    await userEvent.click(screen.getByLabelText('Add to favorites'));
    expect(api.sent).toContainEqual({ type: 'resume', key: 'pi:a' });
    expect(api.sent).toContainEqual({ type: 'setFavorite', key: 'pi:a', favorite: true });
    await userEvent.click(screen.getByLabelText('Refresh'));
    expect(api.sent).toContainEqual({ type: 'refresh' });
  });
});
