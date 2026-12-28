// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The workflow files of .aitools/api that link to the OpenAPI file of the client. Agents make them when
// that file is outside of .aitools. The client lists them, and the editor of workflows opens them.

import * as vscode from 'vscode';

import { workflowPlaces } from '../api/agentApiFiles';
import { showError } from '../api/dialogs';
import { environmentOfFile } from '../api/places';
import { cut } from '../api/schemaText';
import { WorkQueue } from '../archives/workQueue';
import type { AgentFileKind } from '../environment/agentFiles';
import { AITOOLS_CONTAINER_FOLDER } from '../environment/agentPaths';
import { findEnvironmentFolders } from '../environment/detection';
import { fileKey } from '../utils/folders';
import { agentPlaceOf, WORKFLOW_FILES } from './agent/workflowFiles';
import { type LinkedFileView, WORKFLOWS_VIEW_TYPE, type WorkflowsToWebview } from './protocol';
import { neighborOf } from './workflowService';

const LINKED_FILES: AgentFileKind = { ...WORKFLOW_FILES, onlyFirstFolder: true };
/** Characters of a title. An agent can write a very long one. */
const MAX_TITLE_LENGTH = 200;
/** Titles of one file. They are the name of its button. */
const MAX_TITLES = 5;
/** An agent often writes several files together. */
const REFRESH_DELAY_MS = 200;

interface LinkedFile extends LinkedFileView {
  uri: vscode.Uri;
}

/** Without the neighbor file of the OpenAPI file: the client shows its workflows already. */
export async function linkedFiles(
  environment: vscode.Uri,
  openApi: vscode.Uri,
): Promise<LinkedFile[]> {
  const [openApiKey, neighborKey] = await Promise.all([
    fileKey(openApi),
    fileKey(neighborOf(openApi)),
  ]);
  const files: LinkedFile[] = [];
  for (const place of await workflowPlaces(environment, LINKED_FILES)) {
    if (place.openApi.includes(openApiKey) && (await fileKey(place.uri)) !== neighborKey) {
      files.push({
        uri: place.uri,
        name: place.containerPath.slice((AITOOLS_CONTAINER_FOLDER + '/api/').length),
        titles: place.titles.slice(0, MAX_TITLES).map((title) => cut(title, MAX_TITLE_LENGTH)),
        more: Math.max(place.titles.length - MAX_TITLES, 0),
      });
    }
  }
  return files;
}

/** The list of one tab of the client. It reads and watches nothing before a page asks for it. */
export class LinkedFileList implements vscode.Disposable {
  private readonly queue = new WorkQueue();
  /** As the page has them: it opens a file by its place in the list. */
  private files: LinkedFile[] = [];
  private isStarted = false;
  private isDisposed = false;
  private timer: NodeJS.Timeout | undefined;
  private watched: { environment: string; watcher: vscode.Disposable } | undefined;

  constructor(
    private readonly openApi: vscode.Uri,
    private readonly post: (message: WorkflowsToWebview) => void,
  ) {}

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.timer);
    this.watched?.watcher.dispose();
  }

  /** A new page: it has no list yet. */
  async start(): Promise<void> {
    this.isStarted = true;
    await this.queue.change(() => this.update());
  }

  refresh(): void {
    if (!this.isStarted || this.isDisposed) {
      return;
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.queue
        .change(() => this.update())
        .catch((error: unknown) => {
          if (!this.isDisposed) {
            showError(error);
          }
        });
    }, REFRESH_DELAY_MS);
  }

  /** The list can change in the moment of the click. Then the page gets the new one, and nothing opens. */
  async open(
    index: number,
    name: string,
    viewColumn: vscode.ViewColumn | undefined,
  ): Promise<void> {
    const file = this.files[index];
    if (file?.name !== name) {
      await this.queue.change(() => this.update());
      return;
    }
    await vscode.commands.executeCommand(
      'vscode.openWith',
      file.uri,
      WORKFLOWS_VIEW_TYPE,
      viewColumn,
    );
  }

  private async update(): Promise<void> {
    const environment = environmentOfFile(await findEnvironmentFolders(), this.openApi)?.uri;
    // Before the files are read, so no change is missed.
    this.watch(environment);
    const files = environment ? await linkedFiles(environment, this.openApi) : [];
    const isVisibleToAgents =
      !environment || (await agentPlaceOf(neighborOf(this.openApi))) !== undefined;
    if (this.isDisposed) {
      return;
    }
    this.files = files;
    this.post({
      type: 'linked',
      files: files.map(({ name, titles, more }) => ({ name, titles, more })),
      isVisibleToAgents,
    });
  }

  private watch(environment: vscode.Uri | undefined): void {
    if (this.isDisposed || this.watched?.environment === environment?.toString()) {
      return;
    }
    this.watched?.watcher.dispose();
    this.watched = undefined;
    if (!environment) {
      return;
    }
    // All names: when a folder is deleted, there is no event for its files.
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(environment, 'workspace/.aitools/api/**'),
    );
    const changed = (): void => {
      this.refresh();
    };
    watcher.onDidCreate(changed);
    watcher.onDidChange(changed);
    watcher.onDidDelete(changed);
    this.watched = { environment: environment.toString(), watcher };
  }
}
