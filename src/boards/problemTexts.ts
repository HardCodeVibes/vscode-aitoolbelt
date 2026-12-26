// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The texts of problems for the user: what happened and what to do next. Agents get the English
 * texts of the service and the operations. Pure: the extension translates the key.
 */

import type { Problem, ProblemCode } from './types';

const TEXTS: Readonly<Record<ProblemCode, string>> = {
  broken: 'This file is not a valid board. Open it as JSON and repair it.',
  newer: 'This board needs a newer version of AI ToolBelt. Update the extension.',
  rules: 'This board breaks a rule of boards. Open it as JSON and repair it.',
  large: 'This board file is larger than {0} MB. Open it as JSON and make it smaller.',
  typing: 'The board has unsaved changes. Save or undo them, then try again.',
  untrusted: 'You did not trust this folder. Trust it to change the board.',
  missing: 'The board file does not exist. Open the board again.',
  encoding:
    'The file is open with another encoding than UTF-8. Save it with UTF-8, then try again.',
  wrongPlace: 'The board cannot be changed in this place. Move it into a folder of the window.',
  exists: 'A file with this name already exists. Use another name.',
  tooLarge: 'The board would be larger than {0} MB. Delete or shorten something first.',
  changedOnDisk: 'The file has just changed on disk, so nothing was saved. Try again.',
  notSaved: 'The board could not be saved, so nothing was changed. Try again.',
  needsRevert:
    'The board could not be saved, so nothing was changed. Run "File: Revert File", then try again.',
  stillUnsaved:
    'The board could not be saved. It has unsaved changes. Check them, then save or undo them.',
  mixed:
    'The board was changed at the same time, so only a part of your change may be saved. Check the board.',
  unclear:
    'The file cannot be read now, so it is not clear if your change is saved. Check the board later.',
  stale: 'Card #{0} has changed. Load the board again and try again.',
  notFound: 'Card #{0} does not exist any more. Load the board again.',
  comment: 'This comment does not exist any more. Load the board again.',
  limit: 'This is more than the limit of {0}. Delete or shorten something first.',
  title: 'A title needs 1 to {0} characters in one line.',
  parent:
    'This parent is not possible. An epic has no parent, a story can be in an epic, and a bug or a task in an epic or a story.',
  circle: 'Cards cannot block each other in a circle. Remove one of the blockers.',
  children: 'Card #{0} has children. Move or delete them first.',
  storyPoints: 'Only a story can have story points. Remove them or change the type.',
  permission: 'This change is not allowed here.',
  ref: 'The change is not possible. Load the board again and try again.',
  position: 'The change is not possible. Load the board again and try again.',
  checklist: 'This checklist item does not exist any more. Load the board again.',
  revMissing: 'The change is not possible. Load the board again and try again.',
  invalid: 'The change is not possible. Load the board again and try again.',
};

/** The texts that name a card. All others with a value name a limit. */
const OF_A_CARD: readonly ProblemCode[] = ['stale', 'notFound', 'children'];

/** The title or the description of the board: no card. */
const STALE_BOARD =
  'The title or the description of the board has changed. Load the board again and try again.';

export function problemText({ code, id, limit }: Problem): {
  key: string;
  values: number[];
} {
  if (code === 'stale' && id === undefined) {
    return { key: STALE_BOARD, values: [] };
  }
  // A problem can have both values, for example too many comments on one card.
  const value = OF_A_CARD.includes(code) ? id : limit;
  return { key: TEXTS[code], values: value === undefined ? [] : [value] };
}
