// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  MAX_COMMENT_LENGTH,
  REVIEW_STRINGS,
  fileChanges,
  isReviewMessage,
} from '../src/apps/reviewProtocol';

describe('isReviewMessage', () => {
  it('accepts every valid message', () => {
    const valid: unknown[] = [
      { type: 'ready' },
      { type: 'openFile', path: 'view.tsx' },
      { type: 'tryIt' },
      { type: 'requestChanges', comment: 'Make it blue.', round: 1 },
      { type: 'reject', round: 2 },
      { type: 'reject', reason: 'No.', round: 20 },
      { type: 'approve', round: 3 },
    ];
    for (const message of valid) {
      expect(isReviewMessage(message), JSON.stringify(message)).toBe(true);
    }
  });

  it('refuses broken messages', () => {
    const invalid: unknown[] = [
      null,
      'approve',
      [],
      { type: 'other' },
      { type: 'openFile' },
      { type: 'openFile', path: '' },
      { type: 'requestChanges' },
      { type: 'requestChanges', comment: 'x' },
      { type: 'reject' },
      { type: 'approve' },
      { type: 'approve', round: 0 },
      { type: 'approve', round: 1.5 },
      { type: 'approve', round: '1' },
      { type: 'requestChanges', comment: '   ', round: 1 },
      { type: 'requestChanges', comment: 'x'.repeat(MAX_COMMENT_LENGTH + 1), round: 1 },
      { type: 'reject', reason: 5, round: 1 },
      { type: 'reject', reason: 'x'.repeat(MAX_COMMENT_LENGTH + 1), round: 1 },
    ];
    for (const message of invalid) {
      expect(isReviewMessage(message), JSON.stringify(message)).toBe(false);
    }
  });
});

describe('fileChanges', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('marks nothing in round 1', () => {
    expect(
      fileChanges(
        [
          { path: 'b', bytes: bytes('1') },
          { path: 'a', bytes: bytes('2') },
        ],
        undefined,
      ),
    ).toEqual([{ path: 'a' }, { path: 'b' }]);
  });

  it('compares with the round before', () => {
    const before = [
      { path: 'same.ts', bytes: bytes('1') },
      { path: 'changed.ts', bytes: bytes('1') },
      { path: 'gone.ts', bytes: bytes('1') },
    ];
    const now = [
      { path: 'same.ts', bytes: bytes('1') },
      { path: 'changed.ts', bytes: bytes('2') },
      { path: 'new.ts', bytes: bytes('1') },
    ];
    expect(fileChanges(now, before)).toEqual([
      { path: 'changed.ts', change: 'changed' },
      { path: 'gone.ts', change: 'removed' },
      { path: 'new.ts', change: 'added' },
      { path: 'same.ts', change: 'same' },
    ]);
  });
});

describe('REVIEW_STRINGS', () => {
  it('has no duplicates', () => {
    expect(new Set(REVIEW_STRINGS).size).toBe(REVIEW_STRINGS.length);
  });
});
