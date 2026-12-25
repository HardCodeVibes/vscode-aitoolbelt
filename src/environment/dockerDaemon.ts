// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import { getDockerStatus, tryStartDocker } from '../utils/docker';

const START_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 2_000;

/**
 * Makes sure that Docker runs. If it does not run, asks the user and tries to start it.
 * Returns true when Docker is ready.
 */
export async function ensureDockerRunning(): Promise<boolean> {
  const status = await getDockerStatus();
  if (status === 'running') {
    return true;
  }

  if (status === 'missing') {
    const getDocker = vscode.l10n.t('Get Docker');
    const answer = await vscode.window.showErrorMessage(
      vscode.l10n.t('Docker is not installed, or the "docker" command is not in the PATH.'),
      getDocker,
    );
    if (answer === getDocker) {
      await vscode.env.openExternal(
        vscode.Uri.parse('https://docs.docker.com/get-started/get-docker/'),
      );
    }
    return false;
  }

  const start = vscode.l10n.t('Start Docker');
  const answer = await vscode.window.showWarningMessage(
    vscode.l10n.t('Docker is not running. Start Docker now?'),
    { modal: true },
    start,
  );
  if (answer !== start) {
    return false;
  }

  const ready = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: vscode.l10n.t('Starting Docker...'),
      cancellable: true,
    },
    async (_progress, token) => {
      // The start command can block until Docker is ready, so poll at the same time.
      // If all start commands fail (for example Docker Engine without Docker Desktop),
      // stop early instead of waiting for the full timeout.
      const start = { failed: false };
      void tryStartDocker().then((started) => {
        start.failed = !started;
      });
      const end = Date.now() + START_TIMEOUT_MS;
      while (!token.isCancellationRequested && Date.now() < end) {
        await delay(POLL_INTERVAL_MS);
        if ((await getDockerStatus()) === 'running') {
          return true;
        }
        if (start.failed) {
          return false;
        }
      }
      return false;
    },
  );

  if (!ready) {
    void vscode.window.showErrorMessage(
      vscode.l10n.t(
        'Docker did not start. Start Docker Desktop or the Docker service by hand, then try again.',
      ),
    );
  }
  return ready;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
