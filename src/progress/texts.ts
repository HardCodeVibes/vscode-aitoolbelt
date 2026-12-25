// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Answers of the progress tools for the agent. Pure. Each one says how to go on. */

import { agentLabel } from '../environment/agents';
import { countFinished } from './model';
import type { ProgressRecord } from './types';

const GO_ON = 'Continue with your work.';

export const NOT_FOUND_TEXT =
  'There is no open progress with this id in this coding environment. The user may have removed it. Go on without progress updates. Do not open a new progress for the same work.';

export const OPEN_LIMIT_TEXT =
  'This coding environment already has 10 open progresses. Close only your own. Else ask the user to remove old ones. Go on with your work.';

export const GET_LIMIT_TEXT =
  'You called this tool 3 times in a row, so this call was refused. Do not call this tool again. Go on without progress updates.';

export const UNTRUSTED_TEXT =
  'The user did not trust this folder in VS Code, so the progress is not shown. Do not call this tool again. Go on without progress updates.';

export function openedText(id: string): string {
  return `Progress opened. Id: ${id}. Use this id for vscode_update_progress and vscode_close_progress. ${GO_ON}`;
}

export function updatedText(record: ProgressRecord): string {
  const { finished, total } = countFinished(record);
  return `Updated: ${finished} of ${total} tasks finished. ${GO_ON}`;
}

export function closedText(skipped: readonly string[], handoverPath: string | undefined): string {
  return [
    'Progress closed.',
    ...(skipped.length === 0 ? [] : [`Tasks that are skipped now: ${skipped.join('; ')}.`]),
    ...(handoverPath === undefined ? [] : [`Handover: ${handoverPath}`]),
  ].join(' ');
}

/** Without the environment: its URI is a path on the host. */
export function progressListText(records: readonly ProgressRecord[]): string {
  return JSON.stringify(
    records.map(({ id, title, url, agent, tasks }) => ({
      id,
      title,
      ...(url === undefined ? {} : { url }),
      ...(agent === undefined ? {} : { agent: agentLabel(agent) }),
      tasks: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        ...(task.note === undefined ? {} : { note: task.note }),
        ...(task.url === undefined ? {} : { url: task.url }),
      })),
    })),
  );
}
