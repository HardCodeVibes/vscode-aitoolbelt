// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the reviews of apps that agents submit (vscode_submit_app). No vscode import.
// Every limit here stops a possible endless loop between an agent and VS Code.
import { BLOCKED_TEXT, MAX_REVIEW_ROUNDS, WAIT_TEXT, feedbackText } from './feedback';

export { MAX_REVIEW_ROUNDS } from './feedback';

/** workspaceState key of the reviews. */
export const REVIEWS_KEY = 'aitoolbelt.apps.reviews';
/** Max pending reviews per environment: a submit of a new app name is refused at this number. */
export const MAX_PENDING_REVIEWS = 3;
/** Max calls of vscode_get_app_review per review and round. */
export const MAX_STATUS_CALLS = 3;
/** Reviews are removed this long after their last change. */
export const REVIEW_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export type ReviewState = 'pending' | 'changesRequested' | 'rejected' | 'approved';

export interface Review {
  id: string;
  /** The URI (toString) of the coding environment folder. */
  environment: string;
  /** The folder name of the submitted app. */
  appName: string;
  /** 1 for the first submit. */
  round: number;
  state: ReviewState;
  /** Comment of the user (changes requested) or reason (rejected). */
  comment?: string;
  /** Message of the agent for the current round. */
  message?: string;
  updatedAt: number;
  /** Calls of vscode_get_app_review in the current round. */
  statusCalls: number;
  /** The container path (/workspace/...) of the approved app. Undefined: saved on the host. */
  savedAs?: string;
  /**
   * True when the round limit closed the review. Then every submit of this app name in this
   * environment is refused until the user allows it again (unblock) or the review expires.
   */
  blocked?: boolean;
}

export type Reviews = Record<string, Review>;

const STATES: readonly string[] = ['pending', 'changesRequested', 'rejected', 'approved'];

function isReview(value: unknown): value is Review {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    typeof r.environment === 'string' &&
    typeof r.appName === 'string' &&
    typeof r.round === 'number' &&
    typeof r.state === 'string' &&
    STATES.includes(r.state) &&
    typeof r.updatedAt === 'number' &&
    typeof r.statusCalls === 'number' &&
    (r.comment === undefined || typeof r.comment === 'string') &&
    (r.message === undefined || typeof r.message === 'string') &&
    (r.savedAs === undefined || typeof r.savedAs === 'string') &&
    (r.blocked === undefined || typeof r.blocked === 'boolean')
  );
}

/** The reviews of a stored value. Broken entries are dropped. */
export function readReviews(value: unknown): Reviews {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const result: Reviews = {};
  for (const [key, entry] of Object.entries(value)) {
    if (isReview(entry) && entry.id === key) {
      result[key] = entry;
    }
  }
  return result;
}

function withMessage(review: Review, message: string | undefined): Review {
  const next: Review = { ...review };
  delete next.message;
  delete next.comment;
  return message === undefined ? next : { ...next, message };
}

/**
 * A submit of an app. Every new round needs a decision of the user first:
 * - a pending review of the same app name in the same environment: refused (no change);
 * - a review with changes requested: the next round; a round above MAX_REVIEW_ROUNDS is
 *   refused, and the review is closed as rejected and blocked (`closed` in the result);
 * - a blocked review of the same app: refused until the user allows it (unblock);
 * - else a new review starts.
 */
export function submitRound(
  reviews: Reviews,
  environment: string,
  appName: string,
  message: string | undefined,
  now: number,
  newId: () => string,
): { reviews: Reviews; review: Review } | { error: string; reviews: Reviews; closed?: Review } {
  const same = Object.values(reviews).filter(
    (r) => r.environment === environment && r.appName === appName,
  );
  if (same.some((r) => r.blocked === true)) {
    return {
      reviews,
      error: `The app "${appName}" had too many review rounds. ${BLOCKED_TEXT}`,
    };
  }
  const pending = same.find((r) => r.state === 'pending');
  if (pending) {
    return {
      reviews,
      error: `The review of round ${String(pending.round)} is still open. Do not submit again. The result comes into your terminal. (Review id: ${pending.id}.)`,
    };
  }
  const open = same.find((r) => r.state === 'changesRequested');
  const waiting = Object.values(reviews).filter(
    (r) => r.environment === environment && r.state === 'pending',
  ).length;
  if (!open && waiting >= MAX_PENDING_REVIEWS) {
    return {
      reviews,
      error: `Three apps are waiting for the user's review. Do not submit again. The results come into your terminal.`,
    };
  }
  if (open) {
    if (open.round >= MAX_REVIEW_ROUNDS) {
      const closed: Review = {
        ...open,
        state: 'rejected',
        comment: `too many rounds (${String(MAX_REVIEW_ROUNDS)} at most)`,
        updatedAt: now,
        statusCalls: 0,
        blocked: true,
      };
      return {
        reviews: { ...reviews, [open.id]: closed },
        closed,
        error: `The review ${open.id} of "${appName}" already had ${String(MAX_REVIEW_ROUNDS)} rounds. It is closed now as rejected (too many rounds). The submit was not sent to the user. Stop working on this app. ${BLOCKED_TEXT}`,
      };
    }
    const review: Review = {
      ...withMessage(open, message),
      round: open.round + 1,
      state: 'pending',
      updatedAt: now,
      statusCalls: 0,
    };
    return { reviews: { ...reviews, [review.id]: review }, review };
  }
  const id = newId();
  const review: Review = {
    id,
    environment,
    appName,
    round: 1,
    state: 'pending',
    ...(message === undefined ? {} : { message }),
    updatedAt: now,
    statusCalls: 0,
  };
  return { reviews: { ...reviews, [id]: review }, review };
}

/**
 * The user allows new submissions of an app that the round limit blocked. The review stays
 * rejected; the next submit starts a new review. Unknown or not blocked reviews: no change.
 */
export function unblock(reviews: Reviews, id: string, now: number): Reviews {
  const review = reviews[id];
  if (review?.blocked !== true) {
    return reviews;
  }
  const next: Review = { ...review, updatedAt: now };
  delete next.blocked;
  return { ...reviews, [id]: next };
}

/**
 * The decision of the user about the current round. Only pending reviews change; for all others
 * the same object is returned. The call counter of vscode_get_app_review starts again.
 */
export function decide(
  reviews: Reviews,
  id: string,
  state: 'changesRequested' | 'rejected' | 'approved',
  comment: string | undefined,
  now: number,
  savedAs?: string,
): Reviews {
  const review = reviews[id];
  if (review?.state !== 'pending') {
    return reviews;
  }
  const next: Review = { ...review, state, updatedAt: now, statusCalls: 0 };
  delete next.comment;
  delete next.savedAs;
  if (comment !== undefined && comment !== '') {
    next.comment = comment;
  }
  if (savedAs !== undefined) {
    next.savedAs = savedAs;
  }
  return { ...reviews, [id]: next };
}

/**
 * The answer of vscode_get_app_review. Each call counts; after MAX_STATUS_CALLS calls in one
 * round the answer is an error without new data.
 */
export function readStatus(
  reviews: Reviews,
  id: string,
): { reviews: Reviews; text: string; isError: boolean } {
  const review = reviews[id];
  if (!review) {
    return {
      reviews,
      isError: true,
      text: `There is no review with the id "${id}" for this coding environment. Reviews are removed ${String(REVIEW_MAX_AGE_MS / 86_400_000)} days after their last change. Do not call this tool again for this id.`,
    };
  }
  const counted: Review = { ...review, statusCalls: review.statusCalls + 1 };
  const next = { ...reviews, [id]: counted };
  if (counted.statusCalls > MAX_STATUS_CALLS) {
    return {
      reviews: next,
      isError: true,
      text: `This tool was called more than ${String(MAX_STATUS_CALLS)} times for review ${id}, round ${String(review.round)}. ${WAIT_TEXT}`,
    };
  }
  return { reviews: next, isError: false, text: feedbackText(counted) };
}

/**
 * The reviews that need the user: pending ones (waiting for a decision) and blocked ones (the
 * round limit closed them). Only reviews of the given environments (URI strings), newest first.
 */
export function openReviews(reviews: Reviews, environments: readonly string[]): Review[] {
  return Object.values(reviews)
    .filter(
      (review) =>
        environments.includes(review.environment) &&
        (review.state === 'pending' || review.blocked === true),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Removes reviews whose last change is older than REVIEW_MAX_AGE_MS. */
export function pruneReviews(reviews: Reviews, now: number): Reviews {
  return Object.fromEntries(
    Object.entries(reviews).filter(([, review]) => now - review.updatedAt <= REVIEW_MAX_AGE_MS),
  );
}
