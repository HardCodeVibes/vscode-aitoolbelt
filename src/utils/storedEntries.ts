// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * What the two stores in globalStorage share (history of requests, runs of workflows): one folder per
 * file of the user, and per entry one JSON file and maybe files of bodies. All names of an entry start
 * with its id and a dot.
 */

import { createHash, randomUUID } from 'node:crypto';

import * as vscode from 'vscode';

import { type ApiResponse, ENTRY_ID } from '../api/types';

export const ENTRY = '.json';
export const BODY = '.body';
const TEMPORARY = '.tmp';
/** The last time that a Date can have. */
const MAX_TIME = 8.64e15;
/** Ids with a later time are not from this extension. */
const MAX_ID_TIME = MAX_TIME + 1e12;
/** Another window can still write files that are younger. */
const MAX_WRITE_MS = 3_600_000;

/** Of one folder. */
export interface EntryLimits {
  entries: number;
  bytes: number;
}

export interface EntryBody {
  /** The name of the file: the id of the entry, a dot, and BODY at the end. */
  name: (id: string) => string;
  bytes: Uint8Array;
}

/** A response as it is in a JSON file. The body is in its own file, but only when it is not empty. */
export type StoredResponse = Omit<ApiResponse, 'body'> & { size: number };

export class EntryFolders {
  /** The time in the newest id of each folder. */
  private readonly newest = new Map<string, number>();
  /** Ids are given in the order of the calls. */
  private lastId: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly root: vscode.Uri,
    private readonly limits: EntryLimits,
  ) {}

  /** The key is hashed, so it never leads out of the root. */
  of(fileKey: string): vscode.Uri {
    const name = createHash('sha256').update(fileKey, 'utf8').digest('hex');
    return vscode.Uri.joinPath(this.root, name);
  }

  /**
   * Writes a new entry and returns its id. "json" gets the id and a time that is valid. After it, the
   * oldest entries over the limits are deleted.
   */
  async add(
    fileKey: string,
    at: number,
    bodies: readonly EntryBody[],
    json: (id: string, at: number) => unknown,
  ): Promise<string> {
    const folder = this.of(fileKey);
    const time = at >= 0 && at <= MAX_TIME ? at : Date.now();
    const id = await this.nextId(folder, Math.trunc(time));
    const temporary = vscode.Uri.joinPath(folder, id + TEMPORARY);
    const written = [id + TEMPORARY];
    try {
      // The JSON file comes last and at once, so an entry in the list is always complete.
      for (const { name, bytes } of bodies) {
        written.push(name(id));
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, name(id)), bytes);
      }
      const text = new TextEncoder().encode(JSON.stringify(json(id, time)));
      await vscode.workspace.fs.writeFile(temporary, text);
      await vscode.workspace.fs.rename(temporary, vscode.Uri.joinPath(folder, id + ENTRY));
    } catch (error) {
      await Promise.allSettled(written.map((name) => remove(folder, name)));
      throw error;
    }
    try {
      await cleanUp(folder, await idsOverLimit(folder, id, this.limits));
    } catch {
      // The entry is stored. The next one tries it again.
    }
    return id;
  }

  /** Without an id: all entries of this file. */
  async delete(fileKey: string, id?: string): Promise<void> {
    const folder = this.of(fileKey);
    if (id === undefined) {
      await cleanUp(folder, idsOf(await namesIn(folder)));
    } else if (ENTRY_ID.test(id)) {
      await removeEntries(folder, [id]);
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
}

/** The ids of all entries, the newest first. */
export function idsOf(names: Iterable<string>): string[] {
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
async function idsOverLimit(
  folder: vscode.Uri,
  newId: string,
  { entries, bytes }: EntryLimits,
): Promise<string[]> {
  const names = await namesIn(folder);
  const older = idsOf(names).filter((id) => newestFirst(newId, id) < 0 && id !== newId);
  const ids = [newId, ...older];
  const sizes = await Promise.all(
    ids.map(async (id) => {
      const files = names.filter((name) => name.startsWith(id + '.'));
      const stats = await Promise.all(files.map((name) => statOf(folder, name)));
      return stats.reduce((sum, stat) => sum + (stat?.size ?? 0), 0);
    }),
  );
  let total = 0;
  return ids.filter((_, index) => {
    total += sizes[index] ?? 0;
    return index >= entries || (index > 0 && total > bytes);
  });
}

/** Deletes these entries, and what a window left behind that was closed while it wrote. */
async function cleanUp(folder: vscode.Uri, ids: readonly string[]): Promise<void> {
  await removeEntries(folder, ids);
  const names = new Set(await namesIn(folder));
  const left = [...names].filter(
    (name) => name.endsWith(TEMPORARY) || (name.endsWith(BODY) && !names.has(idIn(name) + ENTRY)),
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

/** The id of a name of a file of an entry. */
function idIn(name: string): string {
  return name.split('.', 1)[0] ?? '';
}

/** First the JSON files, so the list never has an entry without its bodies. */
async function removeEntries(folder: vscode.Uri, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await Promise.all(ids.map((id) => remove(folder, id + ENTRY)));
  const gone = new Set(ids);
  const names = (await namesIn(folder)).filter((name) => gone.has(idIn(name)));
  await Promise.all(names.map((name) => remove(folder, name)));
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

export async function namesIn(folder: vscode.Uri): Promise<string[]> {
  const read = async () => (await vscode.workspace.fs.readDirectory(folder)).map(([name]) => name);
  try {
    return await read();
  } catch {
    // Without entries there is no folder. But another window can have made it right now.
    return (await statOf(folder, '')) ? read() : [];
  }
}

/** The body of "size" bytes. undefined: the file is not there, or it is not complete. */
export async function readBody(
  folder: vscode.Uri,
  name: string,
  size: number,
): Promise<Uint8Array | undefined> {
  const body = size === 0 ? new Uint8Array() : await readFile(folder, name);
  return body?.length === size ? body : undefined;
}

/** The JSON of an entry. undefined: it is not there, or it is no JSON. */
export async function readJson(folder: vscode.Uri, id: string): Promise<unknown> {
  const bytes = await readFile(folder, id + ENTRY);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return undefined;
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

/** Only the known parts, without the body. */
export function toStoredResponse(response: ApiResponse): StoredResponse {
  return {
    httpVersion: response.httpVersion,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    durationMs: response.durationMs,
    url: response.url,
    redirects: response.redirects,
    size: response.body.length,
  };
}

export function isStoredResponse(value: unknown): value is StoredResponse {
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

export function isText(value: unknown): value is string {
  return typeof value === 'string';
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
