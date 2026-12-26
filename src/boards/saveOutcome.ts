// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What an answer about a change says after its save. Pure: no vscode import. */

import type { ProblemCode } from './types';

export interface SaveState {
  /** The answer of VS Code. "none": the service did not try to save. */
  save: 'none' | 'refused' | 'done';
  /** The text of the file now: the board of this change, the text from before it, or another one. */
  disk: 'after' | 'before' | 'other' | 'unreadable';
  /** "ours": exactly the change, and nobody touched it. "changed": the user typed. */
  document: 'ours' | 'before' | 'changed';
  /** The document was already unsaved before the change. */
  wasUnsaved: boolean;
}

export type SaveOutcome =
  | 'saved'
  /** Nothing was written. */
  | 'notSaved'
  /** Nothing was written, and VS Code will also refuse the next save. */
  | 'needsRevert'
  /** Someone else wrote the file. This change is not in it. */
  | 'changedOnDisk'
  /** Nothing was written, but the document has text of the user. */
  | 'stillUnsaved'
  /** The file may have the change, or a part of it. */
  | 'mixed'
  | 'unclear';

/** After these, the file may have the change or the document is not clean. */
export const UNCERTAIN: readonly ProblemCode[] = ['mixed', 'unclear', 'stillUnsaved'];

/**
 * Only the file decides if the change is saved. VS Code answers false when the user types during the
 * write, although the file is written, and auto save writes without this service.
 */
export function saveOutcome({ save, disk, document, wasUnsaved }: SaveState): SaveOutcome {
  switch (disk) {
    case 'after':
      return 'saved';
    case 'before':
      if (document === 'changed') {
        return 'stillUnsaved';
      }
      return wasUnsaved && save === 'refused' ? 'needsRevert' : 'notSaved';
    case 'other':
      // Without a save and without a change by the user, this window did not write that text.
      return document === 'ours' && save !== 'done' ? 'changedOnDisk' : 'mixed';
    case 'unreadable':
      return 'unclear';
  }
}
