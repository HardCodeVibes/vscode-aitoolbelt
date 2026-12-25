// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Questions, progress and messages of the archive editor.

import * as vscode from 'vscode';

import type { ArchiveDocument } from './archiveDocument';
import { CanceledError } from './engine/client';
import { ArchiveError } from './reader';
import { type Question, autoSaveQuestion, errorText } from './texts';
import { messageText } from './visibleText';

/** Shorter work shows no progress. */
const PROGRESS_DELAY_MS = 1000;

/** A modal question. VS Code adds the Cancel button. */
export async function ask({ message, detail, button }: Question): Promise<boolean> {
  const options = { modal: true, detail: messageText(detail) };
  return (await vscode.window.showWarningMessage(messageText(message), options, button)) === button;
}

/** Remembers for one archive that the user knows about auto save. */
export interface AutoSaveConsent {
  hasAgreed: boolean;
}

/** 'off' when VS Code writes only when the user saves. */
export function autoSaveMode(uri: vscode.Uri): string {
  return vscode.workspace.getConfiguration('files', uri).get<string>('autoSave') ?? 'off';
}

/** Asks once per archive. */
export async function allowAutoSave(consent: AutoSaveConsent, uri: vscode.Uri): Promise<boolean> {
  if (!consent.hasAgreed && autoSaveMode(uri) !== 'off') {
    consent.hasAgreed = await ask(autoSaveQuestion(vscode.l10n));
    return consent.hasAgreed;
  }
  return true;
}

/** For changes that another tab of the same archive shows too. Escape keeps them. */
export async function askDiscardInAllTabs(fileName: string): Promise<boolean> {
  const keep = vscode.l10n.t('Keep Changes');
  const discard = vscode.l10n.t('Discard in All Tabs');
  const answer = await vscode.window.showWarningMessage(
    messageText(
      vscode.l10n.t('"{0}" is also open in another tab with the same changes.', fileName),
    ),
    {
      modal: true,
      detail: vscode.l10n.t('You can keep the unsaved changes for the other tab.'),
    },
    keep,
    discard,
  );
  return answer === discard;
}

/** Not modal: it can come from auto save. Resolves to true when the user wants to decide again. */
export async function showNotSaved(fileName: string): Promise<boolean> {
  const save = vscode.l10n.t('Save...');
  const text = vscode.l10n.t(
    '"{0}" was not saved, because you did not allow auto save for it.',
    fileName,
  );
  return (await vscode.window.showWarningMessage(messageText(text), save)) === save;
}

export function userText(error: unknown): string {
  return messageText(errorText(vscode.l10n, error));
}

/** Shows nothing after Cancel. */
export function showError(error: unknown): void {
  if (!(error instanceof CanceledError)) {
    void vscode.window.showErrorMessage(vscode.l10n.t('AI ToolBelt: {0}', userText(error)));
  }
}

export function abortSignalOf(token: vscode.CancellationToken): {
  signal: AbortSignal;
  dispose: () => void;
} {
  const controller = new AbortController();
  if (token.isCancellationRequested) {
    controller.abort();
  }
  const listener = token.onCancellationRequested(() => {
    controller.abort();
  });
  return {
    signal: controller.signal,
    dispose: () => {
      listener.dispose();
    },
  };
}

type ProgressWork<T> = (signal: AbortSignal, report: (percent: number) => void) => Promise<T>;

/**
 * Shows a notification with Cancel when the work takes longer than one second. The result does not
 * wait for the notification: after a save VS Code must get our answer before anything else.
 */
export async function runWithProgress<T>(
  title: string,
  outer: AbortSignal | undefined,
  work: ProgressWork<T>,
): Promise<T> {
  const controller = new AbortController();
  const signal =
    outer === undefined ? controller.signal : AbortSignal.any([outer, controller.signal]);
  let percent = 0;
  let show: () => void = () => undefined;
  const running = work(signal, (value) => {
    percent = value;
    show();
  });
  const timer = setTimeout(() => {
    void vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      (progress, token) => {
        token.onCancellationRequested(() => {
          controller.abort();
        });
        let shown = 0;
        show = () => {
          progress.report({ increment: percent - shown });
          shown = percent;
        };
        show();
        return running.then(
          () => undefined,
          () => undefined,
        );
      },
    );
  }, PROGRESS_DELAY_MS);
  try {
    return await running;
  } finally {
    clearTimeout(timer);
  }
}

/** Asks until the password opens a file. Returns false after Cancel. */
async function askPassword(document: ArchiveDocument): Promise<boolean> {
  let prompt = vscode.l10n.t('The files in this archive are encrypted.');
  for (;;) {
    const password = await vscode.window.showInputBox({
      ...{ title: vscode.l10n.t('Password of the Archive'), prompt },
      ...{ password: true, ignoreFocusOut: true },
    });
    if (password === undefined) {
      return false;
    }
    if (password !== '' && (await document.unlock(password))) {
      return true;
    }
    prompt = vscode.l10n.t('Wrong password. Try again.');
  }
}

/**
 * Many archives show their names without the password. Then the password is only needed for the
 * content: ask for it, and do the work again.
 */
export async function withPassword<T>(
  document: ArchiveDocument,
  work: () => Promise<T>,
): Promise<T> {
  for (;;) {
    try {
      return await work();
    } catch (error) {
      const needsPassword =
        error instanceof ArchiveError &&
        ['passwordNeeded', 'wrongPassword'].includes(error.code) &&
        document.state.kind === 'ready';
      if (!needsPassword) {
        throw error;
      }
      if (!(await askPassword(document))) {
        throw new CanceledError();
      }
    }
  }
}
