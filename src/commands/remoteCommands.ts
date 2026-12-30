// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';

import type { RemoteManager } from '../remote/remoteManager';
import { RemotePanel } from '../remote/remotePanel';

export { OPEN_REMOTE_CONTROL_COMMAND_ID } from '../remote/remoteManager';
export const STOP_REMOTE_CONTROL_COMMAND_ID = 'aitoolbelt.stopRemoteControl';

export function openRemoteControl(
  context: vscode.ExtensionContext,
  manager: RemoteManager,
): Promise<void> {
  RemotePanel.show(context, manager);
  return Promise.resolve();
}

export async function stopRemoteControl(manager: RemoteManager): Promise<void> {
  // Only for the note below: an error must not keep the server running.
  const status = await manager.status().catch(() => undefined);
  const state = status?.state;
  await manager.stop();
  // The page says this too, but it is often not open.
  if (state && (state.tunnel !== undefined || state.forward !== undefined)) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t(
        'The port {0} can still be forwarded. Check it in the view Ports.',
        String(state.port),
      ),
    );
  }
}
