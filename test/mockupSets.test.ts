// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  applyCall,
  canSend,
  closeDesign,
  markSent,
  setFeedback,
  type LoadedMockup,
  type MockupDesign,
  type MockupSet,
} from '../src/mockups/sets';

let ids = 0;
const newId = (): string => `id${++ids}`;

function mockup(name: string, extra: Partial<LoadedMockup> = {}): LoadedMockup {
  return {
    path: `/workspace/.aitools/mockups/${name}.html`,
    title: name,
    device: 'smartphone',
    size: { width: 390, height: 844 },
    html: `<p>${name}</p>`,
    ...extra,
  };
}

function call(sets: readonly MockupSet[], names: (string | LoadedMockup)[], env = 'env') {
  const designs = names.map((n) => (typeof n === 'string' ? mockup(n) : n));
  const result = applyCall(sets, env, { designs }, newId);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result;
}

function find(sets: readonly MockupSet[], title: string): MockupDesign {
  const design = sets.flatMap((s) => s.designs).find((d) => d.title === title);
  if (!design) {
    throw new Error(`no design ${title}`);
  }
  return design;
}

function first(sets: readonly MockupSet[]): MockupSet {
  const set = sets[0];
  if (!set) {
    throw new Error('no set');
  }
  return set;
}

describe('applyCall', () => {
  it('updates a design in its set', () => {
    const one = call([], ['A', 'B', 'C']);
    const before = find(one.sets, 'B');
    const two = call(one.sets, [
      mockup('B', { html: 'new', device: 'desktop', size: { width: 1440, height: 900 } }),
    ]);
    expect(two.sets).toHaveLength(1);
    expect(first(two.sets).designs.map((d) => d.title)).toEqual(['A', 'B', 'C']);
    expect(find(two.sets, 'B')).toMatchObject({
      id: before.id,
      revision: 2,
      html: 'new',
      size: { width: 1440, height: 900 },
    });
    expect(two.designIds).toEqual([before.id]);
    expect(before.revision).toBe(1);
  });

  it('drops an old description and message that the new call does not have', () => {
    const one = applyCall(
      [],
      'env',
      { message: 'Hi', designs: [mockup('A', { description: 'Old' })] },
      newId,
    );
    const two = call(one.ok ? one.sets : [], ['A']);
    expect(find(two.sets, 'A')).not.toHaveProperty('description');
    expect(find(two.sets, 'A')).not.toHaveProperty('message');
  });

  it('adds new designs to the set and merges sets', () => {
    const joined = call(call([], ['A', 'B']).sets, ['B', 'D']).sets;
    expect(joined).toHaveLength(1);
    expect(first(joined).designs.map((d) => d.title)).toEqual(['A', 'B', 'D']);
    const two = call(joined, ['X', 'Y']).sets;
    expect(two).toHaveLength(2);
    const merged = call(two, ['Y', 'A']).sets;
    expect(merged).toHaveLength(1);
    expect(first(merged).designs.map((d) => d.title)).toEqual(['A', 'B', 'D', 'X', 'Y']);
  });

  it('keeps environments apart', () => {
    expect(call(call([], ['A']).sets, ['A'], 'other').sets).toHaveLength(2);
  });

  it('refuses more than 20 designs in a set', () => {
    const names = Array.from({ length: 20 }, (_, i) => `n${i}`);
    const { sets } = call([], names);
    const copy = structuredClone(sets);
    const result = applyCall(sets, 'env', { designs: [mockup('n1'), mockup('new')] }, newId);
    expect(result.ok).toBe(false);
    expect(sets).toEqual(copy);
  });

  it('makes room by dropping closed designs without feedback', () => {
    let { sets } = call(
      [],
      Array.from({ length: 20 }, (_, i) => `n${i}`),
    );
    for (const title of ['n1', 'n2', 'n3']) {
      sets = closeDesign(sets, find(sets, title).id);
    }
    sets = setFeedback(sets, find(sets, 'n1').id, false, 'keep');
    const next = first(call(sets, ['n0', 'new']).sets).designs.map((d) => d.title);
    expect(next).toHaveLength(20);
    expect(next).toEqual(expect.arrayContaining(['n0', 'n1', 'n3', 'new']));
    expect(next).not.toContain('n2');
  });

  it('keeps unsent feedback and clears a sent choice', () => {
    let { sets } = call([], ['A', 'B']);
    sets = setFeedback(sets, find(sets, 'B').id, false, 'x');
    sets = call(sets, ['B']).sets;
    expect(find(sets, 'B')).toMatchObject({ comment: 'x', dirty: true });
    sets = setFeedback(sets, find(sets, 'B').id, true, '');
    sets = markSent(sets, first(sets));
    expect(find(sets, 'B').chosen).toBe(true);
    expect(find(call(sets, ['B']).sets, 'B').chosen).toBe(false);
  });
});

describe('closeDesign', () => {
  it('keeps the feedback until the last tab closes', () => {
    let { sets } = call([], ['A', 'B']);
    const b = find(sets, 'B').id;
    sets = closeDesign(setFeedback(sets, b, true, 'x'), b);
    expect(find(sets, 'B')).toMatchObject({ open: false, chosen: true, comment: 'x' });
    expect(find(call(sets, ['B']).sets, 'B').open).toBe(true);
    expect(closeDesign(sets, find(sets, 'A').id)).toEqual([]);
  });
});

describe('sending', () => {
  it('knows when there is something to send', () => {
    let { sets } = call([], ['A', 'B']);
    const a = find(sets, 'A').id;
    expect(canSend(first(sets))).toBe(false);
    expect(canSend(first(setFeedback(sets, a, false, '  \n')))).toBe(false);
    expect(canSend(first(setFeedback(sets, a, false, 'x')))).toBe(true);
    sets = setFeedback(sets, a, true, '');
    expect(canSend(first(sets))).toBe(true);
    sets = markSent(sets, first(sets));
    expect(canSend(first(sets))).toBe(false);
    expect(canSend(first(setFeedback(sets, a, true, 'more')))).toBe(true);
  });

  it('does not count the same feedback as a change', () => {
    let { sets } = call([], ['A']);
    const a = find(sets, 'A').id;
    sets = setFeedback(sets, a, true, '');
    sets = markSent(sets, first(sets));
    expect(canSend(first(setFeedback(sets, a, true, '')))).toBe(false);
  });

  it('keeps text that the user typed while the feedback was sent', () => {
    let { sets } = call([], ['A', 'B']);
    sets = setFeedback(sets, find(sets, 'A').id, true, 'one');
    sets = setFeedback(sets, find(sets, 'B').id, false, 'two');
    const snapshot = first(sets);
    sets = setFeedback(sets, find(sets, 'A').id, true, 'one more');
    sets = markSent(sets, snapshot);
    expect(find(sets, 'A')).toMatchObject({ comment: 'one more', dirty: true, chosen: true });
    expect(find(sets, 'B')).toMatchObject({ comment: '', dirty: false });
  });
});
