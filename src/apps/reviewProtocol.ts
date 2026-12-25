// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the messages between the extension and the review panel of an app that an agent
// submitted, and the texts of that panel (REVIEW_STRINGS). No vscode, no node.
import type { ReviewState } from './reviewStore';

/** Longest comment or reason that the panel takes. It goes into the terminal of the agent. */
export const MAX_COMMENT_LENGTH = 10_000;

/** How a file differs from the round before. Round 1 has no marks. */
export type FileChange = 'added' | 'changed' | 'removed' | 'same';

export interface ReviewFileView {
  /** Posix path relative to the app folder. */
  path: string;
  change?: FileChange;
}

/** What the review panel shows. */
export interface ReviewView {
  id: string;
  appName: string;
  displayName?: string;
  version?: string;
  author?: string;
  description?: string;
  round: number;
  maxRounds: number;
  /** Message of the agent for this round. */
  message?: string;
  state: ReviewState;
  /** Comment (changes requested) or reason (rejected) of the user. */
  comment?: string;
  /** Where the approved app was saved. */
  savedAs?: string;
  /** True when the round limit closed the review. */
  blocked?: boolean;
  /** True while the extension works on a decision: the buttons are disabled. */
  busy: boolean;
  files: ReviewFileView[];
}

export type ReviewToWebview = { type: 'show'; review: ReviewView };

export type ReviewFromWebview =
  | { type: 'ready' }
  | { type: 'openFile'; path: string }
  | { type: 'tryIt' }
  | { type: 'requestChanges'; comment: string; round: number }
  | { type: 'reject'; reason?: string; round: number }
  | { type: 'approve'; round: number };

/**
 * What the WebView keeps with getState/setState: VS Code drops a hidden WebView (for example when
 * a file of the review opens), and the comment must survive that. Keyed by "<id>:<round>".
 */
export interface ReviewWebviewState {
  key: string;
  comment: string;
}

/** The key of the WebView state of one round. */
export function reviewStateKey(id: string, round: number): string {
  return `${id}:${String(round)}`;
}

/** Decisions name the round that the user saw: a decision for an old round is refused. */
function isRound(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isComment(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_COMMENT_LENGTH;
}

/** Checks a message from the WebView. The WebView is not trusted. */
export function isReviewMessage(value: unknown): value is ReviewFromWebview {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'tryIt':
      return true;
    case 'approve':
      return isRound(message['round']);
    case 'openFile':
      return typeof message['path'] === 'string' && message['path'] !== '';
    case 'requestChanges':
      return (
        isRound(message['round']) &&
        isComment(message['comment']) &&
        message['comment'].trim() !== ''
      );
    case 'reject':
      return (
        isRound(message['round']) &&
        (message['reason'] === undefined || isComment(message['reason']))
      );
    default:
      return false;
  }
}

/** A file of a round (same shape as AppFile, without its node module). */
export interface RoundFile {
  path: string;
  bytes: Uint8Array;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * The files of a round, sorted by path. With the files of the round before, each file gets a
 * mark, and removed files are listed too.
 */
export function fileChanges(
  current: readonly RoundFile[],
  previous: readonly RoundFile[] | undefined,
): ReviewFileView[] {
  const byPath = (a: ReviewFileView, b: ReviewFileView): number =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  if (previous === undefined) {
    return current.map((file) => ({ path: file.path })).sort(byPath);
  }
  const before = new Map(previous.map((file) => [file.path, file.bytes]));
  const now = new Set(current.map((file) => file.path));
  const result: ReviewFileView[] = current.map((file) => {
    const old = before.get(file.path);
    const change: FileChange =
      old === undefined ? 'added' : sameBytes(old, file.bytes) ? 'same' : 'changed';
    return { path: file.path, change };
  });
  for (const file of previous) {
    if (!now.has(file.path)) {
      result.push({ path: file.path, change: 'removed' });
    }
  }
  return result.sort(byPath);
}

/** All texts of the review WebView (translated by the extension). */
export const REVIEW_STRINGS = [
  'App Review',
  'Round {0} of {1}',
  'Version {0}',
  'By {0}',
  'Message from the Agent',
  'The agent sent no message.',
  'Files',
  'added',
  'changed',
  'removed',
  'unchanged',
  'Open {0}',
  'Try It',
  'Runs the app. Its code runs on this computer with your rights.',
  'Comment',
  'Write what the agent should change, or why you reject the app.',
  'Request Changes',
  'Write a comment first.',
  'Reject',
  'Approve and Save...',
  'Waiting for your decision.',
  'You asked for changes. The agent can submit the next round.',
  'You rejected the app.',
  'The review was closed after too many rounds.',
  'Approved and saved as {0}.',
  'Approved.',
  'Working...',
] as const;

export type ReviewString = (typeof REVIEW_STRINGS)[number];
