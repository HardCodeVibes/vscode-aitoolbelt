// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Raw text (no template) from a text editor for an AI agent. Pure: no vscode import.

import { cleanForPaste } from './send';

export const MAX_RAW_TEXT_BYTES = 1_048_576;

export interface SelectedText {
  /** Offset in the document. */
  start: number;
  text: string;
}

/** The selections in document order, else the whole document. The result is cleaned. */
export function rawTextOf(documentText: string, selections: readonly SelectedText[]): string {
  const parts = selections
    .filter((selection) => selection.text !== '')
    .sort((a, b) => a.start - b.start)
    .map((selection) => selection.text);
  return cleanForPaste(parts.length > 0 ? parts.join('\n') : documentText);
}

/** Why the text cannot be sent, or undefined when it can. */
export function rawTextProblem(text: string): 'empty' | 'tooLarge' | undefined {
  if (text.trim() === '') {
    return 'empty';
  }
  return Buffer.byteLength(text, 'utf8') > MAX_RAW_TEXT_BYTES ? 'tooLarge' : undefined;
}

/**
 * Agents can run a prompt that starts with "!" as a shell command. Claude Code does this for
 * pasted text too, for example for a Markdown file that starts with an image.
 */
export function startsShellMode(text: string): boolean {
  return cleanForPaste(text).trimStart().startsWith('!');
}

/** The active editor if it shows the document, else a visible one, else the active editor. */
export function chooseEditor<T extends { uri: string }>(
  menuUri: string | undefined,
  active: T | undefined,
  visible: readonly T[],
): T | undefined {
  if (menuUri === undefined || active?.uri === menuUri) {
    return active;
  }
  return visible.find((editor) => editor.uri === menuUri) ?? active;
}
