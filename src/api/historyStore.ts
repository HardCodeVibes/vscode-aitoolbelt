// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import {
  BODY,
  EntryFolders,
  idsOf,
  isObject,
  isStoredResponse,
  isText,
  namesIn,
  readBody,
  readJson,
  type StoredResponse,
  toStoredResponse,
} from '../utils/storedEntries';
import { ENTRY_ID, type HistoryEntry, type HistoryLine } from './types';

export type { HistoryEntry, HistoryLine } from './types';

/** Per OpenAPI file. */
const LIMITS = { entries: 100, bytes: 100 * 1024 * 1024 };

/** The JSON file of an entry. The body is in its own file. */
type StoredEntry = Omit<HistoryEntry, 'response'> & { response?: StoredResponse };

/**
 * The requests and responses of all windows of this machine: one folder per OpenAPI file, and two files
 * per entry. It knows nothing about secrets: the caller hides them before.
 */
export class HistoryStore {
  private readonly folders: EntryFolders;

  /** "folder" is <globalStorage>/api-history. */
  constructor(folder: vscode.Uri) {
    this.folders = new EntryFolders(folder, LIMITS);
  }

  /** The newest entry first. Broken files are left out. */
  async list(fileKey: string): Promise<HistoryLine[]> {
    const folder = this.folders.of(fileKey);
    const names = new Set(await namesIn(folder));
    const entries = await Promise.all(idsOf(names).map((id) => readEntry(folder, id)));
    return entries.flatMap((entry) => {
      const size = entry?.response?.size ?? 0;
      return entry && (size === 0 || names.has(entry.id + BODY)) ? [lineOf(entry, size)] : [];
    });
  }

  /** undefined: the entry is not there, or it is broken. */
  async read(fileKey: string, id: string): Promise<HistoryEntry | undefined> {
    if (!ENTRY_ID.test(id)) {
      return undefined;
    }
    const folder = this.folders.of(fileKey);
    const entry = await readEntry(folder, id);
    if (!entry?.response) {
      return entry as HistoryEntry | undefined;
    }
    const { size, ...head } = entry.response;
    const body = await readBody(folder, id + BODY, size);
    return body ? { ...entry, response: { ...head, body } } : undefined;
  }

  /** Returns the id. After it, the oldest entries over the limits are deleted. */
  async add(fileKey: string, entry: Omit<HistoryEntry, 'id'>): Promise<string> {
    const body = entry.response?.body ?? new Uint8Array();
    const bodies = body.length === 0 ? [] : [{ name: (id: string) => id + BODY, bytes: body }];
    return this.folders.add(fileKey, entry.at, bodies, (id, at) =>
      // An entry with a time that is not valid gets the current one.
      toStored(id, { ...entry, at }),
    );
  }

  /** Without an id: all entries of this file. */
  async delete(fileKey: string, id?: string): Promise<void> {
    await this.folders.delete(fileKey, id);
  }
}

/** Only the known parts: the object of the caller can have more, for example secrets. */
function toStored(id: string, entry: Omit<HistoryEntry, 'id'>): StoredEntry {
  const { at, method, url, text, values, server, response, error } = entry;
  return {
    id,
    at,
    method,
    url,
    text,
    values,
    ...(server === undefined ? {} : { server }),
    ...(response === undefined ? {} : { response: toStoredResponse(response) }),
    ...(error === undefined ? {} : { error: { id: error.id, message: error.message } }),
  };
}

function lineOf(
  { id, at, method, url, server, response, error }: StoredEntry,
  size: number,
): HistoryLine {
  return {
    id,
    at,
    method,
    url,
    ...(server === undefined ? {} : { server }),
    ...(response ? { status: response.status, durationMs: response.durationMs } : {}),
    ...(error === undefined ? {} : { error }),
    size,
  };
}

async function readEntry(folder: vscode.Uri, id: string): Promise<StoredEntry | undefined> {
  const entry = await readJson(folder, id);
  return isStored(entry) && entry.id === id ? entry : undefined;
}

function isStored(value: unknown): value is StoredEntry {
  if (!isObject(value)) {
    return false;
  }
  const { id, at, method, url, text, values, server, response, error } = value;
  return (
    [id, method, url, text].every(isText) &&
    typeof at === 'number' &&
    isObject(values) &&
    Object.values(values).every(isText) &&
    (server === undefined || isText(server)) &&
    (response === undefined || isStoredResponse(response)) &&
    (error === undefined || (isObject(error) && isText(error['id']) && isText(error['message'])))
  );
}
