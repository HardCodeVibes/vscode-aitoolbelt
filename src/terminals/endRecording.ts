// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Ends the program of one recording in the container. It has no `vscode` import. */

import { spawn as nodeSpawn } from 'node:child_process';

import { SERVICE_NAME } from '../environment/compose';
import { endCommand, isRecordingId } from './record';

/** `docker compose` can be slow, and the script waits up to 2 seconds. */
const TIMEOUT_MS = 15_000;

/**
 * Never tells about an error: closing a terminal must stay quiet. It tries only once.
 * Known limit: without Docker, or when the call fails, the program goes on in the container.
 */
export function endRecording(
  { id, folder }: { id: string; folder: string },
  spawn: typeof nodeSpawn = nodeSpawn,
): void {
  if (!isRecordingId(id)) {
    return;
  }
  try {
    spawn('docker', ['compose', 'exec', '-T', SERVICE_NAME, ...endCommand(id)], {
      cwd: folder,
      stdio: 'ignore',
      windowsHide: true,
      timeout: TIMEOUT_MS,
    }).on('error', () => undefined);
  } catch {
    // For example a folder that is not a valid path.
  }
}
