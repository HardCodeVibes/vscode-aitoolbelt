// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { formatRelativeTime } from '../../src/webview/sessions/relativeTime';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const MINUTE = 60_000;

describe('formatRelativeTime', () => {
  it.each([
    [NOW - 10_000, 'now'],
    [NOW - 5 * MINUTE, '5 minutes ago'],
    [NOW - 2 * 60 * MINUTE, '2 hours ago'],
    [NOW - 24 * 60 * MINUTE, 'yesterday'],
    [NOW - 3 * 24 * 60 * MINUTE, '3 days ago'],
    [NOW - 400 * 24 * 60 * MINUTE, 'last year'],
  ])('%s -> %s', (time, text) => {
    expect(formatRelativeTime(time, NOW, 'en')).toBe(text);
  });
});
