// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no ElementInternals, which the vscode-elements web components need.
// Simple stand-ins keep the test about our own logic.
vi.mock('@vscode-elements/react-elements', () => {
  interface InputProps {
    value?: string;
    'aria-label'?: string;
    onInput?: (event: { target: { value: string } }) => void;
    onFocus?: () => void;
    onBlur?: () => void;
  }
  const input = (props: InputProps) => (
    <input
      aria-label={props['aria-label']}
      value={props.value}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      onChange={(event) => props.onInput?.({ target: { value: event.target.value } })}
    />
  );
  return {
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
    VscodeTextfield: input,
    VscodeTextarea: input,
    VscodeOption: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    VscodeSingleSelect: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  };
});

import type {
  FieldView,
  PromptFromWebview,
  PromptState,
  PromptToWebview,
} from '../../src/prompts/protocol';
import { EMPTY_MARK_END, EMPTY_MARK_START } from '../../src/prompts/protocol';
import { App } from '../../src/webview/prompt/App';
import { CANCEL_DELAY_MS } from '../../src/webview/prompt/FieldRow';
import type { VsCodeApi } from '../../src/webview/vscodeApi';

afterEach(() => {
  cleanup();
});

function fakeApi(): VsCodeApi<PromptFromWebview, unknown> & { sent: PromptFromWebview[] } {
  const sent: PromptFromWebview[] = [];
  return {
    sent,
    postMessage: (message: PromptFromWebview) => {
      sent.push(message);
    },
    getState: () => undefined,
    setState: () => undefined,
  };
}

function send(state: PromptState): void {
  const message: PromptToWebview = { type: 'state', state };
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message }));
  });
}

const FIELD: FieldView = { name: 'Topic', type: 'text', value: '', fixed: false, status: 'empty' };

function state(overrides: Partial<PromptState> = {}): PromptState {
  return {
    fields: [FIELD],
    constants: [{ name: 'WORKSPACE_PATH', value: '/workspace' }],
    templateErrors: [],
    preview: '# Hello **world**',
    previewMarked: '# Hello **world**',
    previewEmpty: [],
    target: { label: 'Claude Code (env)' },
    targetCount: 1,
    trusted: true,
    scriptsApproved: false,
    hasScripts: false,
    ...overrides,
  };
}

describe('prompt App', () => {
  it('says ready and shows nothing before the first state', () => {
    const api = fakeApi();
    const { container } = render(<App api={api} />);
    expect(api.sent).toEqual([{ type: 'ready' }]);
    expect(container.innerHTML).toBe('');
  });

  it('sends the typed value after the debounce time', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(state());
    await userEvent.type(screen.getByLabelText('Topic'), 'abc');
    expect(api.sent.filter((m) => m.type === 'setValue')).toEqual([]);
    await waitFor(() => {
      expect(api.sent).toContainEqual({ type: 'setValue', name: 'Topic', value: 'abc' });
    });
    expect(api.sent.filter((m) => m.type === 'setValue')).toHaveLength(1);
  });

  it('keeps what the user types when an old value arrives', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(state());
    const input = screen.getByLabelText<HTMLInputElement>('Topic');
    await userEvent.type(input, 'abc');
    send(state({ fields: [{ ...FIELD, value: 'ab' }] }));
    expect(input.value).toBe('abc');
  });

  it('takes a new value when the field is not focused', () => {
    render(<App api={fakeApi()} />);
    send(state());
    send(state({ fields: [{ ...FIELD, value: 'from file', status: 'ok' }] }));
    expect(screen.getByLabelText<HTMLInputElement>('Topic').value).toBe('from file');
  });

  it('disables Send and Submit with the reason as title', () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(state({ blockReason: 'No coding environment is open.' }));
    const sendButton = screen.getByRole('button', { name: /Send/ });
    const submitButton = screen.getByRole('button', { name: /Submit/ });
    expect((sendButton as HTMLButtonElement).disabled).toBe(true);
    expect((submitButton as HTMLButtonElement).disabled).toBe(true);
    expect(sendButton.getAttribute('title')).toBe('No coding environment is open.');
    expect(submitButton.getAttribute('title')).toBe('No coding environment is open.');
  });

  it('posts send and submit', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(state());
    await userEvent.click(screen.getByRole('button', { name: /Submit/ }));
    await userEvent.click(screen.getByRole('button', { name: /Send/ }));
    expect(api.sent).toContainEqual({ type: 'send', submit: true });
    expect(api.sent).toContainEqual({ type: 'send', submit: false });
    expect(screen.getByText('Target: Claude Code (env)')).toBeTruthy();
  });

  it('posts openText', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(state());
    await userEvent.click(screen.getByRole('button', { name: /Edit Text/ }));
    expect(api.sent).toContainEqual({ type: 'openText' });
  });

  it('shows the preview as Markdown and the Text tab unchanged', async () => {
    render(<App api={fakeApi()} />);
    send(
      state({
        preview: '# Hello **world**\n<b>raw</b>',
        previewMarked: '# Hello **world**\n<b>raw</b>',
      }),
    );
    expect(screen.getByRole('heading', { name: 'Hello world' })).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Text' }));
    const pre = document.querySelector('pre.raw-text');
    expect(pre?.textContent).toBe('# Hello **world**\n<b>raw</b>');
  });

  it('renders no image, raw HTML, script or link element in the preview', () => {
    render(<App api={fakeApi()} />);
    send(
      state({
        previewMarked:
          '![a](https://evil.example/x.png)\n\n<b>raw</b>\n\n<script>alert(1)</script>\n\n[site](https://example.com)',
      }),
    );
    const panel = document.querySelector('.markdown');
    expect(panel?.querySelector('img')).toBeNull();
    expect(panel?.querySelector('b')).toBeNull();
    expect(panel?.querySelector('script')).toBeNull();
    expect(panel?.querySelector('a')).toBeNull();
    expect(panel?.textContent).toContain('site');
  });

  it('shows the approval note only for unapproved scripts in a trusted folder', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    send(state({ hasScripts: true, scriptsApproved: false }));
    const button = screen.getByRole('button', { name: 'Always Run Scripts in This File' });
    await userEvent.click(button);
    expect(api.sent).toContainEqual({ type: 'approveScripts' });

    send(state({ hasScripts: true, scriptsApproved: true }));
    expect(screen.queryByText('Always Run Scripts in This File')).toBeNull();
    send(state({ hasScripts: false, scriptsApproved: false }));
    expect(screen.queryByText('Always Run Scripts in This File')).toBeNull();
  });

  it('asks to trust the folder when it is not trusted', () => {
    render(<App api={fakeApi()} />);
    send(state({ trusted: false, hasScripts: true }));
    expect(screen.getByText(/Trust this folder to run scripts/)).toBeTruthy();
    expect(screen.queryByText('Always Run Scripts in This File')).toBeNull();
  });

  it('shows path fields and posts choose, run and cancel', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    const file: FieldView = {
      name: 'Doc',
      type: 'file',
      value: '',
      fixed: false,
      status: 'empty',
    };
    const script: FieldView = {
      name: 'Info',
      type: 'script',
      value: 'out',
      path: './a.ts',
      fixed: true,
      status: 'ok',
      durationMs: 12,
    };
    send(state({ fields: [file, script] }));
    await userEvent.click(screen.getByRole('button', { name: 'Choose...' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run Again' }));
    expect(api.sent).toContainEqual({ type: 'choosePath', name: 'Doc' });
    expect(api.sent).toContainEqual({ type: 'runScript', name: 'Info' });
    expect(screen.getByText('12 ms')).toBeTruthy();
  });

  it('shows Cancel only after a script ran for 2 seconds', () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi();
      render(<App api={api} />);
      const running: FieldView = {
        name: 'Info',
        type: 'script',
        value: '',
        path: './a.ts',
        fixed: true,
        status: 'running',
      };
      send(state({ fields: [running] }));
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(CANCEL_DELAY_MS - 1);
      });
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      act(() => {
        screen.getByRole('button', { name: 'Cancel' }).click();
      });
      expect(api.sent).toContainEqual({ type: 'cancelScript', name: 'Info' });

      // A new run starts the wait again.
      send(state({ fields: [{ ...running, status: 'ok', value: 'out' }] }));
      send(state({ fields: [running] }));
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      // The timer is cleared when the field goes away.
      send(state({ fields: [] }));
      act(() => {
        vi.advanceTimersByTime(CANCEL_DELAY_MS);
      });
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows env fields read-only, with the default note', () => {
    render(<App api={fakeApi()} />);
    const env: FieldView = {
      name: 'STAGE',
      type: 'env',
      value: 'dev',
      fixed: false,
      status: 'ok',
      usedDefault: true,
    };
    send(state({ fields: [env] }));
    const value = screen.getByLabelText('STAGE');
    expect(value.tagName).toBe('P');
    expect(value.textContent).toBe('dev');
    expect(document.querySelector('input')).toBeNull();
    expect(screen.getByText('Used the default value.')).toBeTruthy();
  });

  it('marks empty values in the Preview tab only', async () => {
    render(<App api={fakeApi()} />);
    send(
      state({
        preview: 'Topic:  end',
        previewMarked: `Topic: ${EMPTY_MARK_START}0${EMPTY_MARK_END} end`,
        previewEmpty: ['Topic'],
      }),
    );
    const mark = document.querySelector('.markdown .empty-mark');
    expect(mark?.textContent).toBe('Topic');
    expect(mark?.getAttribute('title')).toBe('Empty value: Topic');
    expect(document.querySelector('.markdown')?.textContent).toBe('Topic: Topic end');
    await userEvent.click(screen.getByRole('tab', { name: 'Text' }));
    expect(document.querySelector('pre.raw-text')?.textContent).toBe('Topic:  end');
  });

  it('removes markers in code, where no mark can be shown', () => {
    render(<App api={fakeApi()} />);
    send(
      state({
        previewMarked: `\`a${EMPTY_MARK_START}0${EMPTY_MARK_END}b\``,
        previewEmpty: ['X'],
      }),
    );
    expect(document.querySelector('.markdown code')?.textContent).toBe('ab');
    expect(document.querySelector('.markdown .empty-mark')).toBeNull();
  });

  it('says that Send asks when there are several targets and none is visible', () => {
    render(<App api={fakeApi()} />);
    const noTarget = state();
    delete noTarget.target;
    send({ ...noTarget, targetCount: 2 });
    expect(screen.getByText('Send asks which AI agent to use.')).toBeTruthy();
    send({ ...noTarget, targetCount: 0 });
    expect(screen.getByText('No target selected.')).toBeTruthy();
  });

  it('shows template errors and constants', () => {
    render(<App api={fakeApi()} />);
    send(state({ templateErrors: ['Line 2: unknown type'] }));
    expect(screen.getByText(/Line 2: unknown type/)).toBeTruthy();
    expect(screen.getByText('WORKSPACE_PATH')).toBeTruthy();
    expect(screen.getByText('/workspace')).toBeTruthy();
  });

  it('shows a placeholder when no environment is selected', () => {
    render(<App api={fakeApi()} />);
    send(
      state({
        environments: [
          { key: 'file:///a', label: 'env-a' },
          { key: 'file:///b', label: 'env-b' },
        ],
      }),
    );
    expect(screen.getByText('Choose an environment')).toBeTruthy();
    send(
      state({
        environments: [
          { key: 'file:///a', label: 'env-a' },
          { key: 'file:///b', label: 'env-b' },
        ],
        environmentKey: 'file:///b',
      }),
    );
    expect(screen.queryByText('Choose an environment')).toBeNull();
  });
});
