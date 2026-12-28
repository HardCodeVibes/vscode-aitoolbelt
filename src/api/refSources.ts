// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The files that an OpenAPI file reads through "$ref": reads them, and says when one changes.

import * as vscode from 'vscode';

import { isInsideFolder } from '../bridge/tools';
import { isOnDisk } from '../utils/folders';
import { readInside } from './realFiles';
import type { ReadRef } from './refs';
import { MAX_OPENAPI_BYTES } from './types';

/**
 * The file of a "$ref". The path is relative to the folder of the file and can have "../". undefined: it
 * is outside of "root", or no real path can be checked.
 */
export function refUri(
  file: vscode.Uri,
  root: vscode.Uri,
  relativePath: string,
): vscode.Uri | undefined {
  if (!isOnDisk(file) || relativePath.includes('\0')) {
    return undefined;
  }
  const uri = vscode.Uri.joinPath(file, '..', ...relativePath.split('/'));
  return isInsideFolder(root.fsPath, uri.fsPath) ? uri : undefined;
}

export class RefSources implements vscode.Disposable {
  /** All files that were asked for, also missing ones. */
  private readonly files = new Set<string>();
  private readonly watchers = new Map<string, vscode.Disposable>();
  private isDisposed = false;

  /** Nothing outside of "root" is read. Without a root, nothing is read at all. */
  constructor(
    private readonly file: vscode.Uri,
    private readonly root: () => vscode.Uri | undefined,
    private readonly changed: () => void,
  ) {}

  dispose(): void {
    this.isDisposed = true;
    this.watchers.forEach((watcher) => {
      watcher.dispose();
    });
    this.watchers.clear();
  }

  readonly read: ReadRef = async (relativePath) => {
    const root = this.root();
    const uri = root && refUri(this.file, root, relativePath);
    if (!uri) {
      return undefined;
    }
    this.watch(uri);
    const result = await readInside(root, uri, MAX_OPENAPI_BYTES);
    if (result.status !== 'read') {
      return undefined;
    }
    this.watch(result.realUri);
    return result.text;
  };

  private watch(uri: vscode.Uri): void {
    if (this.isDisposed) {
      return;
    }
    this.files.add(uri.toString());
    const folder = vscode.Uri.joinPath(uri, '..');
    const key = folder.toString();
    if (this.watchers.has(key)) {
      return;
    }
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, '*'),
    );
    const check = (changedUri: vscode.Uri): void => {
      if (this.files.has(changedUri.toString())) {
        this.changed();
      }
    };
    watcher.onDidCreate(check);
    watcher.onDidChange(check);
    watcher.onDidDelete(check);
    this.watchers.set(key, watcher);
  }
}
