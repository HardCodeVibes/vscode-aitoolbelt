// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { readClipboardImage, type ClipboardImage } from '../images/clipboard';
import { MAX_CLIPBOARD_IMAGE_BYTES } from '../images/format';
import { saveImage } from '../images/saveImage';
import { findAgentTargets, pickAgentTarget, sendToTarget } from '../prompts/targets';
import { findFoldersWithAgent, warn, warnClosed } from './sendText';

export const PASTE_IMAGE_COMMAND_ID = 'aitoolbelt.pasteImage';

let isRunning = false;

/**
 * Command "AI Tools: Paste image into agent": saves the picture of the clipboard in the coding
 * environment, and pastes its path into an open AI agent. It never presses Enter.
 */
export async function pasteImageCommand(): Promise<void> {
  if (vscode.env.remoteName !== undefined) {
    warn(
      vscode.l10n.t(
        'In a remote window, AI ToolBelt cannot read the clipboard of your computer. Save the picture in the workspace folder and give the agent its path.',
      ),
    );
    return;
  }
  // A held key would paste the picture many times.
  if (isRunning) {
    return;
  }
  isRunning = true;
  try {
    await pasteImage();
  } finally {
    isRunning = false;
  }
}

async function pasteImage(): Promise<void> {
  // Before the first await: the user can go to another terminal.
  const active = vscode.window.activeTerminal;
  const folders = await findFoldersWithAgent();
  if (!folders) {
    return;
  }
  const image = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: vscode.l10n.t('Reading the picture of the clipboard'),
    },
    () => readClipboardImage(process.platform, process.env),
  );
  if (image.kind !== 'image') {
    warn(problemText(image.kind));
    return;
  }
  const target =
    folders
      .flatMap(findAgentTargets)
      .find(({ terminal, visible }) => visible && terminal === active) ??
    (await pickAgentTarget(folders, {
      title: vscode.l10n.t('Paste Image'),
      placeHolder: vscode.l10n.t('Pick the AI agent that gets the picture'),
    }));
  if (!target) {
    return;
  }
  const path = await saveImage(
    target.folder.uri.fsPath,
    image.data,
    MAX_CLIPBOARD_IMAGE_BYTES,
  ).catch(() => {
    throw new Error(
      vscode.l10n.t(
        'The picture could not be saved. Check that workspace/.aitools/images is a normal folder and that you can write into it.',
      ),
    );
  });
  // The terminal can close while a question is open.
  if (target.terminal.exitStatus !== undefined) {
    warnClosed();
    return;
  }
  // The space keeps the path apart from what the user types next.
  await sendToTarget(target, `${path} `, false);
}

function problemText(kind: Exclude<ClipboardImage['kind'], 'image'>): string {
  switch (kind) {
    case 'none':
      return vscode.l10n.t('There is no picture in the clipboard. Copy one, then try it again.');
    case 'too-big':
      return vscode.l10n.t('The picture is too big. The limit is 10 MB.');
    case 'no-program':
      return process.platform === 'linux'
        ? vscode.l10n.t(
            'AI ToolBelt needs a program to read the clipboard. Install wl-clipboard (Wayland) or xclip (X11).',
          )
        : vscode.l10n.t('The program of the system that reads the clipboard was not found.');
    case 'failed':
      return vscode.l10n.t('The clipboard could not be read. Try it again.');
  }
}
