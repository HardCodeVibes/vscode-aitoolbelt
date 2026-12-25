// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: search, header, sheet and the end of Write mode. The extension answers each of them with a view.

import type { ReadyTableView, TableFromWebview } from '../../tables/protocol';

/** What the user chose for the whole list. A view with the same value is the answer. */
export interface ListChoice {
  search?: string;
  header?: boolean;
  sheet?: number;
  write?: false;
}

export class ListChoices {
  /** Waits until all steps are done and no editor is open. */
  private next: ListChoice = {};
  /** Sent, without an answer. Steps wait for it. */
  private open: ListChoice = {};
  /** The id of the newest message of the open choices. */
  private openRequest = 0;

  add(choice: ListChoice): void {
    this.next = { ...this.next, ...choice };
  }

  clear(): void {
    this.next = {};
    this.open = {};
  }

  /** The messages for all waiting choices. They are open now. */
  take(newId: () => number): TableFromWebview[] {
    const { search, header, sheet, write } = this.next;
    this.open = { ...this.open, ...this.next };
    this.next = {};
    const request = (): number => {
      this.openRequest = newId();
      return this.openRequest;
    };
    const messages: TableFromWebview[] = [];
    if (sheet !== undefined) {
      messages.push({ type: 'sheet', id: request(), sheet });
    }
    if (header !== undefined) {
      messages.push({ type: 'header', id: request(), on: header });
    }
    if (search !== undefined) {
      messages.push({ type: 'search', id: request(), text: search });
    }
    if (write !== undefined) {
      messages.push({ type: 'setWrite', id: request(), write });
    }
    return messages;
  }

  /**
   * Only an answer ends the waiting. A new version without one is good too when it has all choices:
   * then the table is already the one that the steps will find.
   */
  close(view: ReadyTableView, versionBefore: number | undefined): void {
    const { search, header, sheet, write } = this.open;
    const { requestAnswer: answer } = view;
    const hasAll =
      answer === undefined &&
      view.version !== versionBefore &&
      (search === undefined || search === view.search) &&
      (header === undefined || header === (view.header !== undefined)) &&
      (sheet === undefined || sheet === view.sheet) &&
      (write === undefined || write === view.write);
    if (hasAll || (answer !== undefined && answer >= this.openRequest)) {
      this.open = {};
    }
  }

  get isOpen(): boolean {
    return Object.keys(this.open).length > 0;
  }

  get isSheetOpen(): boolean {
    return this.open.sheet !== undefined;
  }

  /** A search that the extension has not answered. */
  get hasSearch(): boolean {
    return this.next.search !== undefined || this.open.search !== undefined;
  }
}
