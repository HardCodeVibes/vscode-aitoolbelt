// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

const NAME = 'aitoolbelt.key';

/**
 * The key of the session. Browsers send a cookie to all ports of a computer, but the storage of a page
 * belongs to one port only. All tabs of the page share it.
 */
export class SessionKey {
  /** Only when the browser blocks the storage. Then a reload signs out. */
  private memory: string | undefined;

  read(): string | undefined {
    if (this.memory !== undefined) {
      return this.memory;
    }
    try {
      return localStorage.getItem(NAME) ?? undefined;
    } catch {
      return undefined;
    }
  }

  write(key: string): void {
    try {
      localStorage.setItem(NAME, key);
      this.memory = undefined;
    } catch {
      this.memory = key;
    }
  }

  /** Only this one: another tab can have signed in again since then. */
  remove(key: string | undefined): void {
    if (key === undefined || key !== this.read()) {
      return;
    }
    this.memory = undefined;
    try {
      localStorage.removeItem(NAME);
    } catch {
      // Blocked, so there is nothing in it.
    }
  }
}
