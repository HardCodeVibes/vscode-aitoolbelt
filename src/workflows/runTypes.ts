// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The types of a run, and what the runner needs from the extension. No vscode import. */

import type { ApiRequest } from '../api/build';
import type { SendOptions } from '../api/send';
import type { ApiResponse } from '../api/types';
import type { UploadFile } from '../prompts/resolver';
import type { ScriptHost, ScriptJob, ScriptResult } from './engine/client';
import type { StepRun } from './runData';
import type { Workflow } from './types';
import type { WorkflowFields } from './workflowFields';

export type { ScriptRequestRun, StepRun, StepState, WorkflowRun } from './runData';

export const RUN_LIMITS = {
  /** The whole run, without the time of open questions. */
  runMs: 600_000,
  /** console.log and print of one step. */
  logLines: 1000,
  logBytes: 1024 * 1024,
} as const;

export interface RunHost {
  send(request: ApiRequest, options: SendOptions): Promise<ApiResponse>;
  /** Never rejects. It ends the Worker when the signal aborts. */
  runScript(job: ScriptJob, host: ScriptHost, signal: AbortSignal): Promise<ScriptResult>;
  /** May the secrets of this request go to its host? The time of the run stands still until then. */
  agree(
    request: ApiRequest,
    values: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<boolean>;
  /**
   * After each change of a step, for the view. "steps" has the steps that started. The state of the
   * step "running" is not known yet: ignore it.
   */
  progress(steps: readonly StepRun[], running: string | undefined): void;
  /**
   * Gets each request of a script before it is sent, and again with its answer: the run does not have them.
   * "mask" hides the values of fields in a text like in the run, at the end of the run too. It must not throw.
   */
  exchanged?(mask: (text: string) => string, request: ApiRequest, response?: ApiResponse): void;
  /**
   * Gets each signature that a script made with a secret as key. Who has it can use it like a password for the
   * signed text, and can find a short secret by trying all values. It must not throw.
   */
  signed?(signature: string): void;
  now(): number;
}

export interface RunInput {
  workflow: Workflow;
  server?: string;
  /** Scheme, host and port of all hosts that the run may call. */
  hosts: readonly string[];
  upTo?: string;
  signal: AbortSignal;
  /** The full values, also of secrets. */
  values: Readonly<Record<string, string>>;
  /** The files of "upload" fields. They have host paths: never store, show or post them. */
  uploads: ReadonlyMap<string, UploadFile>;
  fields: WorkflowFields;
}

/** A problem with a clear text. It can have hidden values until the runner masks it. */
export class StepError extends Error {
  override readonly name = 'StepError';

  constructor(
    message: string,
    readonly line?: number,
    /** See StepRun. */
    readonly internal?: true,
  ) {
    super(message);
  }
}
