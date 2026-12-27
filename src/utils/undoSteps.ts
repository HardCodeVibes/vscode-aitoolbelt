// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Undo and redo in a custom editor whose changes are saved at once. A step of the service is saved too, and
// the step of a formatter is no step for the user. Boards and workflows use it.

import * as vscode from 'vscode';

import type { SavedDocuments } from './savedDocuments';

/** The same file can be open in two groups. Only one of the tabs is the active one. */
export function isActiveCustomTab(
  panel: vscode.WebviewPanel,
  viewType: string,
  uri: vscode.Uri,
): boolean {
  const { activeTab, viewColumn } = vscode.window.tabGroups.activeTabGroup;
  const input = activeTab?.input;
  return (
    viewColumn === panel.viewColumn &&
    input instanceof vscode.TabInputCustom &&
    input.viewType === viewType &&
    input.uri.toString() === uri.toString()
  );
}

export interface UndoStepsHost<Change> {
  document: vscode.TextDocument;
  service: Pick<SavedDocuments, 'saveUndo' | 'hasFormatStep'>;
  isActiveTab(): boolean;
  /**
   * The change of the service that made "newer" of "older". undefined: it was no such change, for
   * example text that the user typed and never saved.
   */
  changeOf(older: string, newer: string): Change | undefined;
  run(work: Promise<void>): void;
  /** An undo was saved. */
  undone?(change: Change): void;
}

export class UndoSteps<Change> {
  /** The text of the document before the next change. */
  private text: string;

  constructor(private readonly host: UndoStepsHost<Change>) {
    this.text = host.document.getText();
  }

  /** Call it for each change of the text of the document. */
  changed(reason: vscode.TextDocumentChangeReason | undefined): void {
    const before = this.text;
    this.text = this.host.document.getText();
    // A reason is there only for Undo and Redo. "isDirty" can still be false now.
    if (reason !== undefined && this.host.isActiveTab()) {
      this.saveStep(reason, before, this.text);
    }
  }

  /**
   * Saves an undo or a redo only if the step is a change of the service. Every other step can give a
   * text that the user typed and never saved.
   */
  private saveStep(reason: vscode.TextDocumentChangeReason, before: string, after: string): void {
    const { host } = this;
    const isUndo = reason === vscode.TextDocumentChangeReason.Undo;
    // A redo does again the change from "before" to "after".
    const change = isUndo ? host.changeOf(after, before) : host.changeOf(before, after);
    if (change !== undefined && isUndo) {
      // The old text never went through the formatter. A new step for it would end the redo of all
      // changes, so this text is saved as it is.
      host.run(this.saveUndo(after, change));
    } else if (change !== undefined) {
      host.run(this.finishRedo(after));
    } else {
      host.run(this.saveFormatStep(isUndo, before, after));
    }
  }

  /** A formatter can change the text in the save of a change. The redo needs this step too. */
  private async finishRedo(text: string): Promise<void> {
    const { service, document } = this.host;
    if (await service.hasFormatStep(document.uri, text)) {
      await this.goOn('redo', text);
    } else {
      await service.saveUndo(document, text);
    }
  }

  /** The step of a formatter is no change of the content, so an undo goes on to the change itself. */
  private async saveFormatStep(isUndo: boolean, before: string, after: string): Promise<void> {
    const { service, document } = this.host;
    const [text, formatted] = isUndo ? [after, before] : [before, after];
    if (!(await service.hasFormatStep(document.uri, text, formatted))) {
      return;
    }
    if (isUndo) {
      await this.goOn('undo', text);
    } else {
      await service.saveUndo(document, formatted);
    }
  }

  /** One more step, not more: "changed" handles it. "text" is the text that it starts from. */
  private async goOn(command: 'undo' | 'redo', text: string): Promise<void> {
    const { service, document } = this.host;
    if (document.getText() !== text) {
      return;
    }
    // The command is for the active tab.
    if (this.host.isActiveTab()) {
      await vscode.commands.executeCommand(command);
    }
    // Without a step, the same content stays in another layout. Saved, it is not read-only.
    if (document.getText() === text) {
      await service.saveUndo(document, text);
    }
  }

  private async saveUndo(step: string, change: Change): Promise<void> {
    const { service, document } = this.host;
    const isSaved = await service.saveUndo(document, step, async () => {
      // The command saves the active tab, so it must be this one.
      if (this.host.isActiveTab()) {
        await vscode.commands.executeCommand('workbench.action.files.saveWithoutFormatting');
        // Unsaved with the same text: the tab changed just then. Another text is a later step.
        if (!document.isDirty || document.getText() !== step) {
          return;
        }
      }
      await document.save();
    });
    if (isSaved) {
      this.host.undone?.(change);
    }
  }
}
