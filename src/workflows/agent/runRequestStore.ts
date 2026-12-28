// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the runs that agents ask for (vscode_run_workflow). Every limit here stops a possible endless loop
// between an agent and VS Code: each run needs a new request, and each request needs a click of the user.

import { isData } from '../../api/data';

/** workspaceState key of the run requests. */
export const RUN_REQUESTS_KEY = 'aitoolbelt.workflows.runRequests';
/** Requests per environment that one agent can make in one hour, also when the user denied them. */
export const MAX_RUN_REQUESTS_PER_HOUR = 20;
/** A request without a click of the user ends after this time. */
export const RUN_REQUEST_WAIT_MS = 30 * 60 * 1000;
/** After Deny, the same workflow cannot be asked for again for this time. */
export const DENY_PAUSE_MS = 10 * 60 * 1000;
/** Per environment. Not less than the requests of one hour: the store counts them. */
export const MAX_STORED_RUN_REQUESTS = 20;
export const RUN_REQUEST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const STATES = ['waiting', 'running', 'denied', 'expired', 'finished', 'interrupted'] as const;
const DETAILS = ['steps', 'result'] as const;
const RESULTS = ['passed', 'failed', 'cancelled'] as const;

/** "waiting" waits for the user. "interrupted": the window was closed during the run. */
export type RunRequestState = (typeof STATES)[number];
/** What the agent gets after the run: the data of each step, or only if the run passed or failed. */
export type RunDetail = (typeof DETAILS)[number];

export interface RunRequest {
  id: string;
  /** The URI (toString) of the coding environment folder. */
  environment: string;
  /** For the user, for example "Claude Code". */
  agent: string;
  /** Normalized container path of the workflow file. */
  path: string;
  workflowId: string;
  /** Text of the agent. It can have line breaks and invisible characters. */
  reason: string;
  /** From the agent, only for "text" and "multiline" fields. Never a value that the user typed. */
  values: Record<string, string>;
  at: number;
  state: RunRequestState;
  /** When the user denied it, or the run ended. */
  endedAt?: number;
  /** What the user picked. */
  detail?: RunDetail;
  /** The id of the masked copy in "agentRuns" of WorkflowParts. Never the one of the run of the user. */
  runId?: string;
  result?: (typeof RESULTS)[number];
}

export type RunRequests = Readonly<Record<string, RunRequest>>;

export type NewRunRequest = Pick<
  RunRequest,
  'environment' | 'agent' | 'path' | 'workflowId' | 'reason' | 'values'
>;

/** "open": another request waits or runs. "denied": the user denied this workflow a short time ago. */
export type AskRefusal = 'open' | 'denied' | 'tooMany';

export type AskResult =
  | { ok: true; requests: RunRequests; request: RunRequest }
  /** "request" is the open or the denied one. */
  | { ok: false; reason: AskRefusal; request?: RunRequest };

const isOneOf = (known: readonly string[], value: unknown): boolean =>
  known.some((item) => item === value);

function isRunRequest(value: unknown): value is RunRequest {
  if (!isData(value)) {
    return false;
  }
  const { values, at, state, endedAt, detail, runId, result } = value;
  return (
    ['id', 'environment', 'agent', 'path', 'workflowId', 'reason'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    isData(values) &&
    Object.values(values).every((item) => typeof item === 'string') &&
    typeof at === 'number' &&
    isOneOf(STATES, state) &&
    (endedAt === undefined || typeof endedAt === 'number') &&
    (detail === undefined || isOneOf(DETAILS, detail)) &&
    (runId === undefined || typeof runId === 'string') &&
    (result === undefined || isOneOf(RESULTS, result))
  );
}

/** The requests of a stored value. Broken and old ones are dropped, and one that waited too long ended. */
export function readRunRequests(value: unknown, now: number): RunRequests {
  if (!isData(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, item]) => {
      if (!isRunRequest(item) || item.id !== id || now - item.at > RUN_REQUEST_MAX_AGE_MS) {
        return [];
      }
      const isOver = item.state === 'waiting' && now - item.at >= RUN_REQUEST_WAIT_MS;
      return [[id, isOver ? { ...item, state: 'expired' as const } : item]];
    }),
  );
}

/** A new request. It is refused while another one of the environment is open, and at each limit. */
export function askRun(
  all: RunRequests,
  next: NewRunRequest,
  now: number,
  newId: () => string,
): AskResult {
  const ofEnvironment = Object.values(all).filter(
    ({ environment }) => environment === next.environment,
  );
  const open = ofEnvironment.find(({ state }) => state === 'waiting' || state === 'running');
  if (open) {
    return { ok: false, reason: 'open', request: open };
  }
  const denied = ofEnvironment.find(
    ({ path, workflowId, state, at, endedAt = at }) =>
      state === 'denied' &&
      path === next.path &&
      workflowId === next.workflowId &&
      now - endedAt < DENY_PAUSE_MS,
  );
  if (denied) {
    return { ok: false, reason: 'denied', request: denied };
  }
  if (ofEnvironment.filter(({ at }) => now - at < HOUR_MS).length >= MAX_RUN_REQUESTS_PER_HOUR) {
    return { ok: false, reason: 'tooMany' };
  }
  const request: RunRequest = { ...next, id: newId(), at: now, state: 'waiting' };
  const dropped = new Set(
    ofEnvironment
      .sort((a, b) => b.at - a.at)
      .slice(MAX_STORED_RUN_REQUESTS - 1)
      .map(({ id }) => id),
  );
  const kept = Object.entries(all).filter(([id]) => !dropped.has(id));
  return { ok: true, requests: Object.fromEntries([...kept, [request.id, request]]), request };
}

/** Call it when a window starts: no run of the last window goes on. */
export function interruptRuns(all: RunRequests): RunRequests {
  return Object.fromEntries(
    Object.entries(all).map(([id, request]) => [
      id,
      request.state === 'running' ? { ...request, state: 'interrupted' as const } : request,
    ]),
  );
}
