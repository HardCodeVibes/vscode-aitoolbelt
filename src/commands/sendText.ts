// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { findEnvironmentFolders } from '../environment/detection';
import { chooseEditor, rawTextOf, rawTextProblem, startsShellMode } from '../prompts/rawText';
import { findAgentTargets, pickAgentTarget, sendToTarget, targetLabel } from '../prompts/targets';
import { OPEN_COMMAND_ID } from './openCodingEnvironment';

export const SUBMIT_TEXT_COMMAND_ID = 'aitoolbelt.submitText';
export const SEND_TEXT_COMMAND_ID = 'aitoolbelt.sendText';

/** The text of the editor (selections, else everything), or undefined without a text editor. */
function readEditorText(argument: unknown): string | undefined {
  const toItem = (editor: vscode.TextEditor) => ({ uri: editor.document.uri.toString(), editor });
  const active = vscode.window.activeTextEditor;
  const editor = chooseEditor(
    argument instanceof vscode.Uri ? argument.toString() : undefined,
    active && toItem(active),
    vscode.window.visibleTextEditors.map(toItem),
  )?.editor;
  if (!editor) {
    return undefined;
  }
  const { document } = editor;
  return rawTextOf(
    document.getText(),
    editor.selections.map((selection) => ({
      start: document.offsetAt(selection.start),
      text: document.getText(selection),
    })),
  );
}

/**
 * Commands "AI Tools: Submit text" and "AI Tools: Send text": paste the text of the editor into an
 * open AI agent. "Submit" also presses Enter. The editor menu gives the document as argument.
 */
export async function sendTextCommand(submit: boolean, argument?: unknown): Promise<void> {
  // Read before the first await: later changes in the editor do not matter.
  const text = readEditorText(argument);
  if (text === undefined) {
    warn(vscode.l10n.t('Open a text editor first, then run the command again.'));
    return;
  }
  const problem = rawTextProblem(text);
  if (problem !== undefined) {
    warn(
      problem === 'empty'
        ? vscode.l10n.t('There is no text to send.')
        : vscode.l10n.t('The text is too large. The limit is 1 MB.'),
    );
    return;
  }

  const folders = await findFoldersWithAgent();
  if (!folders) {
    return;
  }

  // Two overlapping runs (for example a held key) would mix their pastes and Enter keys.
  if (sending) {
    return;
  }
  sending = true;
  try {
    await pickAndSend(folders, text, submit);
  } finally {
    sending = false;
  }
}

let sending = false;

/** The coding environments of this window. Tells the user when there is none, or no open agent. */
export async function findFoldersWithAgent(): Promise<vscode.WorkspaceFolder[] | undefined> {
  // A key binding can run a command in a window without a coding environment.
  const folders = await findEnvironmentFolders();
  if (folders.length === 0) {
    warn(
      vscode.l10n.t(
        'No coding environment found. A coding environment has a docker-compose.yaml file and a workspace/.aitools folder.',
      ),
    );
    return undefined;
  }
  if (folders.every((folder) => findAgentTargets(folder).length === 0)) {
    await offerToOpenAgent();
    return undefined;
  }
  return folders;
}

async function pickAndSend(
  folders: readonly vscode.WorkspaceFolder[],
  text: string,
  submit: boolean,
): Promise<void> {
  const target = await pickAgentTarget(folders, {
    title: submit ? vscode.l10n.t('Submit Text') : vscode.l10n.t('Send Text'),
    placeHolder: vscode.l10n.t('Pick the AI agent that gets the text'),
  });
  if (!target) {
    return;
  }
  if (submit && startsShellMode(text) && !(await confirmShellMode(targetLabel(target)))) {
    return;
  }
  // The terminal can close while a question is open.
  if (target.terminal.exitStatus !== undefined) {
    warnClosed();
    return;
  }
  await sendToTarget(target, text, submit);
}

export function warn(message: string): void {
  void vscode.window.showWarningMessage(message);
}

export function warnClosed(): void {
  warn(vscode.l10n.t('The AI agent was closed. Nothing was sent.'));
}

/** The text is not sent later on its own: we cannot know when the agent is ready. */
async function offerToOpenAgent(): Promise<void> {
  const open = vscode.l10n.t('Open Coding Environment');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t('Open an AI agent first, then run the command again.'),
    open,
  );
  if (answer === open) {
    await vscode.commands.executeCommand(OPEN_COMMAND_ID);
  }
}

async function confirmShellMode(agent: string): Promise<boolean> {
  const submit = vscode.l10n.t('Submit');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t('This text starts with "!". {0} can run it as a shell command.', agent),
    { modal: true },
    submit,
  );
  return answer === submit;
}
