// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash, randomUUID } from 'node:crypto';

import * as vscode from 'vscode';

import { type ApiResponse, ENTRY_ID, type HistoryEntry, type HistoryLine } from './types';

export type { HistoryEntry, HistoryLine } from './types';

/** Per OpenAPI file. */
const MAX_ENTRIES = 100;
const MAX_BYTES = 100 * 1024 * 1024;
const ENTRY = '.json';
const BODY = '.body';
const TEMPORARY = '.tmp';
/** The last time that a Date can have. */
const MAX_TIME = 8.64e15;
/** Ids with a later time are not from this extension. */
const MAX_ID_TIME = MAX_TIME + 1e12;
/** Another window can still write files that are younger. */
const MAX_WRITE_MS = 3_600_000;

/** The JSON file of an entry. The body is in its own file, but only when it is not empty. */
type StoredEntry = Omit<HistoryEntry, 'response'> & {
  response?: Omit<ApiResponse, 'body'> & { size: number };
};

/**
 * The requests and responses of all windows of this machine: one folder per OpenAPI file, and two files
 * per entry. It knows nothing about secrets: the caller hides them before.
 */
export class HistoryStore {
  /** The time in the newest id of each folder. */
  private readonly newest = new Map<string, number>();
  /** Ids are given in the order of the calls. */
  private lastId: Promise<unknown> = Promise.resolve();

  /** "folder" is <globalStorage>/api-history. */
  constructor(private readonly folder: vscode.Uri) {}

  /** The newest entry first. Broken files are left out. */
  async list(fileKey: string): Promise<HistoryLine[]> {
    const folder = this.folderOf(fileKey);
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
    const folder = this.folderOf(fileKey);
    const entry = await readEntry(folder, id);
    if (!entry?.response) {
      return entry as HistoryEntry | undefined;
    }
    const { size, ...head } = entry.response;
    const body = size === 0 ? new Uint8Array() : await readFile(folder, id + BODY);
    return body?.length === size ? { ...entry, response: { ...head, body } } : undefined;
  }

  /** Returns the id. After it, the oldest entries over the limits are deleted. */
  async add(fileKey: string, entry: Omit<HistoryEntry, 'id'>): Promise<string> {
    const folder = this.folderOf(fileKey);
    const at = entry.at >= 0 && entry.at <= MAX_TIME ? entry.at : Date.now();
    const id = await this.nextId(folder, Math.trunc(at));
    const temporary = vscode.Uri.joinPath(folder, id + TEMPORARY);
    const body = entry.response?.body ?? new Uint8Array();
    try {
      // The JSON file comes last and at once, so an entry in the list is always complete.
      if (body.length > 0) {
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, id + BODY), body);
      }
      const json = new TextEncoder().encode(JSON.stringify(toStored(id, { ...entry, at })));
      await vscode.workspace.fs.writeFile(temporary, json);
      await vscode.workspace.fs.rename(temporary, vscode.Uri.joinPath(folder, id + ENTRY));
    } catch (error) {
      await Promise.allSettled([remove(folder, id + TEMPORARY), remove(folder, id + BODY)]);
      throw error;
    }
    try {
      await cleanUp(folder, await idsOverLimit(folder, id));
    } catch {
      // The entry is stored. The next one tries it again.
    }
    return id;
  }

  /** Without an id: all entries of this file. */
  async delete(fileKey: string, id?: string): Promise<void> {
    const folder = this.folderOf(fileKey);
    if (id === undefined) {
      await cleanUp(folder, idsOf(await namesIn(folder)));
    } else if (ENTRY_ID.test(id)) {
      await removeEntry(folder, id);
    }
  }

  /**
   * The time in an id is only for the order. It is always later than all others, so a new entry is the newest
   * one, also after entries of a clock that was ahead.
   */
  private nextId(folder: vscode.Uri, at: number): Promise<string> {
    const result = this.lastId.then(async () => {
      await vscode.workspace.fs.createDirectory(folder);
      const [newest] = idsOf(await namesIn(folder));
      const last = Math.max(
        newest === undefined ? -1 : timeOf(newest),
        this.newest.get(folder.path) ?? -1,
      );
      const time = Math.max(at, last + 1);
      this.newest.set(folder.path, time);
      return `${time}-${randomUUID()}`;
    });
    this.lastId = result.catch(() => undefined);
    return result;
  }

  private folderOf(fileKey: string): vscode.Uri {
    const name = createHash('sha256').update(fileKey, 'utf8').digest('hex');
    return vscode.Uri.joinPath(this.folder, name);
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
    ...(response === undefined
      ? {}
      : {
          response: {
            httpVersion: response.httpVersion,
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
            durationMs: response.durationMs,
            url: response.url,
            redirects: response.redirects,
            size: response.body.length,
          },
        }),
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

/** The ids of all entries, the newest first. */
function idsOf(names: Iterable<string>): string[] {
  return [...names]
    .filter((name) => name.endsWith(ENTRY))
    .map((name) => name.slice(0, -ENTRY.length))
    .filter((id) => ENTRY_ID.test(id) && timeOf(id) <= MAX_ID_TIME)
    .sort(newestFirst);
}

function newestFirst(a: string, b: string): number {
  return timeOf(b) - timeOf(a) || (a < b ? 1 : -1);
}

function timeOf(id: string): number {
  return Number(id.split('-', 1)[0]);
}

/**
 * Never the new entry, and never a later one: another window can add it at the same time, and then cleans up
 * itself. So two windows cannot delete the entries of each other.
 */
async function idsOverLimit(folder: vscode.Uri, newId: string): Promise<string[]> {
  const older = idsOf(await namesIn(folder)).filter(
    (id) => newestFirst(newId, id) < 0 && id !== newId,
  );
  const ids = [newId, ...older];
  const sizes = await Promise.all(
    ids.map(async (id) => {
      const files = [id + ENTRY, id + BODY].map((name) => statOf(folder, name));
      return (await Promise.all(files)).reduce((sum, stat) => sum + (stat?.size ?? 0), 0);
    }),
  );
  let total = 0;
  return ids.filter((_, index) => {
    total += sizes[index] ?? 0;
    return index >= MAX_ENTRIES || (index > 0 && total > MAX_BYTES);
  });
}

/** Deletes these entries, and what a window left behind that was closed while it wrote. */
async function cleanUp(folder: vscode.Uri, ids: readonly string[]): Promise<void> {
  await Promise.all(ids.map((id) => removeEntry(folder, id)));
  const names = new Set(await namesIn(folder));
  const left = [...names].filter(
    (name) =>
      name.endsWith(TEMPORARY) ||
      (name.endsWith(BODY) && !names.has(name.slice(0, -BODY.length) + ENTRY)),
  );
  await Promise.all(
    left.map(async (name) => {
      const stat = await statOf(folder, name);
      if (stat && Date.now() - stat.mtime > MAX_WRITE_MS) {
        await remove(folder, name);
      }
    }),
  );
}

/** First the JSON file, so the list never has an entry without its body. */
async function removeEntry(folder: vscode.Uri, id: string): Promise<void> {
  await remove(folder, id + ENTRY);
  await remove(folder, id + BODY);
}

/** No error when the file is not there: another window can be faster. */
async function remove(folder: vscode.Uri, name: string): Promise<void> {
  try {
    await vscode.workspace.fs.delete(vscode.Uri.joinPath(folder, name));
  } catch (error) {
    if (await statOf(folder, name)) {
      throw error;
    }
  }
}

async function statOf(folder: vscode.Uri, name: string): Promise<vscode.FileStat | undefined> {
  try {
    return await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, name));
  } catch {
    return undefined;
  }
}

async function namesIn(folder: vscode.Uri): Promise<string[]> {
  const read = async () => (await vscode.workspace.fs.readDirectory(folder)).map(([name]) => name);
  try {
    return await read();
  } catch {
    // Without a history there is no folder. But another window can have made it right now.
    return (await statOf(folder, '')) ? read() : [];
  }
}

async function readFile(folder: vscode.Uri, name: string): Promise<Uint8Array | undefined> {
  try {
    return await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder, name));
  } catch {
    // Another window deleted it.
    return undefined;
  }
}

async function readEntry(folder: vscode.Uri, id: string): Promise<StoredEntry | undefined> {
  const bytes = await readFile(folder, id + ENTRY);
  try {
    const entry: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isStored(entry) && entry.id === id ? entry : undefined;
  } catch {
    return undefined;
  }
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

function isStoredResponse(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  const { httpVersion, statusText, url, status, durationMs, redirects, size, headers } = value;
  return (
    [httpVersion, statusText, url].every(isText) &&
    [status, durationMs, redirects, size].every((item) => typeof item === 'number') &&
    Array.isArray(headers) &&
    headers.every((header) => Array.isArray(header) && header.length === 2 && header.every(isText))
  );
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
