// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the "AI Progress" view, and the texts of the view. Pure. */

import type { TaskStatus } from './types';

export interface TaskView {
  id: string;
  title: string;
  status: TaskStatus;
  note?: string;
  url?: string;
  minutes?: number;
}

export interface CardView {
  id: string;
  title: string;
  status: TaskStatus | 'cancelled';
  closed: boolean;
  finished: number;
  total: number;
  tasks: TaskView[];
  current?: TaskView;
  url?: string;
  hasHandover: boolean;
  /** Minutes since the last update, when that is too long. */
  staleMinutes?: number;
  /** Minutes from open to close, or until now. */
  minutes: number;
  /** Only when the environment has several agents. */
  agent?: string;
}

export interface EnvironmentView {
  /** URI of the environment folder. */
  key: string;
  name: string;
  agents: string[];
  /** This window shows the environment. */
  here: boolean;
  cards: CardView[];
}

export type ProgressToWebview =
  | { type: 'state'; environments: EnvironmentView[]; canOpenEnvironment: boolean }
  | { type: 'collapseAll' };

export type ProgressFromWebview =
  | { type: 'ready' }
  | { type: 'openEnvironment' }
  | { type: 'focusEnvironment'; key: string }
  | { type: 'focusCard'; id: string }
  | { type: 'openLink'; id: string; taskId?: string }
  | { type: 'openHandover'; id: string }
  | { type: 'remove'; id: string };

const MAX_TEXT = 5000;
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT;

export function isProgressMessage(value: unknown): value is ProgressFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'openEnvironment':
      return true;
    case 'focusEnvironment':
      return isText(message['key']);
    case 'openLink':
      return (
        isText(message['id']) && (message['taskId'] === undefined || isText(message['taskId']))
      );
    case 'focusCard':
    case 'openHandover':
    case 'remove':
      return isText(message['id']);
    default:
      return false;
  }
}

/** Also used by the handover view. */
export const STATUS_STRINGS = [
  'Waiting for you',
  'Running',
  'Failed',
  'Queued',
  'Done',
  'Skipped',
  'Cancelled',
] as const;

/** WebViews cannot call vscode.l10n.t, so the extension sends these texts. */
export const PROGRESS_STRINGS = [
  ...STATUS_STRINGS,
  'AI Progress',
  '{0}, this window',
  'this window',
  'Show Window',
  'Show Tasks',
  'Hide Tasks',
  '{0} of {1} tasks finished',
  'Running: {0} min',
  'Waiting for you: {0}',
  'Failed: {0}',
  'No update for {0} min',
  'Done in {0} min',
  'Failed after {0} min',
  'Cancelled after {0} min',
  'Open Link',
  'Open Handover',
  'Remove from List',
  'No AI agent reports progress yet.',
  'Ask your agent to report its tasks with the progress tools of the VS Code bridge.',
  'Open Coding Environment',
] as const;
export type ProgressString = (typeof PROGRESS_STRINGS)[number];
