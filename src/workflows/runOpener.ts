// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Opens the editor of a workflow file at one of its runs. The page of the editor can be new or hidden then, so
// the run waits here until a page can show it.

import * as vscode from 'vscode';

import { WORKFLOWS_VIEW_TYPE } from './protocol';

export interface WantedRun {
  /** The id of the workflow. */
  workflow: string;
  /** '' when the run could not be stored. */
  run: string;
}

export class RunOpener {
  private readonly wanted = new Map<string, WantedRun>();
  private readonly opened = new vscode.EventEmitter<void>();
  /** An editor that was open before can take its run now. */
  readonly onOpened = this.opened.event;

  async open(uri: vscode.Uri, run: WantedRun): Promise<void> {
    this.wanted.set(uri.toString(), run);
    await vscode.commands.executeCommand('vscode.openWith', uri, WORKFLOWS_VIEW_TYPE);
    this.opened.fire();
  }

  /** Only one editor of the file gets it. */
  take(uri: vscode.Uri): WantedRun | undefined {
    const run = this.wanted.get(uri.toString());
    this.wanted.delete(uri.toString());
    return run;
  }
}
