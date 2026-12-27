// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Time to wait after the last key before the text goes to the extension. */
export const EDIT_DELAY_MS = 300;

/** The text of the request editor, and if a click in the list may replace it. */
export class RequestText {
  private text = '';
  /** The text that the extension made for an endpoint. */
  private filled: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Typed text was sent after the extension was asked for a new text. */
  private isSentSince = false;
  private isExpecting = false;

  constructor(private readonly send: (text: string) => void) {}

  get current(): string {
    return this.text;
  }

  type(text: string): void {
    this.text = text;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.flush();
    }, EDIT_DELAY_MS);
  }

  /** The next message asks the extension for a new text. */
  expect(): void {
    this.isExpecting = true;
    this.isSentSince = false;
  }

  /** A text from the extension: it knows this one, if no typed text overtook it. */
  take(text: string, isFilled: boolean): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.text = text;
    this.filled = isFilled ? text : undefined;
    if (this.isSentSince) {
      this.send(text);
    }
  }

  /** Sends typed text at once, for example before a message that needs it. */
  flush(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.isSentSince = this.isExpecting;
      this.send(this.text);
    }
  }

  canReplace(): boolean {
    return this.text.trim() === '' || this.text === this.filled;
  }
}
