// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The changes of the views, by the texts before and after them. Only for this session. */

import { hashOfText, remember } from '../utils/savedDocuments';

export class KnownChanges {
  private readonly changes = new Map<string, true>();

  /** Both texts as they are written, before a formatter runs. */
  add(before: string, after: string): void {
    remember(this.changes, hashOfText(before) + hashOfText(after), true);
  }

  /** undefined: for example text that the user typed in the JSON and never saved. */
  find(before: string, after: string): true | undefined {
    return this.changes.get(hashOfText(before) + hashOfText(after));
  }
}
