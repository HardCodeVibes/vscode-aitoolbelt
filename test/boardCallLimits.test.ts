// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import { BoardCallLimits } from '../src/boards/callLimits';

/** Like a read tool: the call is counted before the work, and the answer is checked after it. */
const read = (
  limits: BoardCallLimits,
  environment: string,
  call: string,
  answer: string,
  now: number,
): 'ok' | 'same' | 'limit' =>
  limits.countRead(environment, now) ? limits.sameAnswer(environment, call, answer, now) : 'limit';

describe('BoardCallLimits', () => {
  it('has limits', () => {
    const l = new BoardCallLimits();
    expect([1, 2, 3, 4].map(() => read(l, 'e', 'c', 'a', 0))).toEqual(['ok', 'ok', 'ok', 'same']);
    expect(read(l, 'e', 'c', 'a', 10 * 60_000)).toBe('ok'); // after 10 minutes
    const m = new BoardCallLimits();
    for (let i = 0; i < 600; i++) {
      expect(read(m, 'e', `c${i}`, 'a', 0)).toBe('ok');
    }
    expect(read(m, 'e', 'new', 'a', 0)).toBe('limit');
    expect(read(m, 'other', 'new', 'a', 0)).toBe('ok');
    expect(read(m, 'e', 'new', 'a', 60 * 60_000)).toBe('ok'); // after an hour
    for (let i = 0; i < 300; i++) {
      expect(m.update('e', 0)).toBe(true);
    }
    expect(m.update('e', 0)).toBe(false);
    expect(m.update('e', 60 * 60_000)).toBe(true);
  });

  it('starts again after a new answer or a change of the board', () => {
    const l = new BoardCallLimits();
    const four = (answer: string) => [1, 2, 3, 4].map(() => read(l, 'e', 'c', answer, 0));
    expect(four('a')).toContain('same');
    expect(read(l, 'e', 'c', 'b', 0)).toBe('ok');
    expect(four('b')).toContain('same');
    l.boardChanged('other');
    expect(read(l, 'e', 'c', 'b', 0)).toBe('same');
    l.boardChanged('e');
    expect(read(l, 'e', 'c', 'b', 0)).toBe('ok');
  });

  it('counts the calls with the same answer for the hour too', () => {
    const l = new BoardCallLimits();
    for (let i = 0; i < 600; i++) {
      read(l, 'e', 'c', 'a', 0);
    }
    expect(read(l, 'e', 'd', 'a', 0)).toBe('limit');
    l.boardChanged('e');
    expect(read(l, 'e', 'd', 'a', 0)).toBe('limit');
  });
});
