// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * All terminals of this window for the remote control.
 *
 * Text goes into real terminals, so a terminal is only ever found by its random id, never by its
 * name. Output can have secrets: nothing of it is in an event, a log or an error.
 */

import * as vscode from 'vscode';

import type { Result, TerminalKey, TerminalScreenView, TerminalView } from '../remote/types';
import { failed, OpenTerminal } from './openTerminal';
import { Throttle } from './throttle';
import { onShellFound } from './watch';

export interface TerminalRegistryOptions {
  context: vscode.ExtensionContext;
  /** Asked again before each input. An error means no. */
  isInputAllowed(): Promise<boolean>;
  changed(event: { kind: 'tabs' } | { kind: 'screen'; terminalId: string }): void;
}

/** Lives only while the remote control is on. After `dispose`, all calls give `gone`. */
export class TerminalRegistry {
  private readonly known = new Map<vscode.Terminal, OpenTerminal>();
  private readonly tabEvents = new Throttle(() => {
    this.options.changed({ kind: 'tabs' });
  });
  private readonly listeners: { dispose(): unknown }[];
  private script: Promise<string> | undefined;
  private isDisposed = false;

  constructor(private readonly options: TerminalRegistryOptions) {
    vscode.window.terminals.forEach((terminal) => this.get(terminal));
    this.listeners = [
      onShellFound(() => {
        this.tabEvents.call();
      }),
      vscode.window.onDidOpenTerminal((terminal) => {
        this.get(terminal).openedAt = Date.now();
        this.tabEvents.call();
      }),
      vscode.window.onDidCloseTerminal((terminal) => {
        this.known.get(terminal)?.dispose();
        this.known.delete(terminal);
        this.tabEvents.call();
      }),
      vscode.window.onDidChangeTerminalShellIntegration(({ terminal }) => {
        this.get(terminal).integrationChanged();
      }),
      vscode.window.onDidStartTerminalShellExecution(({ terminal, execution }) => {
        this.get(terminal).commandStarted(execution);
      }),
      vscode.window.onDidEndTerminalShellExecution(({ terminal, execution }) => {
        this.known.get(terminal)?.commandEnded(execution);
      }),
    ];
  }

  views(): TerminalView[] {
    return this.open().map((terminal) => terminal.view());
  }

  /** Rejects when the output cannot be read now, for example without Docker. */
  async screen(id: string, since?: string): Promise<Result<TerminalScreenView>> {
    return (await this.find(id)?.screen(since)) ?? failed('gone');
  }

  /** Types the text and presses Enter. Rejects when there is nothing to type, or too much. */
  async text(id: string, text: string, images?: readonly string[]): Promise<Result<void>> {
    return (await this.find(id)?.text(text, images)) ?? failed('gone');
  }

  async key(id: string, key: TerminalKey): Promise<Result<void>> {
    return (await this.find(id)?.key(key)) ?? failed('gone');
  }

  async close(id: string): Promise<Result<void>> {
    return (await this.find(id)?.close()) ?? failed('gone');
  }

  dispose(): void {
    this.isDisposed = true;
    this.listeners.forEach((listener) => {
      listener.dispose();
    });
    this.known.forEach((terminal) => {
      terminal.dispose();
    });
    this.known.clear();
    this.tabEvents.stop();
  }

  /** In the order of VS Code. */
  private open(): OpenTerminal[] {
    return this.isDisposed
      ? []
      : vscode.window.terminals
          .map((terminal) => this.get(terminal))
          .filter(({ isGone }) => !isGone);
  }

  private find(id: string): OpenTerminal | undefined {
    return this.open().find((terminal) => terminal.id === id);
  }

  private get(terminal: vscode.Terminal): OpenTerminal {
    const known = this.known.get(terminal);
    if (known) {
      return known;
    }
    const added: OpenTerminal = new OpenTerminal(terminal, {
      context: this.options.context,
      isInputAllowed: () => this.options.isInputAllowed(),
      script: () => this.readScript(),
      viewChanged: () => {
        this.tabEvents.call();
      },
      screenChanged: () => {
        this.options.changed({ kind: 'screen', terminalId: added.id });
      },
    });
    this.known.set(terminal, added);
    return added;
  }

  /** The program that runs in the container. An error is not kept. */
  private readScript(): Promise<string> {
    this.script ??= Promise.resolve(
      vscode.workspace.fs.readFile(
        vscode.Uri.joinPath(this.options.context.extensionUri, 'dist', 'follower.js'),
      ),
    ).then(
      (bytes) => new TextDecoder().decode(bytes),
      (error: unknown) => {
        this.script = undefined;
        throw error;
      },
    );
    return this.script;
  }
}
