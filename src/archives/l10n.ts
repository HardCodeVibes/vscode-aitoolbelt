// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the part of vscode.l10n that the archive code uses. Tests and modules without the vscode
// API use ENGLISH.

export interface L10n {
  t(message: string, ...args: (string | number)[]): string;
}

export const ENGLISH: L10n = {
  t: (message, ...args) =>
    message.replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match)),
};

/** A text for the user. Each text is a literal in an l10n.t call. */
export type LocalText = (l10n: L10n) => string;

/** The message is in English. errorText() in texts.ts gives the text in the language of the user. */
export class LocalError extends Error {
  readonly text: LocalText;

  constructor(text: string | LocalText) {
    super(typeof text === 'string' ? text : text(ENGLISH));
    this.name = 'LocalError';
    this.text = typeof text === 'string' ? () => text : text;
  }
}
