// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Rules of a progress: open, update, close, status, and reading a file of the store. Pure. */

import type { Parsed } from '../bridge/checks';
import { isAgentId, type AgentId } from '../environment/agents';
import { type OpenArgs, type TaskPatch, type UpdateArgs, parseOpenArgs } from './args';
import {
  LIMITS,
  PROGRESS_RESULTS,
  type ProgressEnvironment,
  type ProgressRecord,
  type ProgressResult,
  type ProgressTask,
  type TaskStatus,
} from './types';

export const MAX_OPEN = 10;
export const MAX_UPDATES = 500;
export const MAX_GET_CALLS = 3;
/** A running task without an update for this time shows "No update". */
export const STALE_MS = 10 * 60_000;
export const RECORD_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

export const UPDATE_LIMIT_TEXT =
  'This progress had 500 updates, more are not possible. Go on without updates. You can still close it with vscode_close_progress.';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function isProgressId(id: string): boolean {
  return UUID.test(id);
}

/** Sets the times that belong to the status of a task. */
function withTimes(task: ProgressTask, now: number): ProgressTask {
  const { startedAt, endedAt, ...rest } = task;
  const active = task.status === 'running' || task.status === 'waiting';
  const ended = !active && task.status !== 'queued';
  const start = startedAt ?? (active ? now : undefined);
  return {
    ...rest,
    ...(start === undefined ? {} : { startedAt: start }),
    ...(ended ? { endedAt: endedAt ?? now } : {}),
  };
}

export function openRecord(
  args: OpenArgs,
  base: { id: string; environment: ProgressEnvironment; agent?: AgentId },
  now: number,
): ProgressRecord {
  return {
    version: 1,
    ...base,
    title: args.title,
    ...(args.url === undefined ? {} : { url: args.url }),
    tasks: args.tasks.map((task) => withTimes(task, now)),
    openedAt: now,
    updatedAt: now,
    updates: 0,
  };
}

function patchTask(task: ProgressTask, patch: TaskPatch, now: number): ProgressTask {
  const { note, url, ...rest } = { ...task, ...patch };
  return withTimes(
    {
      ...rest,
      ...(note === undefined || note === '' ? {} : { note }),
      ...(url === undefined || url === '' ? {} : { url }),
    },
    now,
  );
}

/** Does not change the given record. One wrong part refuses everything. */
export function applyUpdate(
  record: ProgressRecord,
  args: UpdateArgs,
  now: number,
): Parsed<ProgressRecord> {
  if (record.closedAt !== undefined) {
    return { ok: false, error: 'This progress is closed and cannot be changed.' };
  }
  if (record.updates >= MAX_UPDATES) {
    return { ok: false, error: UPDATE_LIMIT_TEXT };
  }
  const missing = args.removeTaskIds.find((id) => !record.tasks.some((task) => task.id === id));
  if (missing !== undefined) {
    return { ok: false, error: `removeTaskIds: there is no task "${missing}".` };
  }
  const tasks = record.tasks.filter((task) => !args.removeTaskIds.includes(task.id));
  for (const patch of args.tasks) {
    const index = tasks.findIndex((task) => task.id === patch.id);
    const known = tasks[index];
    if (known) {
      tasks[index] = patchTask(known, patch, now);
    } else if (patch.title === undefined) {
      return { ok: false, error: `The task "${patch.id}" is new, so it needs a title.` };
    } else {
      tasks.push(patchTask({ id: patch.id, title: patch.title, status: 'queued' }, patch, now));
    }
  }
  if (tasks.length === 0) {
    return { ok: false, error: 'A progress needs at least one task.' };
  }
  if (tasks.length > LIMITS.tasks) {
    return { ok: false, error: `A progress can have at most ${LIMITS.tasks} tasks.` };
  }
  const { url: oldUrl, ...rest } = record;
  const url = args.url ?? oldUrl;
  return {
    ok: true,
    value: {
      ...rest,
      title: args.title ?? record.title,
      ...(url === undefined || url === '' ? {} : { url }),
      tasks,
      updatedAt: now,
      updates: record.updates + 1,
    },
  };
}

/** `skipped` has the titles of the tasks that were still open. */
export function closeRecord(
  record: ProgressRecord,
  result: ProgressResult,
  handover: string | undefined,
  now: number,
): { record: ProgressRecord; skipped: string[] } {
  const skipped: string[] = [];
  const tasks = record.tasks.map((task) => {
    if (!['queued', 'running', 'waiting'].includes(task.status)) {
      return task;
    }
    skipped.push(task.title);
    return withTimes({ ...task, status: 'skipped' }, now);
  });
  return {
    record: {
      ...record,
      tasks,
      result,
      closedAt: now,
      updatedAt: now,
      ...(handover === undefined ? {} : { handover }),
    },
    skipped,
  };
}

export function countFinished(record: ProgressRecord): { finished: number; total: number } {
  return {
    finished: record.tasks.filter((task) => task.status === 'done' || task.status === 'skipped')
      .length,
    total: record.tasks.length,
  };
}

/** What the user should see first. A failed task does not hide that the agent goes on. */
const CURRENT_ORDER: readonly TaskStatus[] = ['waiting', 'running', 'failed', 'queued'];

export function currentTask(record: ProgressRecord): ProgressTask | undefined {
  if (record.closedAt !== undefined) {
    return undefined;
  }
  for (const status of CURRENT_ORDER) {
    const found = record.tasks.find((task) => task.status === status);
    if (found) {
      return found;
    }
  }
  return undefined;
}

export function cardStatus(record: ProgressRecord): TaskStatus | 'cancelled' {
  return record.result ?? currentTask(record)?.status ?? 'done';
}

export function isStale(record: ProgressRecord, now: number): boolean {
  return (
    record.closedAt === undefined &&
    cardStatus(record) === 'running' &&
    now - record.updatedAt >= STALE_MS
  );
}

export function isExpired(record: ProgressRecord, now: number): boolean {
  return now - record.updatedAt >= RECORD_MAX_AGE_MS;
}

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isOptional = (value: unknown, check: (value: unknown) => boolean): boolean =>
  value === undefined || check(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Checks everything again: the file can be half written, old or changed by hand. */
export function parseRecord(text: string): ProgressRecord | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(data) || data['version'] !== 1 || !Array.isArray(data['tasks'])) {
    return undefined;
  }
  const {
    id,
    environment,
    agent,
    title,
    url,
    openedAt,
    updatedAt,
    closedAt,
    result,
    handover,
    updates,
  } = data;
  if (
    !isText(id) ||
    !isProgressId(id) ||
    !isObject(environment) ||
    !isText(environment['uri']) ||
    !isText(environment['name']) ||
    !isOptional(environment['workspaceFile'], isText) ||
    !isOptional(agent, isAgentId) ||
    !isTime(openedAt) ||
    !isTime(updatedAt) ||
    !isOptional(closedAt, isTime) ||
    !isOptional(result, (value) => PROGRESS_RESULTS.some((known) => known === value)) ||
    !isOptional(handover, isText) ||
    !isTime(updates)
  ) {
    return undefined;
  }
  const times: { startedAt?: number; endedAt?: number }[] = [];
  const plain: unknown[] = [];
  for (const task of data['tasks'] as unknown[]) {
    if (!isObject(task)) {
      return undefined;
    }
    const { startedAt, endedAt, ...rest } = task;
    if (!isOptional(startedAt, isTime) || !isOptional(endedAt, isTime)) {
      return undefined;
    }
    times.push({
      ...(isTime(startedAt) ? { startedAt } : {}),
      ...(isTime(endedAt) ? { endedAt } : {}),
    });
    plain.push(rest);
  }
  const args = parseOpenArgs({ title, ...(url === undefined ? {} : { url }), tasks: plain });
  if (!args.ok) {
    return undefined;
  }
  return {
    version: 1,
    id,
    environment: {
      uri: environment['uri'],
      name: environment['name'],
      ...(isText(environment['workspaceFile'])
        ? { workspaceFile: environment['workspaceFile'] }
        : {}),
    },
    ...(isAgentId(agent) ? { agent } : {}),
    ...args.value,
    tasks: args.value.tasks.map((task, index) => ({ ...task, ...times[index] })),
    openedAt,
    updatedAt,
    ...(isTime(closedAt) ? { closedAt } : {}),
    ...(result === undefined ? {} : { result: result as ProgressResult }),
    ...(isText(handover) ? { handover } : {}),
    updates,
  };
}
