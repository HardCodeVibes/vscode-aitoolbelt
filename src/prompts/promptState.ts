// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

/**
 * Data of the prompt form in `workspaceState`. Both maps are keyed by the URI of the
 * .ai-prompt file. The form never writes into the .ai-prompt file itself.
 */

const KEY_VALUES = 'aitoolbelt.promptValues';
const KEY_SCRIPTS_APPROVED = 'aitoolbelt.promptScriptsApproved';

function readMap(state: vscode.Memento, key: string): Record<string, unknown> {
  const value = state.get<unknown>(key);
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function ownValue(map: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/** The stored field values of one file (name -> value). Values that are not text are left out. */
export function getPromptValues(state: vscode.Memento, fileKey: string): Record<string, string> {
  const values = ownValue(readMap(state, KEY_VALUES), fileKey);
  const result: Record<string, string> = {};
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    return result;
  }
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'string') {
      // defineProperty, so a field named "__proto__" is a normal value.
      Object.defineProperty(result, name, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return result;
}

export function setPromptValue(
  state: vscode.Memento,
  fileKey: string,
  name: string,
  value: string,
): Thenable<void> {
  const all = readMap(state, KEY_VALUES);
  const values = getPromptValues(state, fileKey);
  Object.defineProperty(values, name, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return state.update(KEY_VALUES, { ...all, [fileKey]: values });
}

/** True after "Always Run Scripts in This File" for this file. */
export function isScriptsApproved(state: vscode.Memento, fileKey: string): boolean {
  return ownValue(readMap(state, KEY_SCRIPTS_APPROVED), fileKey) === true;
}

export function approveScripts(state: vscode.Memento, fileKey: string): Thenable<void> {
  return state.update(KEY_SCRIPTS_APPROVED, {
    ...readMap(state, KEY_SCRIPTS_APPROVED),
    [fileKey]: true,
  });
}
