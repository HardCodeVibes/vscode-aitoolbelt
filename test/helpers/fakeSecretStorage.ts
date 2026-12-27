// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The SecretStorage of VS Code for tests. Like the real one, it is shared by all windows and answers later.

import { vi } from 'vitest';
import type * as vscode from 'vscode';

export class FakeSecretStorage implements vscode.SecretStorage {
  readonly items = new Map<string, string>();

  readonly onDidChange = vi.fn<vscode.SecretStorage['onDidChange']>();

  keys(): Promise<string[]> {
    return Promise.resolve([...this.items.keys()]);
  }

  async get(key: string): Promise<string | undefined> {
    await later();
    return this.items.get(key);
  }

  async store(key: string, value: string): Promise<void> {
    await later();
    this.items.set(key, value);
  }

  async delete(key: string): Promise<void> {
    await later();
    this.items.delete(key);
  }
}

function later(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
