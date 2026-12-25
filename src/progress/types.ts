// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Types and limits of a progress. Pure. */

import type { AgentId } from '../environment/agents';

export const TASK_STATUSES = ['queued', 'running', 'waiting', 'done', 'failed', 'skipped'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const PROGRESS_RESULTS = ['done', 'failed', 'cancelled'] as const;
export type ProgressResult = (typeof PROGRESS_RESULTS)[number];
export const FILE_CHANGES = ['added', 'changed', 'removed'] as const;
export type FileChange = (typeof FILE_CHANGES)[number];
export const CHECK_RESULTS = ['done', 'failed', 'skipped'] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

/** Max lengths of texts (characters) and lists (entries). */
export const LIMITS = {
  title: 100,
  tasks: 100,
  taskId: 50,
  taskTitle: 200,
  note: 300,
  summary: 5000,
  handoverText: 500,
  points: 50,
  decisions: 50,
  files: 200,
  checks: 50,
} as const;

export interface ProgressTask {
  id: string;
  title: string;
  status: TaskStatus;
  note?: string;
  url?: string;
  /** Milliseconds since 1970: the first time the task was running or waiting. */
  startedAt?: number;
  /** Milliseconds since 1970: when the task was done, failed or skipped. */
  endedAt?: number;
}

export interface ProgressEnvironment {
  /** URI of the environment folder. */
  uri: string;
  name: string;
  /** URI of the .code-workspace file of the window, if there is one. */
  workspaceFile?: string;
}

/** Content of one file of the store. Times are milliseconds since 1970. */
export interface ProgressRecord {
  version: 1;
  id: string;
  environment: ProgressEnvironment;
  agent?: AgentId;
  title: string;
  url?: string;
  tasks: ProgressTask[];
  openedAt: number;
  updatedAt: number;
  closedAt?: number;
  result?: ProgressResult;
  /** URI of the handover file. */
  handover?: string;
  /** Number of accepted updates. */
  updates: number;
}

export interface HandoverInput {
  /** Markdown. */
  summary: string;
  openPoints: string[];
  nextSteps: string[];
  decisions: { text: string; why?: string }[];
  files: { path: string; change: FileChange; note?: string }[];
  checks: { name: string; result: CheckResult; note?: string }[];
}
