// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The state that all windows of this computer share, as files in the global storage. No vscode:
 * the lock needs the flag "wx" of node:fs.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, watch, type FSWatcher } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { RemoteProblem } from './remoteProblem';
import {
  LOCK_MAX_AGE_MS,
  MAX_AGE_MS,
  type RemoteState,
  type SessionEntry,
  type WindowEntry,
} from './types';

const STATE = 'state.json';
const SESSIONS = 'sessions.json';
const STOPPED = 'stopped.json';
/** Not in the state: a stop deletes that. */
const INPUT = 'input.json';
const WINDOWS = 'windows';
const CODES = 'codes';
const START_LOCK = 'start.lock';
const SESSIONS_LOCK = 'sessions.lock';
const JSON_ENDING = '.json';
const TEMPORARY_ENDING = '.tmp';
const LOCK_ENDING = '.lock';
/** Of the mark of a used code: "<hash>.<end of the code>.used". */
const USED_ENDING = '.used';

/** Only the user may read tokens, session hashes and codes. */
const FILE_MODE = 0o600;
const FOLDER_MODE = 0o700;

/** A window that did not write for this time is gone for good. */
const DEAD_AGE_MS = 24 * 60 * 60_000;
const SESSIONS_WAIT_MS = 2_000;
const LOCK_PAUSE_MS = 20;
/** Several changes in this time are one call. */
const CHANGE_DELAY_MS = 100;
/** Windows refuses a file for a moment while another process uses it. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const BUSY_PAUSES_MS = [10, 20, 40, 80, 160, 320, 370];

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function whenFree<T>(work: () => Promise<T>): Promise<T> {
  for (const ms of BUSY_PAUSES_MS) {
    try {
      return await work();
    } catch (error) {
      if (!BUSY_CODES.has(codeOf(error) ?? '')) {
        throw error;
      }
      await pause(ms);
    }
  }
  return work();
}

/** Undefined only when the file is missing: a file that we can not read must not count as "off". */
async function readText(file: string): Promise<string | undefined> {
  try {
    return await whenFree(() => fs.readFile(file, 'utf8'));
  } catch (error) {
    if (codeOf(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

async function readJson(file: string): Promise<unknown> {
  const text = await readText(file);
  if (text === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Other windows must never read a half written file. */
async function writeText(file: string, text: string): Promise<void> {
  const folder = path.dirname(file);
  await fs.mkdir(folder, { recursive: true, mode: FOLDER_MODE });
  const temporary = path.join(folder, randomUUID() + TEMPORARY_ENDING);
  try {
    await fs.writeFile(temporary, text, { mode: FILE_MODE });
    await whenFree(() => fs.rename(temporary, file));
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}

async function remove(file: string): Promise<void> {
  await whenFree(() => fs.rm(file, { force: true }));
}

async function namesIn(folder: string): Promise<string[]> {
  try {
    return await fs.readdir(folder);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isOptionalText(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isState(value: unknown): value is RemoteState {
  return (
    isObject(value) &&
    value.version === 1 &&
    typeof value.port === 'number' &&
    (value.access === 'computer' || value.access === 'network') &&
    isOptionalText(value.address) &&
    isOptionalText(value.tunnel) &&
    [undefined, 'waiting', 'failed'].includes(value.forward as string | undefined) &&
    isOptionalText(value.hostId) &&
    typeof value.startedAt === 'number'
  );
}

function isWindowEntry(value: unknown): value is WindowEntry {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.port === 'number' &&
    typeof value.token === 'string' &&
    typeof value.updatedAt === 'number' &&
    typeof value.focusedAt === 'number'
  );
}

function isSession(value: unknown): value is SessionEntry {
  return (
    isObject(value) &&
    typeof value.hash === 'string' &&
    typeof value.keyHash === 'string' &&
    typeof value.device === 'string' &&
    typeof value.createdAt === 'number' &&
    typeof value.usedAt === 'number'
  );
}

export class RemoteStore {
  constructor(
    private readonly folder: string,
    private readonly now: () => number = Date.now,
  ) {}

  private file(...parts: string[]): string {
    return path.join(this.folder, ...parts);
  }

  async readState(): Promise<RemoteState | undefined> {
    const value = await readJson(this.file(STATE));
    return isState(value) ? value : undefined;
  }

  /** Undefined turns the remote control off: also removes codes, keeps sessions. */
  async writeState(state: RemoteState | undefined): Promise<void> {
    if (state) {
      await writeText(this.file(STATE), JSON.stringify(state));
      return;
    }
    await remove(this.file(STATE));
    await this.removeCodes();
  }

  async removeCodes(): Promise<void> {
    // The folder stays, because other windows watch it. The marks stay until the end of their code:
    // without them, a caller that uses the code right now could be a second winner.
    for (const name of await namesIn(this.file(CODES))) {
      if (!name.endsWith(USED_ENDING)) {
        await remove(this.file(CODES, name));
      }
    }
  }

  /** The user stopped it, and a window was still open at this time. */
  async stoppedAt(): Promise<number | undefined> {
    const value = await readJson(this.file(STOPPED));
    return typeof value === 'number' ? value : undefined;
  }

  async writeStopped(): Promise<void> {
    await writeText(this.file(STOPPED), JSON.stringify(this.now()));
  }

  async removeStopped(): Promise<void> {
    await remove(this.file(STOPPED));
  }

  /** May devices type in terminals? Missing or not readable means no. */
  async isInputAllowed(): Promise<boolean> {
    try {
      return (await readJson(this.file(INPUT))) === true;
    } catch {
      return false;
    }
  }

  async writeInputAllowed(isAllowed: boolean): Promise<void> {
    const file = this.file(INPUT);
    try {
      await writeText(file, JSON.stringify(isAllowed));
    } catch (error) {
      if (isAllowed) {
        throw error;
      }
      // For example a full disk. Without the file it is off too.
      await remove(file).catch(() => {
        throw error;
      });
    }
  }

  private async allWindows(): Promise<WindowEntry[]> {
    const names = await namesIn(this.file(WINDOWS));
    const values = await Promise.all(
      names
        .filter((name) => name.endsWith(JSON_ENDING))
        .map((name) => readJson(this.file(WINDOWS, name))),
    );
    return values.filter(isWindowEntry);
  }

  private isLive(entry: WindowEntry): boolean {
    return this.now() - entry.updatedAt <= MAX_AGE_MS;
  }

  /** Without entries older than MAX_AGE_MS. */
  async windows(): Promise<WindowEntry[]> {
    return (await this.allWindows()).filter((entry) => this.isLive(entry));
  }

  async writeWindow(entry: WindowEntry): Promise<void> {
    await writeText(this.file(WINDOWS, entry.id + JSON_ENDING), JSON.stringify(entry));
    for (const other of await this.allWindows()) {
      if (this.now() - other.updatedAt > DEAD_AGE_MS) {
        await remove(this.file(WINDOWS, other.id + JSON_ENDING));
      }
    }
  }

  /** For dispose. */
  removeWindowSync(id: string): void {
    try {
      rmSync(this.file(WINDOWS, id + JSON_ENDING), { force: true });
    } catch {
      // The entry gets too old by itself, and dispose must not fail.
    }
  }

  /** Is it on? A state file without a live window counts as off. */
  async isOn(ownId: string): Promise<boolean> {
    if (!(await this.readState())) {
      return false;
    }
    // After a sleep all entries are old, also the own one. That must not turn it off.
    return (await this.allWindows()).some((entry) => entry.id === ownId || this.isLive(entry));
  }

  /** Of a lock. Undefined: the owner released it just now. */
  private async ageOf(file: string): Promise<number | undefined> {
    try {
      return this.now() - (await fs.stat(file)).mtimeMs;
    } catch (error) {
      const code = codeOf(error) ?? '';
      if (code === 'ENOENT') {
        return undefined;
      }
      if (BUSY_CODES.has(code)) {
        return 0; // Another process has it open or removes it right now, so it is not old.
      }
      throw error;
    }
  }

  /** False: another window has the lock. */
  private async takeLock(file: string): Promise<boolean> {
    await fs.mkdir(this.folder, { recursive: true, mode: FOLDER_MODE });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await (await fs.open(file, 'wx', FILE_MODE)).close();
        return true;
      } catch (error) {
        // Windows says EPERM while another process removes the file.
        const held =
          codeOf(error) === 'EEXIST' || (process.platform === 'win32' && codeOf(error) === 'EPERM');
        if (!held) {
          throw error;
        }
      }
      const age = await this.ageOf(file);
      if (age !== undefined) {
        if (age <= LOCK_MAX_AGE_MS) {
          return false;
        }
        await remove(file);
      }
    }
    return false;
  }

  /** Undefined: another window has the lock. */
  async withLock<T>(work: () => Promise<T>): Promise<T | undefined> {
    const file = this.file(START_LOCK);
    if (!(await this.takeLock(file))) {
      return undefined;
    }
    try {
      return await work();
    } finally {
      await remove(file);
    }
  }

  async sessions(): Promise<SessionEntry[]> {
    const value = await readJson(this.file(SESSIONS));
    return Array.isArray(value) ? value.filter(isSession) : [];
  }

  /** An error of `change` leaves the list as it is. */
  async changeSessions(
    change: (all: readonly SessionEntry[]) => SessionEntry[] | Promise<SessionEntry[]>,
  ): Promise<void> {
    const lock = this.file(SESSIONS_LOCK);
    // The real clock: the wait must end, also when "now" is fixed.
    const end = Date.now() + SESSIONS_WAIT_MS;
    while (!(await this.takeLock(lock))) {
      if (Date.now() >= end) {
        throw new RemoteProblem('devices-locked');
      }
      await pause(LOCK_PAUSE_MS);
    }
    try {
      await writeText(this.file(SESSIONS), JSON.stringify(await change(await this.sessions())));
    } finally {
      await remove(lock);
    }
  }

  private async expiryOf(hash: string): Promise<number> {
    return Number(await readText(this.file(CODES, hash)));
  }

  async addCode(hash: string, expiresAt: number): Promise<void> {
    await writeText(this.file(CODES, hash), String(expiresAt));
    // Codes that nobody used, and the marks of used ones, would pile up.
    for (const name of await namesIn(this.file(CODES))) {
      if (name.endsWith(TEMPORARY_ENDING)) {
        continue;
      }
      const end = name.endsWith(USED_ENDING)
        ? Number(name.split('.').at(-2))
        : await this.expiryOf(name);
      if (end < this.now()) {
        await remove(this.file(CODES, name));
      }
    }
  }

  async removeCode(hash: string): Promise<void> {
    await remove(this.file(CODES, hash));
  }

  /** Not used and not too old. */
  async hasCode(hash: string): Promise<boolean> {
    return this.now() <= (await this.expiryOf(hash));
  }

  /** Only the first caller gets true, also across windows. */
  async useCode(hash: string): Promise<boolean> {
    const expiresAt = await this.expiryOf(hash);
    if (!(this.now() <= expiresAt)) {
      return false; // Too old, or not there (NaN).
    }
    try {
      // Only one caller can make the mark. Removing the code does not decide it: on macOS, several
      // callers can remove the same file at the same time, and each one is told that it worked.
      const mark = this.file(CODES, `${hash}.${String(expiresAt)}${USED_ENDING}`);
      await (await fs.open(mark, 'wx', FILE_MODE)).close();
    } catch {
      return false;
    }
    // Look again: the code can have ended before the mark was there.
    const valid = await this.hasCode(hash);
    await this.removeCode(hash);
    return valid;
  }

  watch(changed: () => void): { dispose(): void } {
    let timer: NodeJS.Timeout | undefined;
    const watchers: FSWatcher[] = [];
    const later = (_event: string, name: string | null): void => {
      // Locks and temporary files are no news. A listener that takes a lock would loop.
      if (name?.endsWith(LOCK_ENDING) || name?.endsWith(TEMPORARY_ENDING)) {
        return;
      }
      timer ??= setTimeout(() => {
        timer = undefined;
        changed();
      }, CHANGE_DELAY_MS);
    };
    const folders = [this.folder, this.file(WINDOWS), this.file(CODES)];
    try {
      // All folders first: a new folder would be news for the watcher of its parent.
      for (const folder of folders) {
        mkdirSync(folder, { recursive: true, mode: FOLDER_MODE });
      }
    } catch {
      // Then watch() below fails too, and that is handled there.
    }
    for (const folder of folders) {
      try {
        const watcher = watch(folder, later);
        // Without a listener, an error of the watcher would end the process.
        watcher.on('error', () => {
          watcher.close();
        });
        watchers.push(watcher);
      } catch {
        // Not every system can watch. The windows also look again on a timer.
      }
    }
    return {
      dispose: () => {
        clearTimeout(timer);
        watchers.forEach((watcher) => {
          watcher.close();
        });
      },
    };
  }
}
