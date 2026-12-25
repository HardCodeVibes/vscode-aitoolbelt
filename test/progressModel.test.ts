// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  MAX_UPDATES,
  RECORD_MAX_AGE_MS,
  STALE_MS,
  UPDATE_LIMIT_TEXT,
  applyUpdate,
  cardStatus,
  closeRecord,
  countFinished,
  currentTask,
  isExpired,
  isStale,
  openRecord,
  parseRecord,
} from '../src/progress/model';
import {
  GET_LIMIT_TEXT,
  NOT_FOUND_TEXT,
  OPEN_LIMIT_TEXT,
  closedText,
  openedText,
  progressListText,
  updatedText,
} from '../src/progress/texts';
import type { ProgressRecord, TaskStatus } from '../src/progress/types';

const ID = '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31';
const NOW = 1_800_000_000_000;
const environment = { uri: 'file:///secret/home/my-env', name: 'my-env' };

function record(...statuses: TaskStatus[]): ProgressRecord {
  return openRecord(
    {
      title: 'Work',
      tasks: statuses.map((status, i) => ({ id: `T${i + 1}`, title: `Task ${i + 1}`, status })),
    },
    { id: ID, environment, agent: 'claude' },
    NOW,
  );
}

function updated(from: ProgressRecord, args: object, now = NOW + 1000): ProgressRecord {
  const result = applyUpdate(from, { id: ID, tasks: [], removeTaskIds: [], ...args }, now);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}

const errorOf = (from: ProgressRecord, args: object): string => {
  const result = applyUpdate(from, { id: ID, tasks: [], removeTaskIds: [], ...args }, NOW);
  return result.ok ? '' : result.error;
};

describe('applyUpdate', () => {
  it('changes only the given fields and adds new tasks at the end', () => {
    const first = record('running', 'queued');
    const next = updated(first, {
      tasks: [
        { id: 'T1', status: 'waiting', note: 'Which one?' },
        { id: 'T3', title: 'New', url: 'https://a.b' },
      ],
    });
    expect(
      next.tasks.map(({ id, title, status, note, url }) => [id, title, status, note, url]),
    ).toEqual([
      ['T1', 'Task 1', 'waiting', 'Which one?', undefined],
      ['T2', 'Task 2', 'queued', undefined, undefined],
      ['T3', 'New', 'queued', undefined, 'https://a.b'],
    ]);
    expect(next.updates).toBe(1);
    expect(next.updatedAt).toBe(NOW + 1000);
    expect(first).toEqual(record('running', 'queued'));
  });

  it('removes notes, addresses and tasks', () => {
    const first = updated(record('queued', 'queued'), {
      url: 'https://a.b',
      tasks: [{ id: 'T1', note: 'N', url: 'https://a.b' }],
    });
    const next = updated(first, {
      url: '',
      tasks: [{ id: 'T1', note: '', url: '' }],
      removeTaskIds: ['T2'],
    });
    expect(next.tasks).toEqual([{ id: 'T1', title: 'Task 1', status: 'queued' }]);
    expect(next).not.toHaveProperty('url');
  });

  it('refuses the whole call when one part is wrong', () => {
    const first = record('queued');
    const before = structuredClone(first);
    expect(errorOf(first, { tasks: [{ id: 'T1', status: 'done' }, { id: 'T2' }] })).toContain(
      'title',
    );
    expect(errorOf(first, { removeTaskIds: ['T9'] })).toContain('T9');
    expect(errorOf(first, { removeTaskIds: ['T1'] })).toContain('at least one task');
    const many = Array.from({ length: 100 }, (_, i) => ({ id: `N${i}`, title: 'N' }));
    expect(errorOf(first, { tasks: many })).toContain('100');
    expect(first).toEqual(before);
  });

  it('keeps the start time and sets the end time', () => {
    let current = updated(record('queued'), { tasks: [{ id: 'T1', status: 'running' }] }, NOW + 1);
    current = updated(current, { tasks: [{ id: 'T1', status: 'waiting' }] }, NOW + 2);
    current = updated(current, { tasks: [{ id: 'T1', status: 'done' }] }, NOW + 3);
    expect(current.tasks[0]).toMatchObject({ startedAt: NOW + 1, endedAt: NOW + 3 });
    current = updated(current, { tasks: [{ id: 'T1', note: 'x' }] }, NOW + 4);
    expect(current.tasks[0]).toMatchObject({ startedAt: NOW + 1, endedAt: NOW + 3 });
    current = updated(current, { tasks: [{ id: 'T1', status: 'running' }] }, NOW + 5);
    expect(current.tasks[0]).toMatchObject({ startedAt: NOW + 1 });
    expect(current.tasks[0]).not.toHaveProperty('endedAt');
  });

  it('refuses closed progresses and too many updates', () => {
    const patch = { tasks: [{ id: 'T1', status: 'done' }] };
    expect(errorOf(closeRecord(record('running'), 'done', undefined, NOW).record, patch)).toContain(
      'closed',
    );
    expect(errorOf({ ...record('running'), updates: MAX_UPDATES - 1 }, patch)).toBe('');
    expect(errorOf({ ...record('running'), updates: MAX_UPDATES }, patch)).toBe(UPDATE_LIMIT_TEXT);
    expect(MAX_UPDATES).toBe(500);
  });
});

describe('closeRecord', () => {
  it('skips open tasks and keeps failed ones', () => {
    const { record: closed, skipped } = closeRecord(
      record('done', 'failed', 'queued', 'running', 'waiting', 'skipped'),
      'done',
      'file:///h',
      NOW + 5,
    );
    expect(closed.tasks.map((task) => task.status)).toEqual([
      'done',
      'failed',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
    ]);
    expect(skipped).toEqual(['Task 3', 'Task 4', 'Task 5']);
    expect(closed).toMatchObject({ result: 'done', closedAt: NOW + 5, handover: 'file:///h' });
  });
});

describe('status of a progress', () => {
  it('counts done and skipped tasks, not failed ones', () => {
    expect(countFinished(record('done', 'skipped', 'failed', 'running'))).toEqual({
      finished: 2,
      total: 4,
    });
  });

  it.each<[TaskStatus[], string | undefined, string]>([
    [['queued', 'failed', 'running', 'waiting'], 'T4', 'waiting'],
    [['queued', 'failed', 'running'], 'T3', 'running'],
    [['queued', 'failed'], 'T2', 'failed'],
    [['done', 'queued', 'queued'], 'T2', 'queued'],
    [['done', 'skipped'], undefined, 'done'],
  ])('of %j is %s, %s', (statuses, task, status) => {
    expect(currentTask(record(...statuses))?.id).toBe(task);
    expect(cardStatus(record(...statuses))).toBe(status);
  });

  it('is the result after closing', () => {
    for (const result of ['done', 'failed', 'cancelled'] as const) {
      const closed = closeRecord(record('running'), result, undefined, NOW).record;
      expect(cardStatus(closed)).toBe(result);
      expect(currentTask(closed)).toBeUndefined();
    }
  });

  it('is stale after 10 minutes, only while a task is running', () => {
    expect(STALE_MS).toBe(600_000);
    expect(isStale(record('running'), NOW + STALE_MS - 1)).toBe(false);
    expect(isStale(record('running'), NOW + STALE_MS)).toBe(true);
    expect(isStale(record('waiting'), NOW + STALE_MS)).toBe(false);
    expect(isStale(closeRecord(record('running'), 'done', undefined, NOW).record, NOW * 2)).toBe(
      false,
    );
  });

  it('expires 7 days after the last change', () => {
    expect(RECORD_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(isExpired(record('running'), NOW + RECORD_MAX_AGE_MS - 1)).toBe(false);
    expect(isExpired(record('running'), NOW + RECORD_MAX_AGE_MS)).toBe(true);
  });
});

describe('parseRecord', () => {
  it('reads what was written', () => {
    const open = updated(record('running', 'done'), { url: 'https://a.b' });
    const closed = closeRecord(open, 'failed', 'file:///h', NOW).record;
    for (const value of [open, closed]) {
      expect(parseRecord(JSON.stringify(value))).toEqual(value);
    }
  });

  it.each([
    ['version', 2],
    ['id', '../x'],
    ['environment', { uri: 1, name: 'x' }],
    ['environment', { uri: 'file:///a', name: 'x', workspaceFile: 1 }],
    ['agent', 'other'],
    ['title', 1],
    ['url', 'javascript:alert(1)'],
    ['tasks', []],
    ['tasks', [{ id: '1', title: 'T', status: 'x' }]],
    ['tasks', [{ id: '1', title: 'T', status: 'done', endedAt: 'x' }]],
    ['openedAt', '1'],
    ['updatedAt', null],
    ['closedAt', 'x'],
    ['result', 'x'],
    ['handover', 1],
    ['updates', -1],
  ])('refuses a wrong %s', (key, value) => {
    expect(parseRecord(JSON.stringify({ ...record('running'), [key]: value }))).toBeUndefined();
  });

  it('refuses other files', () => {
    for (const text of ['', '{', 'null', '[]', '1']) {
      expect(parseRecord(text)).toBeUndefined();
    }
  });
});

describe('texts for the agent', () => {
  it('say what happened and to go on', () => {
    expect(openedText(ID)).toContain(`Id: ${ID}`);
    expect(openedText(ID)).toContain('Continue with your work.');
    expect(
      updatedText(record('done', 'done', 'done', 'skipped', 'failed', 'queued', 'running')),
    ).toBe('Updated: 4 of 7 tasks finished. Continue with your work.');
    expect(closedText([], undefined)).toBe('Progress closed.');
    expect(closedText(['A', 'B'], '/workspace/h')).toBe(
      'Progress closed. Tasks that are skipped now: A; B. Handover: /workspace/h',
    );
  });

  it('say when to stop', () => {
    expect(NOT_FOUND_TEXT).toContain('Go on without progress updates.');
    expect(NOT_FOUND_TEXT).toContain('Do not open a new progress for the same work.');
    expect(OPEN_LIMIT_TEXT).toContain('Close only your own. Else ask the user to remove old ones.');
    expect(UPDATE_LIMIT_TEXT).toContain('Go on without updates.');
    expect(GET_LIMIT_TEXT).toContain('Do not call this tool again.');
  });

  it('list the progresses without paths of the host', () => {
    const text = progressListText([record('running')]);
    expect(text).not.toContain('secret');
    expect(JSON.parse(text)).toEqual([
      {
        id: ID,
        title: 'Work',
        agent: 'Claude Code',
        tasks: [{ id: 'T1', title: 'Task 1', status: 'running' }],
      },
    ]);
  });
});
