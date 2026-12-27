// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the tools for text without a file: definitions, argument checks and texts. The clipboard, the
// languages and the editor are in textToolCalls.ts.

import { messageText } from '../archives/visibleText';
import { type Parsed, unknownKeys } from './checks';
import type { BridgeToolDefinition } from './protocol';

/** Texts that wait for the user, per environment. VS Code shows at most 3 popups at once. */
export const MAX_WAITING_TEXTS = 3;
/** New editors per environment within TABS_MS. */
export const MAX_TABS = 10;
export const TABS_MS = 10 * 60_000;
/** Calls for the languages per environment within LANGUAGE_CALLS_MS. */
export const MAX_LANGUAGE_CALLS = 20;
export const LANGUAGE_CALLS_MS = 60 * 60_000;

export const DEFAULT_LANGUAGE = 'plaintext';

const PREVIEW_LENGTH = 100;
const MAX_SHOWN_LANGUAGE = 50;

export const CLIPBOARD_ASKED_TEXT =
  'The user was asked to copy the text to the clipboard. You do not get the decision. Do not call this tool again for this text. Continue with your work.';
export const CLIPBOARD_LIMIT_TEXT = `${MAX_WAITING_TEXTS} texts already wait for the user, so this text was not offered. Do not call this tool again. Tell the user that texts wait in the notifications of VS Code (the bell in the status bar).`;
export const TABS_LIMIT_TEXT = `You opened ${MAX_TABS} editors in 10 minutes, so no editor was opened. Do not call this tool again. Tell the user about it.`;
export const LANGUAGES_LIMIT_TEXT = `The limit of ${MAX_LANGUAGE_CALLS} calls per hour is reached. The languages rarely change. Do not call this tool again. Use the list that you already have.`;

export const SUBMIT_TO_CLIPBOARD_TOOL: BridgeToolDefinition = {
  name: 'vscode_submit_to_clipboard',
  title: 'Offer a text for the clipboard of the user',
  description: [
    'Offers a text to the user for the clipboard. VS Code shows a small popup at the bottom right with the',
    'start of the text. The text is copied only when the user clicks "Copy".',
    'Use it for a finished text that the user wants to paste somewhere else, for example a command, a commit',
    'message or a mail. The text is copied exactly as you send it.',
    'The tool answers at once. It does not wait for the user, and you do not get the decision.',
    'Do not call this tool again for the same text. Send one complete text, not many parts.',
    `At most ${MAX_WAITING_TEXTS} texts can wait for the user. More calls are refused until the user answers.`,
    'The whole request can have at most 64 KB.',
    'Returns a short text that says that the user was asked, or an error with the reason.',
    '',
    'Example: {"data": "git log --oneline"}',
    `-> "${CLIPBOARD_ASKED_TEXT}"`,
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      data: {
        type: 'string',
        minLength: 1,
        description:
          'The text for the clipboard, exactly as the user should paste it, for example "git log --oneline". It can have several lines. It must not be empty or only white space.',
      },
    },
    required: ['data'],
    additionalProperties: false,
  },
};

export const GET_LANGUAGES_TOOL: BridgeToolDefinition = {
  name: 'vscode_get_supported_languages',
  title: 'Get the languages of VS Code',
  description: [
    'Returns the ids of all languages that the VS Code window of the user knows, also from installed extensions.',
    'Use it before vscode_open_editor when you are not sure about the exact id for "language".',
    'The tool has no parameters. The list rarely changes: call it only once per task.',
    `At most ${MAX_LANGUAGE_CALLS} calls per hour are answered.`,
    'Returns a JSON list of ids in alphabetical order, or an error with the reason.',
    '',
    'Example: {}',
    '-> ["css","python","typescript"] (a real list is longer)',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
};

export const OPEN_EDITOR_TOOL: BridgeToolDefinition = {
  name: 'vscode_open_editor',
  title: 'Open a text editor without a file in VS Code',
  description: [
    'Opens a new text editor without a file in the VS Code window of the user, as a tab in the main editor area.',
    'Use it to show a text that needs no file, for example a query, a draft or an example.',
    'Nothing is saved: the user decides if the text becomes a file. The keyboard focus does not move.',
    'For a file that exists, use vscode_open_file. Every call opens a new tab, you cannot change it later.',
    `At most ${MAX_TABS} new tabs in 10 minutes. The whole request can have at most 64 KB.`,
    'Returns a short text that says what was opened, or an error with the reason.',
    '',
    'Example: {"content": "SELECT 1;", "language": "sql"}',
    `-> "${editorOpenedText('sql')}"`,
    'Example: {}',
    `-> "${editorOpenedText(DEFAULT_LANGUAGE)}" (an empty editor)`,
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      content: {
        type: 'string',
        description:
          'Optional. The text in the editor, for example "SELECT 1;". It can have several lines. Default: an empty editor.',
      },
      language: {
        type: 'string',
        minLength: 1,
        description: `Optional. Id of the language for colors and tools, for example "python". It must be an exact id from vscode_get_supported_languages. Default: "${DEFAULT_LANGUAGE}".`,
      },
    },
    required: [],
    additionalProperties: false,
  },
};

export function editorOpenedText(language: string): string {
  return `Opened a new editor (${language}) in VS Code. Nothing was saved to a file.`;
}

export function unknownLanguageText(language: string): string {
  const shown = Array.from(language).slice(0, MAX_SHOWN_LANGUAGE).join('');
  return `VS Code does not know the language "${shown}", so no editor was opened. Use an exact id from vscode_get_supported_languages, for example "python", or leave out "language" for plain text.`;
}

/** The arguments as an object that has only the allowed keys. */
function objectOf(args: unknown, allowed: readonly string[]): Parsed<Record<string, unknown>> {
  if (typeof args !== 'object' || args === null) {
    return { ok: false, error: 'The arguments must be an object.' };
  }
  const value = args as Record<string, unknown>;
  const extra = unknownKeys(value, allowed);
  return extra.length > 0
    ? { ok: false, error: `Unknown argument: ${extra.join(', ')}.` }
    : { ok: true, value };
}

export function parseClipboardArgs(args: unknown): Parsed<{ data: string }> {
  const parsed = objectOf(args, ['data']);
  if (!parsed.ok) {
    return parsed;
  }
  const data = parsed.value['data'];
  if (typeof data !== 'string' || data.trim() === '') {
    return { ok: false, error: '"data" must be a text that is not empty.' };
  }
  return { ok: true, value: { data } };
}

export function parseLanguagesArgs(args: unknown): Parsed<Record<string, never>> {
  const parsed = objectOf(args, []);
  return parsed.ok ? { ok: true, value: {} } : parsed;
}

export function parseOpenEditorArgs(args: unknown): Parsed<{ content: string; language: string }> {
  const parsed = objectOf(args, ['content', 'language']);
  if (!parsed.ok) {
    return parsed;
  }
  const { content = '', language = DEFAULT_LANGUAGE } = parsed.value;
  if (typeof content !== 'string') {
    return { ok: false, error: '"content" must be a text.' };
  }
  if (typeof language !== 'string' || language === '') {
    return { ok: false, error: '"language" must be the id of a language, for example "python".' };
  }
  return { ok: true, value: { content, language } };
}

export function textStats(text: string): { lines: number; characters: number } {
  return {
    lines: text.replace(/(\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/).length,
    characters: Array.from(text).length,
  };
}

/** The start of the text in one line, without links and hidden characters. */
export function previewOf(text: string): string {
  const characters = Array.from(text.replace(/\s+/g, ' ').trim());
  const start = characters.slice(0, PREVIEW_LENGTH).join('');
  return messageText(characters.length > PREVIEW_LENGTH ? `${start}…` : start);
}
