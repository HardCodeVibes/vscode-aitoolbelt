// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';

import * as vscode from 'vscode';

import { RECORD_MAX_AGE_MS, isExpired, isProgressId, parseRecord } from './model';
import type { ProgressRecord } from './types';

const FOLDER = 'progress';
const ENDING = '.json';
/** Several changes in this time are one event. */
const CHANGE_DELAY_MS = 100;

/**
 * The progresses of all windows of this machine: one file per progress in the global storage of
 * the extension. The container cannot write there. Every window watches the folder.
 */
export class ProgressStore implements vscode.Disposable {
  private readonly folder: vscode.Uri;
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [];
  private records: readonly ProgressRecord[] = [];
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;
  /** Reads run one after the other, so an old read never replaces a newer one. */
  private reading: Promise<void> = Promise.resolve();
  private readonly ready: Promise<void>;

  readonly onDidChange = this.changed.event;

  constructor(context: vscode.ExtensionContext) {
    this.folder = vscode.Uri.joinPath(context.globalStorageUri, FOLDER);
    this.ready = this.start();
  }

  private async start(): Promise<void> {
    // The watcher needs an existing folder.
    await vscode.workspace.fs.createDirectory(this.folder);
    if (this.disposed) {
      return;
    }
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(this.folder, `*${ENDING}`),
    );
    const later = (): void => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.refreshLater();
      }, CHANGE_DELAY_MS);
    };
    this.disposables.push(
      watcher,
      watcher.onDidCreate(later),
      watcher.onDidChange(later),
      watcher.onDidDelete(later),
      // Not every system reports changes of other windows, for example network drives.
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) {
          this.refreshLater();
        }
      }),
    );
    this.refreshLater();
  }

  private refreshLater(): void {
    void this.refresh().catch(() => undefined);
  }

  /** The state of the last read. */
  all(): readonly ProgressRecord[] {
    return this.records;
  }

  async refresh(): Promise<void> {
    await this.ready;
    this.reading = this.reading.catch(() => undefined).then(() => this.readAll());
    await this.reading;
  }

  private async readAll(): Promise<void> {
    const names = (await vscode.workspace.fs.readDirectory(this.folder)).map(([name]) => name);
    const found = await Promise.all(
      names
        .filter((name) => name.endsWith(ENDING))
        .map((name) => this.read(name.slice(0, -ENDING.length))),
    );
    if (this.disposed) {
      return;
    }
    this.records = found.filter((record) => record !== undefined);
    this.changed.fire();
  }

  private uriOf(id: string): vscode.Uri {
    return vscode.Uri.joinPath(this.folder, id + ENDING);
  }

  /** Reads the file. Undefined when it is missing, broken, or belongs to another id. */
  async read(id: string): Promise<ProgressRecord | undefined> {
    // The id can come from an agent, so it must not become a path.
    if (!isProgressId(id)) {
      return undefined;
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(this.uriOf(id));
      const record = parseRecord(new TextDecoder().decode(bytes));
      return record?.id === id ? record : undefined;
    } catch {
      return undefined;
    }
  }

  async save(record: ProgressRecord): Promise<void> {
    await this.ready;
    // Other windows must never read a half written file.
    const temporary = vscode.Uri.joinPath(this.folder, `${randomUUID()}.tmp`);
    await vscode.workspace.fs.writeFile(
      temporary,
      new TextEncoder().encode(JSON.stringify(record)),
    );
    await vscode.workspace.fs.rename(temporary, this.uriOf(record.id), { overwrite: true });
    await this.refresh();
  }

  async remove(id: string): Promise<void> {
    await this.ready;
    if (isProgressId(id)) {
      try {
        await vscode.workspace.fs.delete(this.uriOf(id));
      } catch {
        // Another window removed it.
      }
    }
    await this.refresh();
  }

  /** Deletes what did not change for 7 days, also broken and temporary files. */
  async prune(now: number): Promise<void> {
    await this.ready;
    for (const [name] of await vscode.workspace.fs.readDirectory(this.folder)) {
      const uri = vscode.Uri.joinPath(this.folder, name);
      try {
        const record = name.endsWith(ENDING)
          ? await this.read(name.slice(0, -ENDING.length))
          : undefined;
        const old = record
          ? isExpired(record, now)
          : now - (await vscode.workspace.fs.stat(uri)).mtime >= RECORD_MAX_AGE_MS;
        if (old) {
          await vscode.workspace.fs.delete(uri);
        }
      } catch {
        // Another window was faster.
      }
    }
    await this.refresh();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.disposables.forEach((d) => {
      d.dispose();
    });
    this.changed.dispose();
  }
}
