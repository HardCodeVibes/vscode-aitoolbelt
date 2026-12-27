// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The history of one tab: its list, the entry that the view shows, and what the user can do with an entry.

import * as vscode from 'vscode';

import { isOnDisk } from '../utils/folders';
import { warn } from './dialogs';
import { type EntryMessage, entryMessage, isBodyReplaced } from './entryView';
import type { HistoryStore } from './historyStore';
import type { ApiToWebview } from './protocol';
import {
  kindOf,
  responseText,
  type SaveChoice,
  saveBytes,
  saveName,
  wholeText,
} from './responseView';
import type { HistoryEntry } from './types';

export class EntryActions {
  private shown: EntryMessage | undefined;

  constructor(
    private readonly fileKey: string,
    /** The folder of the OpenAPI file. */
    private readonly folder: vscode.Uri,
    private readonly store: HistoryStore,
    private readonly post: (message: ApiToWebview) => void,
  ) {}

  /** For a new page: the list, and the entry that the last page showed. */
  async start(): Promise<void> {
    await this.postList();
    if (this.shown) {
      this.post(this.shown);
    }
  }

  /** The result of a send. */
  async showNew(message: EntryMessage): Promise<void> {
    this.shown = message;
    await this.postList();
    this.post(message);
  }

  async postList(): Promise<void> {
    this.post({ type: 'history', lines: await this.store.list(this.fileKey) });
  }

  /** Another window can delete an entry that is still in the list here. */
  async read(id: string): Promise<HistoryEntry | undefined> {
    const entry = await this.store.read(this.fileKey, id);
    if (!entry) {
      warn(vscode.l10n.t('This entry is no longer in the history.'));
      await this.postList();
    }
    return entry;
  }

  async open(id: string): Promise<void> {
    // The newest one can have a body that could not be stored.
    if (this.shown?.line.id !== id) {
      const entry = await this.read(id);
      if (!entry) {
        return;
      }
      this.shown = entryMessage(vscode.l10n, entry);
    }
    this.post(this.shown);
  }

  /** Without an id: all entries. */
  async delete(id?: string): Promise<void> {
    await this.store.delete(this.fileKey, id);
    if (id === undefined || this.shown?.line.id === id) {
      this.shown = undefined;
    }
    await this.postList();
  }

  async clear(): Promise<void> {
    const clear = vscode.l10n.t('Clear History');
    const answer = await vscode.window.showWarningMessage(
      vscode.l10n.t('Delete all requests and responses in the history of this file?'),
      { modal: true },
      clear,
    );
    if (answer === clear) {
      await this.delete();
    } else {
      // The page waits for the answer. The same list says that nothing was deleted.
      await this.postList();
    }
  }

  async save(id: string, choice: SaveChoice): Promise<void> {
    const response = (await this.read(id))?.response;
    if (!response || (choice !== 'headers' && this.isBodyMissing(response))) {
      return;
    }
    const contentType = response.headers.find(([name]) => /^content-type$/i.test(name))?.[1];
    const name = saveName(response.url, choice, contentType);
    const folder = isOnDisk(this.folder)
      ? this.folder
      : vscode.workspace.workspaceFolders?.[0]?.uri;
    const target = await vscode.window.showSaveDialog({
      title: vscode.l10n.t('Save Response'),
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder, name) } : {}),
    });
    if (!target) {
      return;
    }
    if (target.toString() === this.fileKey) {
      warn(vscode.l10n.t('The API client never changes the OpenAPI file. Choose another file.'));
      return;
    }
    await vscode.workspace.fs.writeFile(target, saveBytes(response, choice));
  }

  async openResponse(id: string): Promise<void> {
    const response = (await this.read(id))?.response;
    if (!response || this.isBodyMissing(response)) {
      return;
    }
    const { headers, body } = response;
    const { kind, pretty, cut } = responseText(headers, body);
    const content = cut ? wholeText(headers, body) : pretty;
    if (kind === 'binary' || content === undefined) {
      warn(vscode.l10n.t('The response is no text. Save it to a file.'));
      return;
    }
    const type = headers.find(([name]) => /^content-type$/i.test(name))?.[1] ?? '';
    const language = kindOf(type);
    const document = await vscode.workspace.openTextDocument({
      content,
      language: language === 'text' || language === 'binary' ? 'plaintext' : language,
    });
    await vscode.window.showTextDocument(document, { preview: false });
  }

  private isBodyMissing(response: NonNullable<HistoryEntry['response']>): boolean {
    if (!isBodyReplaced(response)) {
      return false;
    }
    warn(
      vscode.l10n.t(
        'The body could not be stored: hiding the secret values in it takes too long. You can still save the headers.',
      ),
    );
    return true;
  }
}
