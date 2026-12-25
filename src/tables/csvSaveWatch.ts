// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds out if something else changed the text of a CSV or TSV file while VS Code saved it.

import * as vscode from 'vscode';

/** VS Code gives all extensions together 1.75 seconds to change a text on save. */
const MAX_SAVE_MS = 2000;

interface SaveWatchHost {
  isWriteOn: () => boolean;
  /** The user is in the table, not in the text editor. */
  isActive: () => boolean;
  onChangedOnSave: () => void;
}

export class CsvSaveWatch {
  /** The last text that the table read, or that an own edit, undo or redo made. */
  private knownText = '';
  /** The known text before a change that nobody typed. It can be a part of a save that began. */
  private programChange: { before: string; time: number } | undefined;
  /** The known text at the start of a save in Write mode. */
  private saving: { text: string } | undefined;
  private isApplying = false;
  /** A save ended while an own edit was on its way. */
  private isSaveUnchecked = false;

  constructor(
    private readonly document: vscode.TextDocument,
    private readonly host: SaveWatchHost,
  ) {}

  /** The table reads this text now. */
  noteRead(text: string): void {
    this.knownText = text;
  }

  /** Call `endEdit` in any case after it. */
  startEdit(): void {
    this.isApplying = true;
  }

  /** The text has the own edit, and nothing else changed it. */
  noteOwnEdit(before: string, after: string): void {
    this.knownText = after;
    this.programChange = undefined;
    if (this.saving?.text === before) {
      // An own edit during a save is no change of another program.
      this.saving.text = after;
    }
  }

  endEdit(): void {
    this.isApplying = false;
    if (this.isSaveUnchecked) {
      this.isSaveUnchecked = false;
      this.checkSavedText();
    }
  }

  willSave(): void {
    this.saving = this.host.isWriteOn() ? { text: this.textBeforeSave() } : undefined;
  }

  didSave(): void {
    if (this.isApplying) {
      // The text can have the own edit already, and only the answer of VS Code says so.
      this.isSaveUnchecked = true;
    } else {
      this.checkSavedText();
    }
  }

  /** Decides if a change of the text can be a part of a save. */
  noteChange(reason: vscode.TextDocumentChangeReason | undefined): void {
    if (!this.host.isWriteOn() || this.isApplying) {
      return;
    }
    if (reason !== undefined) {
      // Undo or redo of the user.
      this.knownText = this.document.getText();
      this.programChange = undefined;
      if (this.saving !== undefined) {
        this.saving.text = this.knownText;
      }
    } else if (this.host.isActive() && this.recentChange === undefined) {
      // The user is in the table, so this was not typed in the text editor.
      this.programChange = { before: this.knownText, time: Date.now() };
    }
  }

  private get recentChange(): { before: string } | undefined {
    const { programChange } = this;
    return programChange !== undefined && Date.now() - programChange.time < MAX_SAVE_MS
      ? programChange
      : undefined;
  }

  /**
   * Not the text of the document: extensions that listen to the save before this tab have already
   * changed it. When another one is slow, the table can even have read the changed text.
   */
  private textBeforeSave(): string {
    return this.recentChange?.before ?? this.knownText;
  }

  /** For example EditorConfig or a code action: the settings of VS Code do not show these. */
  private checkSavedText(): void {
    const { document } = this;
    // VS Code skips listeners when the ones before them are too slow.
    const saving =
      this.saving ?? (this.host.isWriteOn() ? { text: this.textBeforeSave() } : undefined);
    this.saving = undefined;
    this.programChange = undefined;
    if (saving === undefined) {
      return;
    }
    const text = document.getText();
    this.knownText = text;
    const lineEnd = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    // The line end is from "files.insertFinalNewline". It changes no cell.
    if (text !== saving.text && text !== saving.text + lineEnd) {
      this.host.onChangedOnSave();
    }
  }
}
