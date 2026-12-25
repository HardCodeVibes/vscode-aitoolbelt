// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { EditorDirtyState } from '../src/archives/editorDirtyState';

describe('EditorDirtyState', () => {
  it('follows edit, undo, redo, save and revert', () => {
    const state = new EditorDirtyState();
    expect(state.dirty).toBe(false);
    state.edit();
    expect(state.dirty).toBe(true);
    state.undo(false);
    expect(state.dirty).toBe(false);
    state.redo(false);
    state.saved();
    expect(state.dirty).toBe(false);
    state.undo(false);
    expect(state.dirty).toBe(true);
    state.reverted();
    expect(state.dirty).toBe(false);
  });

  it('knows that a new edit after save and undo looks saved in VS Code', () => {
    const state = new EditorDirtyState();
    state.edit();
    state.saved();
    state.undo(false);
    state.edit();
    expect(state.dirty).toBe(false);
    state.force();
    expect(state.dirty).toBe(true);
    state.saved();
    expect(state.dirty).toBe(false);
  });

  it('knows that an undo after a restart looks saved in VS Code', () => {
    const state = new EditorDirtyState(true);
    expect(state.dirty).toBe(true);
    state.edit();
    state.undo(false);
    expect(state.dirty).toBe(false);
  });

  it('is not sure after an undo while a save runs', () => {
    const state = new EditorDirtyState();
    state.edit();
    state.undo(true);
    state.edit();
    expect(state.dirty).toBe(false);
    state.saved();
    state.edit();
    expect(state.dirty).toBe(true);
  });
});
