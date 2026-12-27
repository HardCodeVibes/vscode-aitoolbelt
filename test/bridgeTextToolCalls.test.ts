// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

interface Popup {
  message: string;
  items: string[];
  answer: (item: string | undefined) => void;
}

const mocks = vi.hoisted(() => ({
  popups: [] as unknown[],
  errors: [] as string[],
  documents: [] as unknown[],
  shown: [] as unknown[],
  terminal: { isActive: false },
  writeText: vi.fn<(text: string) => Promise<void>>(),
  setStatusBarMessage: vi.fn<(text: string, ms: number) => void>(),
}));

vi.mock('vscode', () => {
  class TabInputTerminal {
    readonly kind = 'terminal';
  }
  return {
    ViewColumn: { Active: -1, Beside: -2 },
    TabInputTerminal,
    l10n: {
      t: (text: string, ...args: unknown[]) =>
        text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)])),
    },
    env: { clipboard: { writeText: mocks.writeText } },
    languages: {
      getLanguages: () =>
        Promise.resolve(['typescript', 'css', 'python', 'plaintext', 'sql', 'css']),
    },
    workspace: {
      openTextDocument: (options: unknown) => {
        mocks.documents.push(options);
        return Promise.resolve(options);
      },
    },
    window: {
      tabGroups: {
        get activeTabGroup() {
          const input = mocks.terminal.isActive ? new TabInputTerminal() : undefined;
          return { activeTab: { input } };
        },
      },
      showTextDocument: (document: unknown, options: unknown) => {
        mocks.shown.push([document, options]);
        return Promise.resolve();
      },
      showInformationMessage: (message: string, ...items: string[]) =>
        new Promise((answer) => mocks.popups.push({ message, items, answer })),
      showErrorMessage: (message: string) => {
        mocks.errors.push(message);
        return Promise.resolve(undefined);
      },
      setStatusBarMessage: mocks.setStatusBarMessage,
    },
  };
});

import type { CallResponse } from '../src/bridge/protocol';
import {
  getLanguagesTool,
  openEditorTool,
  resetTextTools,
  submitToClipboardTool,
} from '../src/bridge/textToolCalls';
import {
  CLIPBOARD_ASKED_TEXT,
  CLIPBOARD_LIMIT_TEXT,
  LANGUAGES_LIMIT_TEXT,
  TABS_LIMIT_TEXT,
  unknownLanguageText,
} from '../src/bridge/textTools';

const environment = (name: string) => ({ toString: () => name }) as unknown as vscode.Uri;
const ENV = environment('env-1');
const popups = mocks.popups as Popup[];

const submit = (data: string, env = ENV, client?: string): CallResponse =>
  submitToClipboardTool(env, { data }, client);

/** Waits until this many popups were shown in total, and returns the last one. */
async function popup(count: number): Promise<Popup> {
  await vi.waitFor(() => {
    expect(popups).toHaveLength(count);
  });
  const last = popups[count - 1];
  if (last === undefined) {
    throw new Error('There is no popup.');
  }
  return last;
}

/** Time for work that must not happen. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
  resetTextTools();
  popups.length = 0;
  mocks.errors.length = 0;
  mocks.documents.length = 0;
  mocks.shown.length = 0;
  mocks.terminal.isActive = false;
  mocks.writeText.mockReset().mockResolvedValue(undefined);
  mocks.setStatusBarMessage.mockReset();
});

describe('vscode_submit_to_clipboard', () => {
  it('answers at once and copies only after the click', async () => {
    const data = '  a\r\nb\n';
    expect(submit(data)).toEqual({ isError: false, text: CLIPBOARD_ASKED_TEXT });
    const first = await popup(1);
    expect(mocks.writeText).not.toHaveBeenCalled();
    first.answer('Copy');
    await vi.waitFor(() => {
      expect(mocks.setStatusBarMessage).toHaveBeenCalledWith('Text copied.', 3000);
    });
    expect(mocks.writeText.mock.calls).toEqual([[data]]);
  });

  it('shows who asks, the size and the start', async () => {
    submit('git status', ENV, 'claude-code');
    const known = await popup(1);
    expect(known.message).toBe(
      'Claude Code wants to copy text to your clipboard. Lines: 1, characters: 10. "git status"',
    );
    expect(known.items).toEqual(['Copy', 'Show Text']);
    submit('git status', ENV, 'other');
    expect((await popup(2)).message).toMatch(/^An AI agent wants/);
  });

  it('drops the text when the user closes the popup', async () => {
    submit('a');
    (await popup(1)).answer(undefined);
    await settle();
    expect(mocks.writeText).not.toHaveBeenCalled();
    expect(popups).toHaveLength(1);
  });

  it('shows the full text and asks again', async () => {
    const data = 'x'.repeat(300);
    submit(data);
    const first = await popup(1);
    first.answer('Show Text');
    const second = await popup(2);
    expect(mocks.documents).toEqual([{ content: data, language: 'plaintext' }]);
    expect(second.message).toBe(first.message);
    second.answer('Copy');
    await vi.waitFor(() => {
      expect(mocks.writeText).toHaveBeenCalledWith(data);
    });
  });

  it('keeps the text when the copy fails', async () => {
    mocks.writeText.mockRejectedValueOnce(new Error('No access'));
    submit('a');
    (await popup(1)).answer('Copy');
    const second = await popup(2);
    expect(mocks.errors).toEqual(['AI ToolBelt: No access']);
    expect(mocks.setStatusBarMessage).not.toHaveBeenCalled();
    second.answer('Copy');
    await vi.waitFor(() => {
      expect(mocks.setStatusBarMessage).toHaveBeenCalled();
    });
  });

  it('lets at most 3 texts wait per environment', async () => {
    submit('1');
    submit('2');
    submit('3');
    expect(submit('4')).toEqual({ isError: true, text: CLIPBOARD_LIMIT_TEXT });
    expect(popups).toHaveLength(3);
    expect(submit('5', environment('env-2')).isError).toBe(false);
    popups[0]?.answer(undefined);
    await settle();
    expect(submit('6').isError).toBe(false);
    expect(submit('7').isError).toBe(true);
  });

  it('does not count wrong calls', () => {
    for (let call = 0; call < 5; call++) {
      expect(submit('').isError).toBe(true);
    }
    expect(submit('a').isError).toBe(false);
  });
});

describe('vscode_get_supported_languages', () => {
  it('lists each language once, sorted, up to the limit', async () => {
    for (let call = 0; call < 20; call++) {
      expect(await getLanguagesTool(ENV, {})).toEqual({
        isError: false,
        text: '["css","plaintext","python","sql","typescript"]',
      });
    }
    expect(await getLanguagesTool(ENV, {})).toEqual({ isError: true, text: LANGUAGES_LIMIT_TEXT });
  });
});

describe('vscode_open_editor', () => {
  it('opens an editor beside the agent, without the focus', async () => {
    mocks.terminal.isActive = true;
    const document = { content: 'SELECT 1;', language: 'sql' };
    expect(await openEditorTool(ENV, document)).toEqual({
      isError: false,
      text: 'Opened a new editor (sql) in VS Code. Nothing was saved to a file.',
    });
    expect(mocks.shown).toEqual([
      [document, { viewColumn: -2, preserveFocus: true, preview: false }],
    ]);
  });

  it('refuses unknown languages and does not count them', async () => {
    for (let call = 0; call < 15; call++) {
      const language = call % 2 === 0 ? 'Python' : 'py';
      expect(await openEditorTool(ENV, { language })).toEqual({
        isError: true,
        text: unknownLanguageText(language),
      });
    }
    expect(mocks.documents).toEqual([]);
    expect((await openEditorTool(ENV, { language: 'python' })).isError).toBe(false);
  });

  it('opens at most 10 editors, also when the calls start together', async () => {
    const answers = await Promise.all(
      Array.from({ length: 11 }, () => openEditorTool(ENV, { content: 'a' })),
    );
    expect(answers.filter((answer) => !answer.isError)).toHaveLength(10);
    expect(answers[10]).toEqual({ isError: true, text: TABS_LIMIT_TEXT });
    expect(mocks.documents).toHaveLength(10);
  });
});
