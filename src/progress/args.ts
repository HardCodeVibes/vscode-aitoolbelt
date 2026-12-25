// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Argument checks of the progress tools. Pure. Errors name the field, so the agent can correct it. */

import { type Parsed, hasHiddenCharacters, isHttpUrl, unknownKeys } from '../bridge/checks';
import { toWorkspaceParts } from '../bridge/tools';
import {
  CHECK_RESULTS,
  FILE_CHANGES,
  LIMITS,
  PROGRESS_RESULTS,
  TASK_STATUSES,
  type HandoverInput,
  type ProgressResult,
  type ProgressTask,
  type TaskStatus,
} from './types';

/** A change of a task. An empty note or url removes it. */
export interface TaskPatch {
  id: string;
  title?: string;
  status?: TaskStatus;
  note?: string;
  url?: string;
}

export interface OpenArgs {
  title: string;
  url?: string;
  tasks: ProgressTask[];
}

export interface UpdateArgs {
  id: string;
  title?: string;
  /** An empty text removes it. */
  url?: string;
  tasks: TaskPatch[];
  removeTaskIds: string[];
}

export interface CloseArgs {
  id: string;
  result: ProgressResult;
  handover?: HandoverInput;
}

/** Only inside this file: every check throws it, and "parsed" turns it into a result. */
class ArgumentError extends Error {}

function parsed<T>(read: () => T): Parsed<T> {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    if (error instanceof ArgumentError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

function readObject(
  value: unknown,
  field: string,
  allowed: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ArgumentError(`${field} must be an object.`);
  }
  const object = value as Record<string, unknown>;
  const extra = unknownKeys(object, allowed);
  if (extra.length > 0) {
    throw new ArgumentError(`${field}: unknown field: ${extra.join(', ')}.`);
  }
  return object;
}

function readText(value: unknown, field: string, max: number): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > max ||
    hasHiddenCharacters(value)
  ) {
    throw new ArgumentError(
      `${field} must be one line of text with 1 to ${max} characters, without control characters.`,
    );
  }
  return value;
}

/** A text that can be missing or empty. */
function readNote(value: unknown, field: string, max: number): string | undefined {
  return value === undefined || value === '' ? value : readText(value, field, max);
}

function readUrl(value: unknown, field: string): string | undefined {
  if (value === undefined || value === '') {
    return value;
  }
  if (typeof value !== 'string' || !isHttpUrl(value)) {
    throw new ArgumentError(
      `${field} must be an absolute http or https address with at most 2,000 characters, without user name or password.`,
    );
  }
  return value;
}

function readChoice<T extends string>(value: unknown, field: string, choices: readonly T[]): T {
  const found = choices.find((choice) => choice === value);
  if (found === undefined) {
    throw new ArgumentError(`${field} must be one of: ${choices.join(', ')}.`);
  }
  return found;
}

function readList<T>(
  value: unknown,
  field: string,
  min: number,
  max: number,
  read: (item: unknown, field: string) => T,
): T[] {
  if (value === undefined && min === 0) {
    return [];
  }
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new ArgumentError(`${field} must be a list with ${min} to ${max} entries.`);
  }
  return (value as unknown[]).map((item, index) => read(item, `${field}[${index}]`));
}

function refuseTwice(ids: readonly string[], field: string, suffix: string): void {
  const index = ids.findIndex((id, position) => ids.indexOf(id) !== position);
  if (index >= 0) {
    throw new ArgumentError(`${field}[${index}]${suffix}: the id is there twice.`);
  }
}

/** Leaves out undefined values (exactOptionalPropertyTypes). */
function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Partial<Record<K, V>>);
}

function readPatch(item: unknown, field: string): TaskPatch {
  const task = readObject(item, field, ['id', 'title', 'status', 'note', 'url']);
  return {
    id: readText(task['id'], `${field}.id`, LIMITS.taskId),
    ...(task['title'] === undefined
      ? {}
      : { title: readText(task['title'], `${field}.title`, LIMITS.taskTitle) }),
    ...(task['status'] === undefined
      ? {}
      : { status: readChoice(task['status'], `${field}.status`, TASK_STATUSES) }),
    ...optional('note', readNote(task['note'], `${field}.note`, LIMITS.note)),
    ...optional('url', readUrl(task['url'], `${field}.url`)),
  };
}

function readNewTask(item: unknown, field: string): ProgressTask {
  const { id, title, status = 'queued', note, url } = readPatch(item, field);
  if (title === undefined) {
    throw new ArgumentError(`${field}.title is required.`);
  }
  return {
    id,
    title,
    status,
    ...(note === undefined || note === '' ? {} : { note }),
    ...(url === undefined || url === '' ? {} : { url }),
  };
}

export function parseOpenArgs(args: unknown): Parsed<OpenArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', ['title', 'url', 'tasks']);
    const title = readText(a['title'], 'title', LIMITS.title);
    const url = readUrl(a['url'], 'url');
    const tasks = readList(a['tasks'], 'tasks', 1, LIMITS.tasks, readNewTask);
    refuseTwice(
      tasks.map((task) => task.id),
      'tasks',
      '.id',
    );
    return { title, ...(url === undefined || url === '' ? {} : { url }), tasks };
  });
}

export function parseUpdateArgs(args: unknown): Parsed<UpdateArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', ['id', 'title', 'url', 'tasks', 'removeTaskIds']);
    const id = readText(a['id'], 'id', LIMITS.taskId);
    const url = readUrl(a['url'], 'url');
    const tasks = readList(a['tasks'], 'tasks', 0, LIMITS.tasks, readPatch);
    const removeTaskIds = readList(
      a['removeTaskIds'],
      'removeTaskIds',
      0,
      LIMITS.tasks,
      (item, f) => readText(item, f, LIMITS.taskId),
    );
    const changed = tasks.map((task) => task.id);
    refuseTwice(changed, 'tasks', '.id');
    refuseTwice(removeTaskIds, 'removeTaskIds', '');
    const both = removeTaskIds.find((taskId) => changed.includes(taskId));
    if (both !== undefined) {
      throw new ArgumentError(`The task "${both}" is in "tasks" and in "removeTaskIds".`);
    }
    const title =
      a['title'] === undefined ? undefined : readText(a['title'], 'title', LIMITS.title);
    if (
      title === undefined &&
      url === undefined &&
      tasks.length === 0 &&
      removeTaskIds.length === 0
    ) {
      throw new ArgumentError('There is nothing to change. Send "tasks", for example.');
    }
    return { id, ...optional('title', title), ...optional('url', url), tasks, removeTaskIds };
  });
}

function readFilePath(value: unknown, field: string): string {
  const mapped = typeof value === 'string' ? toWorkspaceParts(value) : undefined;
  if (mapped?.ok !== true || mapped.parts.length === 0) {
    throw new ArgumentError(
      `${field} must be an absolute path below /workspace, for example "/workspace/src/app.ts".`,
    );
  }
  return readText(`/workspace/${mapped.parts.join('/')}`, field, 4096);
}

/** Markdown: tabs and line breaks are fine, all other hidden characters are not. */
function readSummary(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > LIMITS.summary ||
    hasHiddenCharacters(value.replace(/[\t\r\n]/g, ''))
  ) {
    throw new ArgumentError(
      `${field} must be a text with 1 to ${LIMITS.summary} characters, without control characters.`,
    );
  }
  return value;
}

/** Also used when a handover file is read. */
export function readHandover(value: unknown): Parsed<HandoverInput> {
  return parsed(() => {
    const h = readObject(value, 'handover', [
      'summary',
      'openPoints',
      'nextSteps',
      'decisions',
      'files',
      'checks',
    ]);
    const line = (item: unknown, field: string): string =>
      readText(item, field, LIMITS.handoverText);
    const note = (item: unknown, field: string): { note?: string } => {
      const found = readNote(item, field, LIMITS.handoverText);
      return found === undefined || found === '' ? {} : { note: found };
    };
    return {
      summary: readSummary(h['summary'], 'handover.summary'),
      openPoints: readList(h['openPoints'], 'handover.openPoints', 0, LIMITS.points, line),
      nextSteps: readList(h['nextSteps'], 'handover.nextSteps', 0, LIMITS.points, line),
      decisions: readList(
        h['decisions'],
        'handover.decisions',
        0,
        LIMITS.decisions,
        (item, field) => {
          const d = readObject(item, field, ['text', 'why']);
          const why = readNote(d['why'], `${field}.why`, LIMITS.handoverText);
          return {
            text: line(d['text'], `${field}.text`),
            ...(why === undefined || why === '' ? {} : { why }),
          };
        },
      ),
      files: readList(h['files'], 'handover.files', 0, LIMITS.files, (item, field) => {
        const f = readObject(item, field, ['path', 'change', 'note']);
        return {
          path: readFilePath(f['path'], `${field}.path`),
          change: readChoice(f['change'], `${field}.change`, FILE_CHANGES),
          ...note(f['note'], `${field}.note`),
        };
      }),
      checks: readList(h['checks'], 'handover.checks', 0, LIMITS.checks, (item, field) => {
        const c = readObject(item, field, ['name', 'result', 'note']);
        return {
          name: line(c['name'], `${field}.name`),
          result: readChoice(c['result'], `${field}.result`, CHECK_RESULTS),
          ...note(c['note'], `${field}.note`),
        };
      }),
    };
  });
}

export function parseCloseArgs(args: unknown): Parsed<CloseArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', ['id', 'result', 'handover']);
    const id = readText(a['id'], 'id', LIMITS.taskId);
    const result = readChoice(a['result'], 'result', PROGRESS_RESULTS);
    if (a['handover'] === undefined) {
      return { id, result };
    }
    const handover = readHandover(a['handover']);
    if (!handover.ok) {
      throw new ArgumentError(handover.error);
    }
    return { id, result, handover: handover.value };
  });
}

export function parseGetArgs(args: unknown): Parsed<Record<string, never>> {
  return parsed(() => {
    readObject(args, 'The arguments', []);
    return {};
  });
}
