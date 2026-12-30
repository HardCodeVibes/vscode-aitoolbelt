// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Turns the progresses into the cards of the view. Pure. */

import { agentLabel } from '../environment/agents';
import { cardStatus, countFinished, currentTask, isStale } from './model';
import type { CardView, EnvironmentView, TaskView } from './protocol';
import type { ProgressRecord, ProgressTask } from './types';

const minutesBetween = (from: number, to: number): number =>
  Math.max(0, Math.floor((to - from) / 60_000));

function taskView(task: ProgressTask, now: number): TaskView {
  const { startedAt, endedAt, ...rest } = task;
  return {
    ...rest,
    ...(startedAt === undefined ? {} : { minutes: minutesBetween(startedAt, endedAt ?? now) }),
  };
}

export function cardView(record: ProgressRecord, showAgent: boolean, now: number): CardView {
  const current = currentTask(record);
  return {
    id: record.id,
    title: record.title,
    status: cardStatus(record),
    closed: record.closedAt !== undefined,
    ...countFinished(record),
    tasks: record.tasks.map((task) => taskView(task, now)),
    ...(current === undefined ? {} : { current: taskView(current, now) }),
    ...(record.url === undefined ? {} : { url: record.url }),
    hasHandover: record.handover !== undefined,
    ...(isStale(record, now) ? { staleMinutes: minutesBetween(record.updatedAt, now) } : {}),
    // "Done in 0 min" looks wrong.
    minutes: Math.max(1, minutesBetween(record.openedAt, record.closedAt ?? now)),
    ...(showAgent && record.agent !== undefined ? { agent: agentLabel(record.agent) } : {}),
  };
}

/** Open ones first, then the newest first. */
function compareRecords(a: ProgressRecord, b: ProgressRecord): number {
  return (
    Number(a.closedAt !== undefined) - Number(b.closedAt !== undefined) || b.openedAt - a.openedAt
  );
}

/** The environments of this window come first, then the others by name. */
export function buildView(
  records: readonly ProgressRecord[],
  hereUris: readonly string[],
  now: number,
): EnvironmentView[] {
  const groups = new Map<string, ProgressRecord[]>();
  for (const record of [...records].sort(compareRecords)) {
    const group = groups.get(record.environment.uri);
    if (group) {
      group.push(record);
    } else {
      groups.set(record.environment.uri, [record]);
    }
  }
  return [...groups]
    .map(([key, group]) => {
      const agents = [...new Set(group.flatMap(({ agent }) => agent ?? []))].map(agentLabel).sort();
      return {
        key,
        name: group[0]?.environment.name ?? '',
        agents,
        here: hereUris.includes(key),
        cards: group.map((record) => cardView(record, agents.length > 1, now)),
      };
    })
    .sort(
      (a, b) =>
        Number(b.here) - Number(a.here) ||
        a.name.localeCompare(b.name) ||
        a.key.localeCompare(b.key),
    );
}

export function waitingCount(records: readonly ProgressRecord[]): number {
  return records.filter((record) => cardStatus(record) === 'waiting').length;
}
