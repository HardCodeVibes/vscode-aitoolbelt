// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the texts that an agent gets about its submitted app (in the terminal and from the
// tool vscode_get_app_review). Every text says clearly what the agent must do next, and when
// it must stop: the agent must never loop (CLAUDE.md "No endless loops").
import type { Review } from './reviewStore';

/** Max rounds of one review. Round 21 is refused and closes the review. */
export const MAX_REVIEW_ROUNDS = 20;

/** The stop text of a review that waits for the user. */
export const WAIT_TEXT = 'Do not call this tool again. The result comes into your terminal.';

/** The stop text of an app that the round limit blocked. */
export const BLOCKED_TEXT =
  'Ask the user to allow new submissions in VS Code. Do not submit again.';

/** The stop text of a closed review. */
export const STOP_TEXT =
  'Stop working on this app. Do not submit it again unless the user asks you to.';

function head(review: Review): string {
  return `AI ToolBelt: your app "${review.appName}" (review ${review.id}, round ${String(review.round)})`;
}

/** The text for the agent about the state of a review. */
export function feedbackText(review: Review): string {
  switch (review.state) {
    case 'pending':
      return `${head(review)} waits for the review of the user. ${WAIT_TEXT}`;
    case 'changesRequested': {
      const comment = `The user asks for these changes: ${review.comment ?? '(no comment)'}`;
      if (review.round >= MAX_REVIEW_ROUNDS) {
        return [
          `${head(review)} was reviewed.`,
          comment,
          `This was the last round (${String(MAX_REVIEW_ROUNDS)} rounds at most), so a new submit is refused.`,
          `Tell the user what you would change. ${STOP_TEXT}`,
        ].join(' ');
      }
      return [
        `${head(review)} was reviewed.`,
        comment,
        `Change the app in the same folder, then call vscode_submit_app again with the same path.`,
        `This starts round ${String(review.round + 1)} of at most ${String(MAX_REVIEW_ROUNDS)}.`,
      ].join(' ');
    }
    case 'rejected':
      if (review.blocked === true) {
        return `${head(review)} was closed after too many rounds. ${BLOCKED_TEXT}`;
      }
      return [
        `${head(review)} was rejected by the user.`,
        review.comment === undefined || review.comment === ''
          ? 'The user gave no reason.'
          : `Reason: ${review.comment}`,
        STOP_TEXT,
      ].join(' ');
    case 'approved':
      return [
        `${head(review)} was approved by the user`,
        // savedAs is a container path. Host paths are never told: the agent cannot use them.
        review.savedAs === undefined
          ? 'and saved on the host, outside the container.'
          : `and saved as ${review.savedAs}.`,
        'Nothing more to do.',
      ].join(' ');
  }
}
