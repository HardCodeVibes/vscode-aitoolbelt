// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { COPY_FORMATS, type CopyFormat } from './copyAs/formats';

/**
 * What the API client remembers, by the URI of the OpenAPI file. The text of a draft has only placeholders,
 * never the value of a secret. Values of normal fields are in promptState.ts.
 */

const KEY_DRAFTS = 'aitoolbelt.api.drafts';
const KEY_ENVIRONMENTS = 'aitoolbelt.api.environments';
const KEY_COPY_FORMAT = 'aitoolbelt.api.copyFormat';

export interface Draft {
  text: string;
  /** Only when the user chose one. */
  server?: string;
  endpointId?: string;
}

function readMap(state: vscode.Memento, key: string): Record<string, unknown> {
  const value = state.get<unknown>(key);
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function getDraft(state: vscode.Memento, fileKey: string): Draft | undefined {
  const value = readMap(state, KEY_DRAFTS)[fileKey];
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { text, server, endpointId } = value as Partial<Record<keyof Draft, unknown>>;
  return typeof text === 'string'
    ? {
        text,
        ...(typeof server === 'string' ? { server } : {}),
        ...(typeof endpointId === 'string' ? { endpointId } : {}),
      }
    : undefined;
}

export function setDraft(state: vscode.Memento, fileKey: string, draft: Draft): Thenable<void> {
  return state.update(KEY_DRAFTS, { ...readMap(state, KEY_DRAFTS), [fileKey]: draft });
}

/** The chosen .env file: '' = Default. undefined: the user chose none. */
export function getEnvironment(state: vscode.Memento, fileKey: string): string | undefined {
  const value = readMap(state, KEY_ENVIRONMENTS)[fileKey];
  return typeof value === 'string' ? value : undefined;
}

export function setEnvironment(
  state: vscode.Memento,
  fileKey: string,
  name: string,
): Thenable<void> {
  return state.update(KEY_ENVIRONMENTS, { ...readMap(state, KEY_ENVIRONMENTS), [fileKey]: name });
}

/** The last format of "Copy As", for all files. */
export function getCopyFormat(state: vscode.Memento): CopyFormat {
  const value = state.get<unknown>(KEY_COPY_FORMAT);
  return COPY_FORMATS.find((format) => format === value) ?? 'curl';
}

export function setCopyFormat(state: vscode.Memento, format: CopyFormat): Thenable<void> {
  return state.update(KEY_COPY_FORMAT, format);
}
