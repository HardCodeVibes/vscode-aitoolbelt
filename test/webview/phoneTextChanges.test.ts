// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { ChangeSet, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { changesOf } from '../../src/webview/phone/textChanges';

const lines = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => (index % 3 === 2 ? '}' : `line ${index + 1}`));

/** Applies the changes, checks the text, and gives the new number of a line (the first one is 1). */
function follow(old: string[], next: string[], line: number): number {
  const doc = Text.of(old);
  const changes = ChangeSet.of(changesOf(old.join('\n'), next.join('\n')), doc.length);
  const after = changes.apply(doc);
  expect(after.toString()).toBe(next.join('\n'));
  return after.lineAt(changes.mapPos(doc.line(line).from, -1)).number;
}

const added = (old: string[], ...places: number[]): string[] =>
  old.flatMap((line, index) => (places.includes(index) ? ['new', line] : [line]));

describe('changesOf', () => {
  const old = lines(300);

  it.each([
    ['a line above', added(old, 2), 151],
    ['a line below', added(old, 250), 150],
    ['an import above and a line at the end', [...added(old, 2), 'end'], 151],
    ['the first and the last line', ['a', ...old.slice(1, -1), 'b'], 150],
    ['a line directly before', added(old, 149), 151],
    ['a line directly after', added(old, 150), 150],
    ['all lines indented', old.map((line) => `  ${line}`), 150],
    ['all lines indented, two new above', ['x', 'y', ...old].map((line) => `  ${line}`), 152],
    ['20 lines less above, one more below', added(old, 200).toSpliced(10, 20), 130],
    ['only the line itself', old.with(149, 'other'), 150],
    ['the line and its neighbors deleted', old.toSpliced(140, 20), 140],
    ['a block moved from above to below', [...old.slice(50), ...old.slice(0, 50)], 100],
  ])('%s', (_name, next, line) => {
    expect(follow(old, next, 150)).toBe(line);
  });

  it('works at both ends, and with an empty text', () => {
    const texts = [
      [''],
      ['a'],
      ['', ''],
      ['a', ''],
      ['', 'a'],
      ['a', 'b'],
      ['b', 'a', 'b'],
      ['a', 'a'],
    ];
    for (const from of texts) {
      for (const to of texts) {
        follow(from, to, 1);
      }
    }
    expect(changesOf('a\nb', 'a\nb')).toEqual([]);
  });

  it('gives the right text for many mixed changes', () => {
    let seed = 1;
    const random = (limit: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % limit;
    };
    for (let round = 0; round < 300; round++) {
      const some = (): string[] =>
        Array.from(
          { length: 1 + random(12) },
          () => ['a', ' a', 'b', 'c ', '', ' '][random(6)] ?? '',
        );
      follow(some(), some(), 1);
    }
  });

  it('does not touch lines that stay, also in a long text', () => {
    const long = lines(40_000);
    expect(changesOf(long.join('\n'), [...added(long, 2), 'end'].join('\n'))).toHaveLength(2);
    expect(
      follow(
        long,
        long.map((line) => ` ${line}`),
        20_000,
      ),
    ).toBe(20_000);
  });
});
