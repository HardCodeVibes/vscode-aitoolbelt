// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The MCP tools for text without a file: clipboard, languages and editor.
//
// No endless loops (CLAUDE.md): nothing here goes into the terminal of an agent, no answer asks for
// another call, and waiting texts, new editors and calls for the languages have fixed limits.
import * as vscode from 'vscode';

import { agentLabel, agentOfClient } from '../environment/agents';
import { CallWindow } from './callWindow';
import { besideTerminal } from './openFile';
import type { CallResponse } from './protocol';
import {
  CLIPBOARD_ASKED_TEXT,
  CLIPBOARD_LIMIT_TEXT,
  DEFAULT_LANGUAGE,
  LANGUAGES_LIMIT_TEXT,
  LANGUAGE_CALLS_MS,
  MAX_LANGUAGE_CALLS,
  MAX_TABS,
  MAX_WAITING_TEXTS,
  TABS_LIMIT_TEXT,
  TABS_MS,
  editorOpenedText,
  parseClipboardArgs,
  parseLanguagesArgs,
  parseOpenEditorArgs,
  previewOf,
  textStats,
  unknownLanguageText,
} from './textTools';

const STATUS_MS = 3000;

// Per environment, for this window. They stay when an environment goes away and comes back.
/** Number of texts that wait for the user. */
const waiting = new Map<string, number>();
let tabs = new CallWindow(MAX_TABS, TABS_MS);
let languageCalls = new CallWindow(MAX_LANGUAGE_CALLS, LANGUAGE_CALLS_MS);

/** Only for tests. */
export function resetTextTools(): void {
  waiting.clear();
  tabs = new CallWindow(MAX_TABS, TABS_MS);
  languageCalls = new CallWindow(MAX_LANGUAGE_CALLS, LANGUAGE_CALLS_MS);
}

const fail = (text: string): CallResponse => ({ isError: true, text });
const succeed = (text: string): CallResponse => ({ isError: false, text });

function showError(error: unknown): void {
  const text = error instanceof Error ? error.message : String(error);
  void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', text));
}

/** Tool "vscode_submit_to_clipboard": asks the user and answers at once. */
export function submitToClipboardTool(
  environment: vscode.Uri,
  args: Record<string, unknown>,
  client: string | undefined,
): CallResponse {
  const parsed = parseClipboardArgs(args);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const key = environment.toString();
  const count = waiting.get(key) ?? 0;
  if (count >= MAX_WAITING_TEXTS) {
    return fail(CLIPBOARD_LIMIT_TEXT);
  }
  waiting.set(key, count + 1);
  void askToCopy(parsed.value.data, client)
    .catch(showError)
    .finally(() => {
      waiting.set(key, (waiting.get(key) ?? 1) - 1);
    });
  return succeed(CLIPBOARD_ASKED_TEXT);
}

/** Asks until the text is copied or the user closes the popup. Every round needs a click. */
async function askToCopy(text: string, client: string | undefined): Promise<void> {
  const agent = agentOfClient(client);
  const { lines, characters } = textStats(text);
  const message = vscode.l10n.t(
    '{0} wants to copy text to your clipboard. Lines: {1}, characters: {2}. "{3}"',
    agent === undefined ? vscode.l10n.t('An AI agent') : agentLabel(agent),
    lines,
    characters,
    previewOf(text),
  );
  const copy = vscode.l10n.t('Copy');
  const show = vscode.l10n.t('Show Text');
  for (;;) {
    const answer = await vscode.window.showInformationMessage(message, copy, show);
    if (answer === undefined) {
      return;
    }
    try {
      if (answer === copy) {
        await vscode.env.clipboard.writeText(text);
        vscode.window.setStatusBarMessage(vscode.l10n.t('Text copied.'), STATUS_MS);
        return;
      }
      await openText(text, DEFAULT_LANGUAGE);
    } catch (error) {
      // The popup is closed after a click. Ask again, so the text is not lost.
      showError(error);
    }
  }
}

/** Tool "vscode_get_supported_languages". */
export async function getLanguagesTool(
  environment: vscode.Uri,
  args: Record<string, unknown>,
): Promise<CallResponse> {
  const parsed = parseLanguagesArgs(args);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  if (!languageCalls.take(environment.toString(), Date.now())) {
    return fail(LANGUAGES_LIMIT_TEXT);
  }
  const languages = new Set(await vscode.languages.getLanguages());
  return succeed(JSON.stringify([...languages].sort()));
}

/** Tool "vscode_open_editor": opens a text editor without a file. */
export async function openEditorTool(
  environment: vscode.Uri,
  args: Record<string, unknown>,
): Promise<CallResponse> {
  const parsed = parseOpenEditorArgs(args);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  const { content, language } = parsed.value;
  if (!(await vscode.languages.getLanguages()).includes(language)) {
    return fail(unknownLanguageText(language));
  }
  if (!tabs.take(environment.toString(), Date.now())) {
    return fail(TABS_LIMIT_TEXT);
  }
  await openText(content, language);
  return succeed(editorOpenedText(language));
}

async function openText(content: string, language: string): Promise<void> {
  const document = await vscode.workspace.openTextDocument({ content, language });
  await vscode.window.showTextDocument(document, {
    viewColumn: besideTerminal(),
    preserveFocus: true,
    preview: false,
  });
}
