// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The OpenAPI file of a workflow file: its server and its .env files. The API client gives its own one,
// the editor of workflows looks for the file.

import path from 'node:path';

import * as vscode from 'vscode';

import { chosenServer, getDraft, selectedEnvironment } from '../api/apiState';
import { listEnvironments, readEnvironment } from '../api/dotenvFiles';
import type { RequestServer } from '../api/fill';
import { hasApiExtension } from '../api/openApiContext';
import { readOpenApi } from '../api/openapi';
import { placeOf, readInside } from '../api/realFiles';
import { type ApiServer, MAX_OPENAPI_BYTES } from '../api/types';
import type { DotenvInput } from '../prompts/resolver';
import { isOnDisk } from '../utils/folders';
import { WORKFLOWS_EXTENSION } from './workflowService';

export interface OpenApiSource {
  uri: vscode.Uri;
  /** The one that the user chose in the client, else the first one of the file. */
  server(): Promise<RequestServer | undefined>;
  /** The chosen .env file, and its name. '' = Default. */
  dotenv(): Promise<{ input: DotenvInput; name: string | undefined }>;
}

/** The files that can belong to a workflow file, the best one first. */
export function openApiFilesOf(uri: vscode.Uri, link: string | undefined): vscode.Uri[] {
  if (link !== undefined) {
    // Only relative: "https://..." and "/etc" are no links to a file of the user.
    return /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(link) || link.includes('\0')
      ? []
      : [vscode.Uri.joinPath(uri, '..', ...link.split('/'))];
  }
  return neighborsOf(uri);
}

/** The OpenAPI files that have the name of a workflow file. */
export function neighborsOf(uri: vscode.Uri): vscode.Uri[] {
  const name = path.posix.basename(uri.path).slice(0, -WORKFLOWS_EXTENSION.length);
  return ['.yaml', '.yml', '.json'].map((ending) => vscode.Uri.joinPath(uri, '..', name + ending));
}

/** Finds the OpenAPI file with its choices in the client. Nothing outside of "root" is read. */
export class OpenApiFinder {
  /** The servers of the last text: a big file takes long to read. */
  private last: { text: string; servers: ApiServer[] } | undefined;

  constructor(private readonly state: vscode.Memento) {}

  async find(
    uri: vscode.Uri,
    link: string | undefined,
    root: vscode.Uri | undefined,
  ): Promise<OpenApiSource | undefined> {
    if (!root || !isOnDisk(uri)) {
      return undefined;
    }
    for (const file of openApiFilesOf(uri, link)) {
      if (hasApiExtension(file) && (await placeOf(root, file)).status === 'inside') {
        return this.sourceOf(file, root);
      }
    }
    return undefined;
  }

  private sourceOf(file: vscode.Uri, root: vscode.Uri): OpenApiSource {
    // The client uses this key too.
    const key = file.toString();
    return {
      uri: file,
      server: async () => chosenServer(getDraft(this.state, key), await this.servers(file, root)),
      dotenv: async () => {
        const folder = vscode.Uri.joinPath(file, '..');
        const names = await listEnvironments(folder);
        const name = selectedEnvironment(this.state, key, names);
        return { input: await readEnvironment(folder, name, names.length > 0), name };
      },
    };
  }

  private async servers(file: vscode.Uri, root: vscode.Uri): Promise<ApiServer[]> {
    // An unreadable file is like a file without servers: the run says that there is none.
    const read = await readInside(root, file, MAX_OPENAPI_BYTES).catch(() => undefined);
    if (read?.status !== 'read') {
      return [];
    }
    if (this.last?.text !== read.text) {
      // The servers are never in another file, so no "$ref" is read.
      const name = path.posix.basename(file.path);
      const api = await readOpenApi(read.text, name, () => Promise.resolve(undefined));
      this.last = { text: read.text, servers: api.ok ? api.document.info.servers : [] };
    }
    return this.last.servers;
  }
}
