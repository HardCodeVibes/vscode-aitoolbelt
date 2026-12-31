// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** The output of the commands of one shell. VS Code tells it only with shell integration. */

import type * as vscode from 'vscode';

import { cleanForPaste } from '../prompts/send';
import { TerminalScreen } from './screen';

/** VS Code does not tell the size of a terminal. */
export const DEFAULT_COLS = 120;
export const DEFAULT_ROWS = 30;

/** So many parts of the output can come before an answer. */
const MAX_ROUNDS = 10;

/**
 * Before each command: ends a half code, goes back to the normal screen, and turns off all modes
 * that a killed program left on. Then a new line, but only when the last one has text: the spaces
 * fill exactly one line, so the cursor stays in an empty line and leaves one with text.
 */
const BEFORE_COMMAND = `\x18\x1b[?47l\x1b[!p${' '.repeat(DEFAULT_COLS)}\r`;

export class ShellOutput {
  readonly screen = new TerminalScreen(DEFAULT_COLS, DEFAULT_ROWS);
  /** The command that runs now. */
  private current: vscode.TerminalShellExecution | undefined;
  /** The command whose output goes to the screen now. It can be behind `current`. */
  private shown: vscode.TerminalShellExecution | undefined;
  private work: Promise<void> = Promise.resolve();
  private writes = 0;
  private isDisposed = false;

  constructor(private readonly changed: () => void) {}

  /** MUST be called directly in the start event: VS Code does not keep older output. */
  start(execution: vscode.TerminalShellExecution): void {
    const output = execution.read();
    this.current = execution;
    // VS Code ends the output of a command at the latest when the next one starts.
    this.work = this.work.then(() => this.show(execution, output)).catch(() => undefined);
  }

  end(execution: vscode.TerminalShellExecution): void {
    // The event can come after the start of the next command.
    if (this.current === execution) {
      this.current = undefined;
    }
  }

  /** The output of this command goes to the screen, from its start on. */
  reads(execution: vscode.TerminalShellExecution): boolean {
    return this.current === execution;
  }

  get usesPaste(): boolean {
    return this.isShown && this.screen.usesPaste;
  }

  get usesCursorKeys(): boolean {
    return this.isShown && this.screen.usesCursorKeys;
  }

  get canBeWrong(): boolean {
    return this.isShown && (this.screen.movesCursor || this.screen.usesPaste);
  }

  /** Waits for the output that is there already, but not for ever: a program can write all the time. */
  async settle(): Promise<void> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const before = this.writes;
      await this.screen.write('');
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (this.writes === before) {
        return;
      }
    }
  }

  dispose(): void {
    this.isDisposed = true;
    this.current = undefined;
    this.screen.dispose();
  }

  /** Else the screen still has the modes of the program before. */
  private get isShown(): boolean {
    return this.current !== undefined && this.current === this.shown;
  }

  private async show(
    execution: vscode.TerminalShellExecution,
    output: AsyncIterable<string>,
  ): Promise<void> {
    // The prompt is not a part of the output.
    const command = cleanForPaste(execution.commandLine.value).replaceAll('\n', '\r\n');
    await this.write(`${BEFORE_COMMAND}$ ${command}\r\n`);
    // The warning is only about the program that runs now.
    this.screen.forgetMoves();
    this.shown = execution;
    for await (const data of output) {
      if (this.isDisposed) {
        return;
      }
      await this.write(data);
    }
  }

  private async write(data: string): Promise<void> {
    this.writes++;
    await this.screen.write(data);
    if (!this.isDisposed) {
      this.changed();
    }
  }
}
