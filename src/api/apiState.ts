// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { COPY_FORMATS, type CopyFormat } from './copyAs/formats';
import type { RequestServer } from './fill';
import type { ApiServer } from './types';

/**
 * What the API client remembers, by the URI of the OpenAPI file. The text of a draft has only placeholders,
 * never the value of a secret. Values of normal fields are in promptState.ts.
 */

const KEY_DRAFTS = 'aitoolbelt.api.drafts';
const KEY_ENVIRONMENTS = 'aitoolbelt.api.environments';
const KEY_OPENED = 'aitoolbelt.api.openedFiles';
const KEY_WORKFLOW_PATHS = 'aitoolbelt.api.workflowPaths';
const KEY_COPY_FORMAT = 'aitoolbelt.api.copyFormat';

const MAX_OPENED_FILES = 50;
const MAX_WORKFLOW_PATHS = 200;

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

/** The URIs of the files that the user opened in the client, the newest first. The files can be gone. */
export function openedFiles(state: vscode.Memento): string[] {
  const value = state.get<unknown>(KEY_OPENED);
  return Array.isArray(value) ? value.filter((file) => typeof file === 'string') : [];
}

export function rememberOpenedFile(state: vscode.Memento, fileKey: string): Thenable<void> {
  const others = openedFiles(state).filter((file) => file !== fileKey);
  return state.update(KEY_OPENED, [fileKey, ...others].slice(0, MAX_OPENED_FILES));
}

/** Container paths that agents got for the workflows of an OpenAPI file, by the URI of this file. */
export function givenWorkflowPaths(state: vscode.Memento): Map<string, string> {
  return new Map(
    Object.entries(readMap(state, KEY_WORKFLOW_PATHS)).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

export function rememberWorkflowPath(
  state: vscode.Memento,
  fileKey: string,
  containerPath: string,
): Thenable<void> {
  const others = [...givenWorkflowPaths(state)].filter(([file]) => file !== fileKey);
  const all = [...others, [fileKey, containerPath]].slice(-MAX_WORKFLOW_PATHS);
  return state.update(KEY_WORKFLOW_PATHS, Object.fromEntries(all));
}

/** The URIs of all files that the user worked with in the client. The files can be gone. */
export function draftFiles(state: vscode.Memento): string[] {
  return Object.keys(readMap(state, KEY_DRAFTS));
}

export function setDraft(state: vscode.Memento, fileKey: string, draft: Draft): Thenable<void> {
  return state.update(KEY_DRAFTS, { ...readMap(state, KEY_DRAFTS), [fileKey]: draft });
}

/** The server that the user chose, else the first one of the file. Only an own address is "typed". */
export function chosenServer(
  draft: Draft | undefined,
  servers: readonly ApiServer[],
): RequestServer | undefined {
  const url = draft?.server ?? servers[0]?.url ?? '';
  return url === '' ? undefined : { url, typed: !servers.some((server) => server.url === url) };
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

/**
 * The .env file that is used, from the ones that are there. A stored choice stays, also when its file is
 * gone: no other file takes its place.
 */
export function selectedEnvironment(
  state: vscode.Memento,
  fileKey: string,
  names: readonly string[],
): string | undefined {
  return getEnvironment(state, fileKey) ?? (names.includes('') ? '' : undefined);
}

/** The last format of "Copy As", for all files. */
export function getCopyFormat(state: vscode.Memento): CopyFormat {
  const value = state.get<unknown>(KEY_COPY_FORMAT);
  return COPY_FORMATS.find((format) => format === value) ?? 'curl';
}

export function setCopyFormat(state: vscode.Memento, format: CopyFormat): Thenable<void> {
  return state.update(KEY_COPY_FORMAT, format);
}
