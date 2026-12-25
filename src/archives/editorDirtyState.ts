// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Knows what VS Code thinks about unsaved changes. No vscode import.
//
// VS Code does not ask us if a document has unsaved changes. It compares its place in the list of
// edits with the place of the last save. This is wrong in some cases: an undo that cannot be done,
// a new edit after "save, undo", or an undo after a restart. Then the tab would look saved, and
// closing it would lose changes without a question. This class counts in the same way as VS Code
// (MainThreadCustomEditorModel), so we can see such a case and mark the tab as changed.

export class EditorDirtyState {
  private edits = 0;
  private index = -1;
  private savePoint = -1;
  private forced = false;
  /** An undo came while a save ended. Then only VS Code knows its save point. */
  private uncertain = false;

  constructor(private fromBackup = false) {}

  /** True only when VS Code shows unsaved changes for sure. */
  get dirty(): boolean {
    if (this.forced) {
      return true;
    }
    if (this.uncertain) {
      return false;
    }
    return this.edits > 0 ? this.savePoint !== this.index : this.fromBackup;
  }

  edit(): void {
    this.index += 1;
    this.edits = this.index + 1;
  }

  /** Call it at once, not after the work: VS Code has already moved. */
  undo(whileSaving: boolean): void {
    this.index -= 1;
    this.uncertain ||= whileSaving;
  }

  redo(whileSaving: boolean): void {
    this.index += 1;
    this.uncertain ||= whileSaving;
  }

  /** The content event of VS Code: unsaved until the next save or revert. */
  force(): void {
    this.forced = true;
  }

  saved(): void {
    this.savePoint = this.index;
    this.settle();
  }

  reverted(): void {
    this.index = this.savePoint;
    this.edits = Math.min(this.edits, this.index + 1);
    this.settle();
  }

  private settle(): void {
    this.forced = false;
    this.uncertain = false;
    this.fromBackup = false;
  }
}
