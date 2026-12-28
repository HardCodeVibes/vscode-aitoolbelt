// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Runs a checked workflow and stores the run. It has no view and shows no message, except the question before a
// secret goes to a new host. For the workflow view and for runs of agents.

import * as vscode from 'vscode';

import { secretQuestion } from '../api/secretQuestion';
import { sendRequest } from '../api/send';
import { agree, untilCancelled } from '../api/sendFlow';
import { fileKey } from '../utils/folders';
import { credentialsOf, MAX_VALUES } from './agent/agentMask';
import { maskedRun } from './agent/maskedRun';
import { runScript } from './engine/client';
import { runWorkflow } from './runner';
import type { PreparedRun } from './runPreparation';
import type { RunHost, WorkflowRun } from './runTypes';
import type { WorkflowParts } from './workflowParts';

export interface RunOptions {
  upTo?: string | undefined;
  signal: AbortSignal;
  /** The name of the agent that asked for the run. Then there is a masked copy too. */
  agent?: string;
  progress: RunHost['progress'];
}

export interface FinishedRun {
  /** The run of the user. An agent must never see it. The id is '' when it could not be stored. */
  run: WorkflowRun;
  /** The masked copy in "agentRuns". It is missing without an agent, or when it could not be made. */
  agentRunId?: string;
  /** Why the run could not be stored. */
  storeError?: unknown;
}

/** Runs a workflow once at a time in this window. 'running': another tab or an agent runs it. */
export function executeRun(
  parts: WorkflowParts,
  uri: vscode.Uri,
  run: PreparedRun,
  options: RunOptions,
): Promise<FinishedRun | 'running'> {
  return onlyOnce(parts, uri, run.input.workflow.id, () => runAndStore(parts, uri, run, options));
}

/** No other run of the workflow starts during "work". A view needs it for the time of its review too. */
export async function onlyOnce<T>(
  { running }: WorkflowParts,
  uri: vscode.Uri,
  workflow: string,
  work: () => Promise<T>,
): Promise<T | 'running'> {
  const name = JSON.stringify([await fileKey(uri), workflow]);
  if (running.has(name)) {
    return 'running';
  }
  running.add(name);
  try {
    return await work();
  } finally {
    running.delete(name);
  }
}

/** Call it only in "onlyOnce". */
export async function runAndStore(
  parts: WorkflowParts,
  uri: vscode.Uri,
  { input, environment }: PreparedRun,
  { upTo, signal, agent, progress }: RunOptions,
): Promise<FinishedRun> {
  const credentials = agent === undefined ? undefined : new ScriptCredentials();
  const host: RunHost = {
    ...hostOfRun(parts, uri, environment),
    progress,
    ...(credentials && {
      exchanged: (mask, request, response) => {
        credentials.add(mask, request, response);
      },
      signed: (signature) => {
        credentials.addSignature(signature);
      },
    }),
  };
  const finished = await runWorkflow(host, {
    ...input,
    signal,
    ...(upTo === undefined ? {} : { upTo }),
  });
  const run = { ...finished, ...(agent === undefined ? {} : { agent }) };
  const agentRunId = credentials && (await storeCopy(parts, uri, run, credentials));
  const link = agentRunId === undefined ? {} : { agentRunId };
  try {
    const id = await parts.runs.add(await fileKey(uri), { ...run, ...link });
    return { run: { ...run, ...link, id }, ...link };
  } catch (storeError) {
    if (agentRunId !== undefined) {
      // The user could not find and delete the copy without its run.
      await parts.agentRuns.delete(await fileKey(uri), agentRunId).catch(() => undefined);
    }
    return { run: { ...run, id: '' }, storeError };
  }
}

/** The real credentials of the requests of scripts, and their signatures. Only in memory: never store, log or show them. */
class ScriptCredentials {
  /** undefined: one answer could not be read, so a mask would not hide everything. */
  private values: Set<string> | undefined = new Set();
  private mask = (text: string): string => text;

  /**
   * Also as they are in the run: there, the value of a field in a token is a placeholder. Call it at the end:
   * then the mask knows all hidden values.
   */
  all(): string[] | undefined {
    return this.values && [...this.values].flatMap((value) => [value, this.mask(value)]);
  }

  /** Never throws: the script would get the error. */
  add(mask: (text: string) => string, ...exchange: Parameters<typeof credentialsOf>): void {
    this.mask = mask;
    try {
      for (const value of credentialsOf(...exchange)) {
        this.values?.add(value);
      }
    } catch {
      this.values = undefined;
    }
  }

  /** In hex or Base64. Scripts often write it in capitals or as Base64url, for example in a JWT. */
  addSignature(signature: string): void {
    // A script can make signatures without an end. The mask hides everything for so many values.
    if (this.values && this.values.size <= MAX_VALUES) {
      const short = signature.replace(/=+$/, '');
      const others = /^[\da-f]+$/.test(signature)
        ? [signature.toUpperCase()]
        : [short, short.replaceAll('+', '-').replaceAll('/', '_')];
      for (const value of [signature, ...others]) {
        this.values.add(value);
      }
    }
  }
}

/** Returns the id of the copy. undefined: it could not be made, and nothing of the run gets out. */
async function storeCopy(
  { agentRuns }: WorkflowParts,
  uri: vscode.Uri,
  run: Omit<WorkflowRun, 'id'>,
  credentials: ScriptCredentials,
): Promise<string | undefined> {
  try {
    const values = credentials.all();
    return values && (await agentRuns.add(await fileKey(uri), maskedRun(run, values)));
  } catch {
    return undefined;
  }
}

function hostOfRun(
  { context, secrets }: WorkflowParts,
  uri: vscode.Uri,
  environment: string | undefined,
): Omit<RunHost, 'progress'> {
  const worker = vscode.Uri.joinPath(context.extensionUri, 'dist', 'scriptWorker.mjs').fsPath;
  const question = secretQuestion(secrets, uri.toString(), () => environment);
  return {
    send: sendRequest,
    runScript: (job, host, signal) => runScript(worker, job, host, signal),
    agree: (request, values, signal) =>
      agree(question, request, values, (work) => untilCancelled(signal, work)),
    now: () => Date.now(),
  };
}
