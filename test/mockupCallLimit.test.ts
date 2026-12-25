// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  CALL_LIMIT_RESET_MS,
  NOTIFY_AGAIN_MS,
  MAX_CALLS,
  checkCall,
  countAccepted,
  type CallCount,
} from '../src/mockups/callLimit';

const NOW = 1_800_000_000_000;

function used(): CallCount | undefined {
  let state: CallCount | undefined;
  for (let i = 0; i < MAX_CALLS; i++) {
    expect(checkCall(state, NOW).allowed).toBe(true);
    state = countAccepted(state, NOW);
  }
  return state;
}

describe('call limit of the mockups', () => {
  it('refuses the 6th call and tells the user, but not at every call', () => {
    const sixth = checkCall(used(), NOW + 1000);
    expect(sixth).toMatchObject({ allowed: false, notify: true });
    expect(sixth.state?.lastAcceptedAt).toBe(NOW);
    const seventh = checkCall(sixth.state, NOW + 2000);
    expect(seventh).toMatchObject({ allowed: false, notify: false });
    // The user can have closed the notification: it comes back after some minutes.
    const later = checkCall(seventh.state, NOW + 1000 + NOTIFY_AGAIN_MS);
    expect(later).toMatchObject({ allowed: false, notify: true });
    expect(checkCall(later.state, NOW + 2000 + NOTIFY_AGAIN_MS).notify).toBe(false);
  });

  it('starts again 30 minutes after the last accepted call', () => {
    const state = checkCall(used(), NOW + 1000).state;
    expect(checkCall(state, NOW + CALL_LIMIT_RESET_MS - 1).allowed).toBe(false);
    const again = checkCall(state, NOW + CALL_LIMIT_RESET_MS);
    expect(again.allowed).toBe(true);
    expect(countAccepted(again.state, NOW + CALL_LIMIT_RESET_MS).count).toBe(1);
  });

  it('allows calls again after the user acted', () => {
    expect(checkCall(undefined, NOW)).toMatchObject({ allowed: true, notify: false });
  });
});
