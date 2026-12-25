// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The parts of an edit of a CSV or TSV file that need VS Code.

import * as vscode from 'vscode';

import { canEncode } from './csv/checks';
import { joinChanges, type TextChange } from './csv/edit';
import { type Delimiter, DELIMITERS } from './csv/parse';
import { delimiterName } from './texts';

/** VS Code needs long for a very large number of changes. */
const MAX_CHANGES = 10_000;

export function warn(text: string): void {
  void vscode.window.showWarningMessage(text);
}

/** The size of the text in the file. Undefined: the encoding cannot store it. */
export async function storedSize(text: string, encoding: string): Promise<number | undefined> {
  let size = 0;
  const isStorable = await canEncode(
    text,
    async (value) => {
      const bytes = await vscode.workspace.encode(value, { encoding });
      size = bytes.length;
      return bytes;
    },
    (bytes) => vscode.workspace.decode(bytes, { encoding }),
  );
  return isStorable ? size : undefined;
}

/** Has no "await" before `applyEdit`: the caller has just checked the text. */
export async function applyChanges(
  document: vscode.TextDocument,
  before: string,
  plan: { newText: string; changes: TextChange[] },
): Promise<boolean> {
  const changes =
    plan.changes.length > MAX_CHANGES
      ? joinChanges(before, plan.newText, plan.changes)
      : plan.changes;
  const edit = new vscode.WorkspaceEdit();
  for (const { start, end, text } of changes) {
    const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
    edit.replace(document.uri, range, text);
  }
  return vscode.workspace.applyEdit(edit);
}

/** Undefined: the user picked nothing. */
export async function askDelimiter(current: Delimiter): Promise<Delimiter | undefined> {
  const items = DELIMITERS.map((delimiter) => ({
    label: delimiterName(vscode.l10n, delimiter),
    ...(delimiter === current ? { description: vscode.l10n.t('Current') } : {}),
    delimiter,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Delimiter of This File'),
    placeHolder: vscode.l10n.t('The file does not change.'),
  });
  return picked?.delimiter;
}
