// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import type * as vscode from 'vscode';

import { fileKey } from '../utils/folders';
import type { ReadWorkflows } from './format';
import { coveredServer, hostsOfWorkflow } from './hosts';
import { workflowHash } from './revision';
import type { Workflow } from './types';
import type { Surroundings } from './workflowInput';
import type { ReviewTarget, WorkflowParts } from './workflowParts';

/** A workflow file that was read, with everything that it uses from outside. */
export interface FileInPlace extends Extract<ReadWorkflows, { ok: true }> {
  around: Surroundings;
}

/** What an approval of this workflow covers. "server" is the result of "filledServer" for it. */
export async function reviewTargetOf(
  { approvals }: WorkflowParts,
  uri: vscode.Uri,
  workflow: Workflow,
  { file, raw, around }: FileInPlace,
  server: string | undefined,
): Promise<ReviewTarget> {
  const key = await fileKey(uri);
  const hash = workflowHash(workflow, raw);
  const { hosts } = hostsOfWorkflow(workflow, server);
  const fileServer = coveredServer(workflow, file.server);
  return {
    uri,
    key,
    workflow,
    hash,
    hosts,
    ...(around.server === undefined
      ? {}
      : { server: around.server.text, serverSource: around.server.source }),
    ...(fileServer === undefined ? {} : { fileServer }),
    state: approvals.check(key, workflow.id, hash, hosts),
  };
}
