// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function showError(error: unknown): void {
  void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', errorText(error)));
}

export function warn(text: string): void {
  void vscode.window.showWarningMessage(text);
}
