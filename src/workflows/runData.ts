// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The data of a run. Pure types without Node.js, so the view can use them too. */

import type { ApiResponse } from '../api/types';
import type { Json, Workflow } from './types';

export type StepState = 'passed' | 'failed' | 'cancelled' | 'skipped';

/** One request of a script, without hidden values. */
export interface ScriptRequestRun {
  method: string;
  url: string;
  status?: number;
  durationMs: number;
  error?: string;
}

/** All data is masked: it has no value of a secret and no marker of ctx.secret(). */
export interface StepRun {
  id: string;
  state: StepState;
  at: number;
  /** Without the time of open questions. */
  durationMs: number;
  /** The text that was sent. */
  request?: string;
  response?: ApiResponse;
  /** Of a script. */
  result?: Json;
  /** Of a script. */
  requests?: ScriptRequestRun[];
  debug: { name: string; value: Json }[];
  log: string[];
  /** "message" is an English detail. */
  error?: { message: string; line?: number };
}

export interface WorkflowRun {
  id: string;
  at: number;
  durationMs: number;
  /** As it ran. */
  workflow: Workflow;
  server?: string;
  state: 'passed' | 'failed' | 'cancelled';
  /** "Run to Here". */
  upTo?: string;
  steps: StepRun[];
}

export interface RunLine {
  id: string;
  /** The id of the workflow. */
  workflow: string;
  at: number;
  durationMs: number;
  state: WorkflowRun['state'];
  /** The place of the first failed step, from 0. */
  failedStep?: number;
}
