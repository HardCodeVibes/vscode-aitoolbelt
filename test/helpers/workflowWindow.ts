// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// A window with one workflow file on the disk, and everything that a run needs without a view. The test
// mocks "vscode" with apiVscode.ts.

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type * as vscode from 'vscode';

import type { ApiResponse } from '../../src/api/types';
import { createWorkflowParts, type WorkflowParts } from '../../src/workflows/workflowParts';
import { resetApi } from './apiVscode';
import { resetUi } from './boardUiVscode';
import { host, resetHost, uriOf } from './boardVscode';
import { FakeSecretStorage } from './fakeSecretStorage';
import { makeFolders, MemoryState } from './promptVscode';

export interface WorkflowWindow {
  parts: WorkflowParts;
  uri: vscode.Uri;
  /** The folder of the workflow file. */
  folder: string;
  /** Typed values and approvals. */
  state: MemoryState;
  write: (workflows: object[], more?: object) => void;
  /** All stored text of the masked copies. */
  agentFiles: () => string;
  close: () => void;
}

export function openWorkflowWindow(): WorkflowWindow {
  resetHost();
  resetUi();
  resetApi();
  const folders = makeFolders();
  const state = new MemoryState();
  host.progress.folders = [{ uri: uriOf(folders.env), name: 'env' }];
  // "Yes" to every modal question.
  host.progress.message.mockImplementation((_kind, _text, options, button) =>
    Promise.resolve(typeof options === 'object' && options !== null ? button : undefined),
  );
  const context = {
    subscriptions: [],
    extensionUri: uriOf(folders.root),
    globalStorageUri: uriOf(folders.root, 'global'),
    workspaceState: state,
    globalState: new MemoryState(),
    secrets: new FakeSecretStorage(),
  } as never;
  const parts = createWorkflowParts(context, () => Promise.resolve('cancelled'));
  const file = path.join(folders.prompts, 'shop-api.http-workflows');
  const copies = path.join(folders.root, 'global', 'workflow-agent-runs');
  return {
    parts,
    uri: uriOf(file) as never,
    folder: folders.prompts,
    state,
    write: (workflows, more = {}) => {
      writeFileSync(file, JSON.stringify({ version: 1, ...more, workflows }));
    },
    agentFiles: () =>
      existsSync(copies)
        ? readdirSync(copies, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
            .join('\n')
        : '',
    close: () => {
      parts.service.dispose();
      rmSync(folders.root, { recursive: true, force: true });
    },
  };
}

export const jsonResponse = (value: unknown, change: Partial<ApiResponse> = {}): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', 'application/json']],
  body: new TextEncoder().encode(JSON.stringify(value)),
  durationMs: 4,
  url: 'https://api.shop.test/',
  redirects: 0,
  ...change,
});
