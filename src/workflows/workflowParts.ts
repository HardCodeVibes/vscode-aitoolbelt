// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// What all editors of workflows of one window share.

import * as vscode from 'vscode';

import { SecretStore } from '../api/secretStore';
import { type ApprovalState, Approvals } from './approval';
import { KnownChanges } from './knownChanges';
import type { ServerSource } from './reviewProtocol';
import { RunOpener } from './runOpener';
import { RunStore } from './runStore';
import type { Workflow } from './types';
import { WorkflowService } from './workflowService';

/** What the user must see before a workflow runs. */
export interface ReviewTarget {
  uri: vscode.Uri;
  /** The first argument of all functions of Approvals. */
  key: string;
  workflow: Workflow;
  /** The result of "workflowHash". */
  hash: string;
  /**
   * The real hosts, for Approvals. One can have a value of "dotenv", "env" or "secret" from the server,
   * so they never go to a WebView: "hostsOfWorkflow" with "server" gives the ones that can.
   */
  hosts: string[];
  /** Text like the address, with its placeholders. */
  server?: string;
  serverSource?: ServerSource;
  /** The server of the workflow file as it is written, when the workflow can use it. The hash has it. */
  fileServer?: string;
  state: ApprovalState;
}

export interface ReviewRequest extends ReviewTarget {
  /** The run was cancelled, the tab was closed or the workflow was deleted: the answer is "cancelled". */
  signal: AbortSignal;
  /** Reads the file and the hosts again. undefined: the workflow cannot be read now. */
  reload: () => Promise<ReviewTarget | undefined>;
}

/** "approved": the user agreed, and it is stored in "approvals". */
export type ShowReview = (request: ReviewRequest) => Promise<'approved' | 'cancelled'>;

export interface WorkflowParts {
  context: vscode.ExtensionContext;
  secrets: SecretStore;
  approvals: Approvals;
  /** The only writer of the files. */
  service: WorkflowService;
  /** For undo and redo, also of a change in the other editor of the file. */
  changes: KnownChanges;
  runs: RunStore;
  /** The masked copies of the runs that an agent asked for. Tools of agents read only these. */
  agentRuns: RunStore;
  /** The runs of all tabs, by file and workflow: each workflow runs only once at a time. */
  running: Set<string>;
  showReview: ShowReview;
  runOpener: RunOpener;
}

/** Call it once per window. */
export function createWorkflowParts(
  context: vscode.ExtensionContext,
  showReview: ShowReview,
): WorkflowParts {
  const approvals = new Approvals(context.workspaceState);
  return {
    context,
    secrets: new SecretStore(context.secrets),
    approvals,
    service: new WorkflowService(approvals),
    changes: new KnownChanges(),
    runs: new RunStore(vscode.Uri.joinPath(context.globalStorageUri, 'workflow-runs')),
    agentRuns: new RunStore(vscode.Uri.joinPath(context.globalStorageUri, 'workflow-agent-runs')),
    running: new Set(),
    showReview,
    runOpener: new RunOpener(),
  };
}
