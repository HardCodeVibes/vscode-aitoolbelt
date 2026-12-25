// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the loop guard of vscode_show_design_mockups (CLAUDE.md "No endless loops"). An agent can
// show mockups only a few times in a row; then it needs an action of the user.

/** Accepted calls in a row without feedback from the user. */
export const MAX_CALLS = 5;
export const CALL_LIMIT_RESET_MS = 30 * 60_000;
/** The user can close the notification about the limit. It comes back after this time. */
export const NOTIFY_AGAIN_MS = 5 * 60_000;

/** The calls of one environment. undefined = no call since the last action of the user. */
export interface CallCount {
  count: number;
  lastAcceptedAt: number;
  /** When the user got the last notification about the limit. */
  notifiedAt?: number;
}

/** May the next call run? `notify`: tell the user about the refusal (not every time). */
export function checkCall(
  state: CallCount | undefined,
  now: number,
): { allowed: boolean; notify: boolean; state: CallCount | undefined } {
  if (state === undefined || now - state.lastAcceptedAt >= CALL_LIMIT_RESET_MS) {
    return { allowed: true, notify: false, state: undefined };
  }
  if (state.count < MAX_CALLS) {
    return { allowed: true, notify: false, state };
  }
  // A refused call does not change lastAcceptedAt, so it does not extend the time.
  const notify = state.notifiedAt === undefined || now - state.notifiedAt >= NOTIFY_AGAIN_MS;
  return { allowed: false, notify, state: notify ? { ...state, notifiedAt: now } : state };
}

/** Counts a call that opened designs. */
export function countAccepted(state: CallCount | undefined, now: number): CallCount {
  return { count: (state?.count ?? 0) + 1, lastAcceptedAt: now };
}
