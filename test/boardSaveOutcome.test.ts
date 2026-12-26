// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { type SaveOutcome, type SaveState, saveOutcome } from '../src/boards/saveOutcome';

type Row = [
  disk: SaveState['disk'],
  document: SaveState['document'],
  none: SaveOutcome,
  refused: SaveOutcome,
  done: SaveOutcome,
];

describe('saveOutcome', () => {
  // The last three columns are the answers of the save: not tried, false and true.
  it.each<Row>([
    ['after', 'ours', 'saved', 'saved', 'saved'],
    ['after', 'before', 'saved', 'saved', 'saved'],
    ['after', 'changed', 'saved', 'saved', 'saved'],
    ['before', 'ours', 'notSaved', 'notSaved', 'notSaved'],
    ['before', 'before', 'notSaved', 'notSaved', 'notSaved'],
    ['before', 'changed', 'stillUnsaved', 'stillUnsaved', 'stillUnsaved'],
    ['other', 'ours', 'changedOnDisk', 'changedOnDisk', 'mixed'],
    ['other', 'before', 'mixed', 'mixed', 'mixed'],
    ['other', 'changed', 'mixed', 'mixed', 'mixed'],
    ['unreadable', 'ours', 'unclear', 'unclear', 'unclear'],
    ['unreadable', 'before', 'unclear', 'unclear', 'unclear'],
    ['unreadable', 'changed', 'unclear', 'unclear', 'unclear'],
  ])('file "%s", document "%s"', (disk, document, none, refused, done) => {
    const outcome = (save: SaveState['save']): SaveOutcome =>
      saveOutcome({ save, disk, document, wasUnsaved: false });
    expect([outcome('none'), outcome('refused'), outcome('done')]).toEqual([none, refused, done]);
  });

  it('asks for a revert only when VS Code refused to save an unsaved document', () => {
    const state = { disk: 'before', document: 'ours', wasUnsaved: true } as const;
    expect(saveOutcome({ ...state, save: 'refused' })).toBe('needsRevert');
    expect(saveOutcome({ ...state, save: 'none' })).toBe('notSaved');
    expect(saveOutcome({ ...state, save: 'refused', document: 'changed' })).toBe('stillUnsaved');
    expect(saveOutcome({ ...state, save: 'refused', disk: 'after' })).toBe('saved');
  });
});
