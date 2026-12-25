// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { KeyboardEvent, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Input = { target: { value: string; checked: boolean } };

vi.mock('@vscode-elements/react-elements', () => ({
  // Like the real one: not a native button, and it sends its click already on keydown.
  VscodeButton: (props: {
    ref?: { current: HTMLElement | null };
    children?: ReactNode;
    disabled?: boolean;
    onClick?: () => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  }) => (
    <span
      ref={(element) => {
        const onKeyDown = (event: Event): void => {
          if (['Enter', ' '].includes((event as globalThis.KeyboardEvent).key)) {
            element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          }
        };
        element?.addEventListener('keydown', onKeyDown);
        if (props.ref) {
          props.ref.current = element;
        }
        return () => {
          element?.removeEventListener('keydown', onKeyDown);
        };
      }}
      role="button"
      tabIndex={props.disabled === true ? -1 : 0}
      aria-disabled={props.disabled === true}
      onClick={props.disabled === true ? undefined : props.onClick}
      onKeyDown={props.onKeyDown}
    >
      {props.children}
    </span>
  ),
  VscodeCheckbox: (props: {
    checked?: boolean;
    label?: string;
    onChange?: (event: Input) => void;
  }) => (
    <label>
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(event) => props.onChange?.({ target: event.target })}
      />
      {props.label}
    </label>
  ),
  VscodeProgressRing: () => <span role="progressbar" />,
  VscodeOption: (props: { value: string; children?: ReactNode }) => (
    <option value={props.value}>{props.children}</option>
  ),
  VscodeSingleSelect: (props: {
    value?: string;
    'aria-label'?: string;
    children?: ReactNode;
    onChange?: (event: Input) => void;
  }) => (
    <select
      aria-label={props['aria-label']}
      value={props.value}
      onChange={(event) =>
        props.onChange?.({ target: { value: event.target.value, checked: true } })
      }
    >
      {props.children}
    </select>
  ),
  VscodeTextarea: (props: {
    value?: string;
    'aria-label'?: string;
    onInput?: (event: Input) => void;
  }) => (
    <textarea
      aria-label={props['aria-label']}
      value={props.value}
      onChange={(event) =>
        props.onInput?.({ target: { value: event.target.value, checked: true } })
      }
    />
  ),
}));

const exports = vi.hoisted(() => ({
  run: vi.fn<(frame: HTMLIFrameElement, format: string) => Promise<string>>(),
}));

vi.mock('../../src/webview/mockups/frameClient', () => ({
  EXPORT_TIMEOUT_MS: 30_000,
  ExportError: class extends Error {
    constructor(readonly reason: string) {
      super(reason);
    }
  },
  FrameClient: class {
    constructor(private readonly frame: HTMLIFrameElement) {}
    export(format: string): Promise<string> {
      return exports.run(this.frame, format);
    }
    dispose(): void {
      // Nothing to do.
    }
  },
}));

import type { MockupFromWebview, MockupToWebview, MockupView } from '../../src/mockups/protocol';
import { App } from '../../src/webview/mockups/App';
import { ExtensionRequests } from '../../src/webview/mockups/exports';
import { MOCKUP_SOURCE } from '../../src/webview/mockups/frame';
import type { VsCodeApi } from '../../src/webview/vscodeApi';

type FakeApi = VsCodeApi<MockupFromWebview, unknown> & { sent: MockupFromWebview[] };

function fakeApi(): FakeApi {
  const sent: MockupFromWebview[] = [];
  return {
    sent,
    postMessage: (message) => {
      sent.push(message);
    },
    getState: () => undefined,
    setState: () => undefined,
  };
}

function receive(message: MockupToWebview, origin = 'vscode-webview://x'): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: message, origin }));
  });
}

function view(extra: Partial<MockupView> = {}): MockupView {
  return {
    id: 'a',
    title: 'Login, variant A',
    description: 'Form in the center.',
    message: 'Two ideas.',
    device: 'smartphone',
    size: { width: 390, height: 844 },
    revision: 1,
    chosen: false,
    comment: '',
    feedbackSeq: 0,
    designCount: 3,
    canSend: true,
    ...extra,
  };
}

function frame(): HTMLIFrameElement {
  return document.querySelector('iframe') as HTMLIFrameElement;
}

function open(extra: Partial<MockupView> = {}): FakeApi {
  const api = fakeApi();
  render(<App api={api} />);
  receive({ type: 'state', view: view(extra) });
  receive({ type: 'content', revision: 1, srcdoc: '<p>one</p>' });
  return api;
}

async function choose(name: string): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: /Export/ }));
  await userEvent.click(screen.getByRole('menuitem', { name }));
}

// Without this, happy-dom prints an error for each frame.
Object.assign((window as unknown as { happyDOM: { settings: object } }).happyDOM.settings, {
  enableIframePageLoading: true,
});

beforeEach(() => {
  exports.run.mockReset();
  exports.run.mockImplementation((_frame, format) => Promise.resolve(`data-${format}`));
});

afterEach(() => {
  cleanup();
});

describe('Design Mockup panel', () => {
  it('shows the design in a sandboxed frame', () => {
    const api = open();
    expect(api.sent[0]).toEqual({ type: 'ready' });
    for (const text of ['Login, variant A', 'Form in the center.', 'Two ideas.']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(frame().getAttribute('srcdoc')).toBe('<p>one</p>');
    expect([frame().style.width, frame().style.height]).toEqual(['390px', '844px']);
  });

  it('ignores messages of a mockup that look like messages of the extension', () => {
    open();
    receive({ type: 'state', view: view({ title: 'Fake' }) }, 'null');
    expect(screen.queryByText('Fake')).toBeNull();
  });

  it('changes the size without a reload', async () => {
    open();
    const before = frame();
    await userEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    expect([frame().style.width, frame().style.height]).toEqual(['844px', '390px']);
    await userEvent.selectOptions(screen.getByLabelText('Device'), 'tablet');
    expect(frame().style.width).toBe('820px');
    expect(frame()).toBe(before);
    expect(screen.queryByRole('option', { name: 'Custom' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(frame()).not.toBe(before);
    expect(frame().getAttribute('srcdoc')).toBe('<p>one</p>');
    expect(frame().style.width).toBe('820px');
  });

  it('offers the custom size only for custom designs', async () => {
    open({ device: 'custom', size: { width: 400, height: 480 } });
    expect(screen.getByRole('option', { name: 'Custom' })).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Device'), 'desktop');
    expect(frame().style.width).toBe('1440px');
    await userEvent.selectOptions(screen.getByLabelText('Device'), 'custom');
    expect(frame().style.width).toBe('400px');
  });

  it('sends the feedback', async () => {
    const api = open();
    await userEvent.click(screen.getByLabelText('Choose this design'));
    await userEvent.type(screen.getByLabelText('Comment'), 'Hi');
    expect(api.sent.at(-1)).toEqual({ type: 'setFeedback', chosen: true, comment: 'Hi', seq: 3 });
    await userEvent.click(screen.getByRole('button', { name: 'Send Feedback for All 3 Designs' }));
    expect(api.sent.at(-1)).toEqual({ type: 'sendFeedback' });
    receive({ type: 'state', view: view({ canSend: false, designCount: 1 }) });
    const button = screen.getByRole('button', { name: 'Send Feedback' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
  });

  it('takes the comment of the extension when it knows all changes', async () => {
    open();
    const comment = (): string => screen.getByLabelText<HTMLTextAreaElement>('Comment').value;
    await userEvent.type(screen.getByLabelText('Comment'), 'typed');
    receive({ type: 'state', view: view({ comment: 'typ', feedbackSeq: 3 }) });
    expect(comment()).toBe('typed');
    // Sent, but the last two letters were still on their way.
    receive({ type: 'state', view: view({ comment: '', feedbackSeq: 3 }) });
    expect(comment()).toBe('typed');
    receive({ type: 'state', view: view({ comment: 'typed', feedbackSeq: 5 }) });
    expect(comment()).toBe('typed');
    receive({ type: 'state', view: view({ comment: '', feedbackSeq: 5 }) });
    expect(comment()).toBe('');
  });

  it('tells about an update of the agent and keeps the comment', async () => {
    open();
    await userEvent.type(screen.getByLabelText('Comment'), 'x');
    receive({
      type: 'state',
      view: view({
        revision: 2,
        comment: 'x',
        feedbackSeq: 1,
        device: 'desktop',
        size: { width: 1440, height: 900 },
      }),
    });
    receive({ type: 'content', revision: 2, srcdoc: '<p>two</p>' });
    expect(screen.getByText('The agent updated this design.')).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>('Comment').value).toBe('x');
    expect(frame().getAttribute('srcdoc')).toBe('<p>two</p>');
    expect(frame().style.width).toBe('1440px');
  });

  it('tells when a link was blocked', () => {
    open();
    const event = new MessageEvent('message', {
      data: { source: MOCKUP_SOURCE, type: 'linkBlocked' },
      origin: 'null',
    });
    Object.defineProperty(event, 'source', { value: frame().contentWindow });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(screen.getByText('Links to other pages do not work in a mockup.')).toBeTruthy();
  });
});

describe('Export menu', () => {
  it.each([
    ['PNG (Screen)', { type: 'save', format: 'pngScreen', data: 'data-pngScreen' }],
    ['PNG (Full Page)', { type: 'save', format: 'pngFull', data: 'data-pngFull' }],
    ['SVG', { type: 'save', format: 'svg', data: 'data-svg' }],
    ['HTML', { type: 'saveHtml' }],
    ['HTML for Figma', { type: 'save', format: 'figmaHtml', data: 'data-figmaHtml' }],
    ['Send to Figma with Agent', { type: 'sendToFigma', html: 'data-figmaHtml' }],
  ])('%s', async (name, message) => {
    const api = open();
    await choose(name);
    await waitFor(() => {
      expect(api.sent.at(-1)).toEqual(message);
    });
  });

  it('copies for Figma directly in the click', async () => {
    const written: Record<string, Promise<Blob> | Blob>[] = [];
    // The export is still running when the clipboard is called.
    let finish: (value: string) => void = () => undefined;
    exports.run.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    vi.stubGlobal(
      'ClipboardItem',
      class {
        readonly types: string[];
        constructor(content: Record<string, Promise<Blob> | Blob>) {
          written.push(content);
          this.types = Object.keys(content);
        }
      },
    );
    const user = userEvent.setup();
    const write = vi.fn(async () => {
      await written[0]?.['text/html'];
    });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
    const api = open();
    await user.click(screen.getByRole('button', { name: /Export/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Copy for Figma' }));
    expect(write).toHaveBeenCalledTimes(1);
    expect(api.sent).not.toContainEqual({ type: 'figmaCopied' });
    await act(async () => {
      finish('<span>f</span>');
      await written[0]?.['text/html'];
    });
    await waitFor(() => {
      expect(api.sent.at(-1)).toEqual({ type: 'figmaCopied' });
    });
    vi.unstubAllGlobals();
  });

  it('reports a failed export and can export again', async () => {
    const api = open();
    exports.run.mockRejectedValueOnce(new Error('see [details](command:x)'));
    await choose('SVG');
    await waitFor(() => {
      expect(api.sent.at(-1)).toEqual({ type: 'exportFailed', format: 'svg', reason: 'failed' });
    });
    await choose('SVG');
    await waitFor(() => {
      expect(api.sent.at(-1)).toMatchObject({ type: 'save' });
    });
  });

  it('runs one export at a time', async () => {
    open();
    exports.run.mockReturnValue(new Promise(() => undefined));
    await choose('SVG');
    expect(screen.getByRole('progressbar')).toBeTruthy();
    const button = screen.getByRole('button', { name: /Export/ });
    expect(button.getAttribute('aria-disabled')).toBe('true');
  });

  it('works with the keyboard', async () => {
    open();
    exports.run.mockReturnValue(new Promise(() => undefined));
    const button = screen.getByRole('button', { name: /Export/ });
    const focused = (): string | null => document.activeElement?.textContent ?? null;
    await userEvent.click(button);
    expect(focused()).toBe('PNG (Screen)');
    await userEvent.keyboard('{ArrowUp}');
    expect(focused()).toBe('Send to Figma with Agent');
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(focused()).toBe('PNG (Full Page)');
    await userEvent.keyboard('{End}');
    expect(focused()).toBe('Send to Figma with Agent');
    await userEvent.keyboard('{Home}');
    expect(focused()).toBe('PNG (Screen)');
    act(() => {
      screen.getByRole('menu').focus();
    });
    await userEvent.keyboard('{ArrowUp}');
    expect(focused()).toBe('Send to Figma with Agent');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it.each(['{Enter}', ' '])('opens with the key "%s" and does not start an export', async (key) => {
    open();
    exports.run.mockClear();
    exports.run.mockReturnValue(new Promise(() => undefined));
    act(() => {
      screen.getByRole('button', { name: /Export/ }).focus();
    });
    await userEvent.keyboard(key);
    expect(exports.run).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'PNG (Screen)' }));
    // The user still holds the key.
    const isAllowed = fireEvent.keyDown(screen.getByRole('menuitem', { name: 'PNG (Screen)' }), {
      key: key === ' ' ? ' ' : 'Enter',
      repeat: true,
    });
    expect(isAllowed).toBe(false);
    await userEvent.keyboard(key);
    await waitFor(() => {
      expect(exports.run).toHaveBeenCalledTimes(1);
    });
  });

  it('asks again for the export library when VS Code did not answer', async () => {
    vi.useFakeTimers();
    try {
      const sent: MockupFromWebview[] = [];
      const requests = new ExtensionRequests((message) => sent.push(message));
      const first = expect(requests.getLibrary()).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(30_000);
      await first;
      const second = requests.getLibrary();
      expect(sent).toHaveLength(2);
      requests.handle({ type: 'exportLibrary', source: 'code' });
      expect(await second).toBe('code');
      expect(await requests.getLibrary()).toBe('code');
      expect(sent).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a ZIP', async () => {
    const api = open();
    exports.run.mockReturnValue(new Promise(() => undefined));
    await choose('ZIP (All Designs)');
    const size = { width: 390, height: 844 };
    receive({ type: 'zipDesigns', designs: [{ id: 'b', srcdoc: 'B', size }] });
    await waitFor(() => {
      expect(document.querySelectorAll('iframe')).toHaveLength(2);
    });
    const count = api.sent.length;
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(document.querySelectorAll('iframe')).toHaveLength(1);
    });
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(api.sent).toHaveLength(count);
    expect(exports.run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('makes a ZIP of all designs, also when one file fails', async () => {
    const api = open();
    const own = frame();
    exports.run.mockImplementation((target, format) =>
      target !== own && format === 'svg'
        ? Promise.reject(new Error('no'))
        : Promise.resolve(
            `${target === own ? 'own' : (target.getAttribute('srcdoc') ?? '')}-${format}`,
          ),
    );
    await choose('ZIP (All Designs)');
    expect(api.sent.at(-1)).toEqual({ type: 'requestZipDesigns' });
    const size = { width: 390, height: 844 };
    receive({
      type: 'zipDesigns',
      designs: [
        { id: 'a', srcdoc: 'A', size },
        { id: 'b', srcdoc: 'B', size: { width: 820, height: 1180 } },
      ],
    });
    await waitFor(() => {
      expect(api.sent.at(-1)).toEqual({
        type: 'saveZip',
        items: [
          { id: 'a', size, png: 'own-pngFull', svg: 'own-svg' },
          { id: 'b', size: { width: 820, height: 1180 }, png: 'B-pngFull' },
        ],
      });
    });
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
  });
});
