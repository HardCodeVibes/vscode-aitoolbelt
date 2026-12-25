// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
// Simple stand-ins keep the test about our own logic.
vi.mock('@vscode-elements/react-elements', () => ({
  VscodeButton: ({
    children,
    onClick,
    disabled,
    title,
  }: {
    children?: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    title?: string;
  }) => (
    <button onClick={onClick} disabled={disabled === true} title={title}>
      {children}
    </button>
  ),
  VscodeTextarea: (props: {
    value?: string;
    'aria-label'?: string;
    disabled?: boolean;
    onInput?: (event: { target: { value: string } }) => void;
  }) => (
    <textarea
      aria-label={props['aria-label']}
      value={props.value}
      disabled={props.disabled === true}
      onChange={(event) => props.onInput?.({ target: { value: event.target.value } })}
    />
  ),
}));

import type {
  ReviewFromWebview,
  ReviewToWebview,
  ReviewView,
  ReviewWebviewState,
} from '../../src/apps/reviewProtocol';
import { App } from '../../src/webview/review/App';
import type { VsCodeApi } from '../../src/webview/vscodeApi';

afterEach(() => {
  cleanup();
});

type FakeApi = VsCodeApi<ReviewFromWebview, ReviewWebviewState> & {
  sent: ReviewFromWebview[];
  state: ReviewWebviewState | undefined;
};

function fakeApi(initial?: ReviewWebviewState): FakeApi {
  const api: FakeApi = {
    sent: [],
    state: initial,
    postMessage: (message: ReviewFromWebview) => {
      api.sent.push(message);
    },
    getState: () => api.state,
    setState: (state: ReviewWebviewState) => {
      api.state = state;
    },
  };
  return api;
}

function show(review: ReviewView): void {
  const message: ReviewToWebview = { type: 'show', review };
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
}

function view(overrides: Partial<ReviewView> = {}): ReviewView {
  return {
    id: 'r1',
    appName: 'my-app',
    displayName: 'My App',
    version: '1.2.0',
    author: 'Agent Smith',
    description: 'Counts things.',
    round: 2,
    maxRounds: 20,
    message: 'I fixed the button.',
    state: 'pending',
    busy: false,
    files: [
      { path: 'view.tsx', change: 'changed' },
      { path: 'lib/util.ts', change: 'added' },
    ],
    ...overrides,
  };
}

function button(name: RegExp): HTMLButtonElement {
  return screen.getByRole('button', { name });
}

describe('review App', () => {
  it('says ready and shows nothing before the first review', () => {
    const api = fakeApi();
    const { container } = render(<App api={api} />);
    expect(api.sent).toEqual([{ type: 'ready' }]);
    expect(container.innerHTML).toBe('');
  });

  it('shows round and agent message', () => {
    render(<App api={fakeApi()} />);
    show(view());
    expect(screen.getByText('Round 2 of 20')).toBeTruthy();
    expect(screen.getByText('I fixed the button.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /My App/ })).toBeTruthy();
    expect(screen.getByText(/1\.2\.0/)).toBeTruthy();
    expect(screen.getByText(/Agent Smith/)).toBeTruthy();
    expect(screen.getByText('Counts things.')).toBeTruthy();
  });

  it('says when the agent sent no message', () => {
    render(<App api={fakeApi()} />);
    const rest = view();
    delete rest.message;
    show(rest);
    expect(screen.getByText('The agent sent no message.')).toBeTruthy();
  });

  it('opens a file on click', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    show(view());
    await userEvent.click(button(/lib\/util\.ts/));
    expect(api.sent).toContainEqual({ type: 'openFile', path: 'lib/util.ts' });
  });

  it('Request Changes needs a comment', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    show(view());
    expect(button(/Request Changes/).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Comment'), '   ');
    expect(button(/Request Changes/).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Comment'), 'Make it blue.');
    expect(button(/Request Changes/).disabled).toBe(false);
    await userEvent.click(button(/Request Changes/));
    expect(api.sent).toContainEqual({ type: 'requestChanges', comment: 'Make it blue.', round: 2 });
  });

  it('Reject sends the optional reason', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    show(view());
    await userEvent.click(button(/Reject/));
    expect(api.sent).toContainEqual({ type: 'reject', round: 2 });
    await userEvent.type(screen.getByLabelText('Comment'), 'Not needed.');
    await userEvent.click(button(/Reject/));
    expect(api.sent).toContainEqual({ type: 'reject', reason: 'Not needed.', round: 2 });
  });

  it('sends Try It and Approve', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    show(view());
    await userEvent.click(button(/Try It/));
    await userEvent.click(button(/Approve and Save/));
    expect(api.sent).toContainEqual({ type: 'tryIt' });
    expect(api.sent).toContainEqual({ type: 'approve', round: 2 });
  });

  it('disables the decisions while the extension works', () => {
    render(<App api={fakeApi()} />);
    show(view({ busy: true }));
    expect(button(/Reject/).disabled).toBe(true);
    expect(button(/Approve and Save/).disabled).toBe(true);
    expect(button(/Request Changes/).disabled).toBe(true);
  });

  it('shows the decision and has no decision buttons after it', () => {
    render(<App api={fakeApi()} />);
    show(view({ state: 'approved', savedAs: '/home/ana/.aitools/apps/my-app' }));
    expect(
      screen.getByText(/Approved and saved as \/home\/ana\/\.aitools\/apps\/my-app/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Reject/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Approve and Save/ })).toBeNull();
  });

  it('shows the comment of requested changes', () => {
    render(<App api={fakeApi()} />);
    show(view({ state: 'changesRequested', comment: 'Make it blue.' }));
    expect(screen.getByText(/You asked for changes/)).toBeTruthy();
    expect(screen.getByText('Make it blue.')).toBeTruthy();
  });

  it('keeps the comment in the WebView state and restores it', async () => {
    const api = fakeApi();
    const { unmount } = render(<App api={api} />);
    show(view());
    await userEvent.type(screen.getByLabelText('Comment'), 'Make it blue.');
    expect(api.state).toEqual({ key: 'r1:2', comment: 'Make it blue.' });
    unmount();
    // VS Code drops the hidden WebView (a file opened); the new one starts from the state.
    const again = fakeApi(api.state);
    render(<App api={again} />);
    show(view());
    expect(screen.getByLabelText<HTMLTextAreaElement>('Comment').value).toBe('Make it blue.');
  });

  it('does not restore the comment of another round', () => {
    render(<App api={fakeApi({ key: 'r1:1', comment: 'Old round.' })} />);
    show(view());
    expect(screen.getByLabelText<HTMLTextAreaElement>('Comment').value).toBe('');
  });
});
