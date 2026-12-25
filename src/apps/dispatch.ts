// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: hands the messages of an app WebView to its editor.ts. No vscode import.

import type { AppEditor } from './editorHost';
import { isFromAppMessage, type ToAppMessage } from './protocol';

/**
 * Passes one message of the WebView to editor.ts. Only `{ type: 'app', data }` messages reach
 * the editor; everything else is dropped. An error of the editor goes to `report` and never
 * stops the panel: the next message is handled as usual.
 */
export async function dispatchAppMessage(
  editor: AppEditor | undefined,
  message: unknown,
  post: (m: ToAppMessage) => Promise<boolean>,
  report: (error: unknown) => void,
): Promise<void> {
  if (editor === undefined || !isFromAppMessage(message) || message.type !== 'app') {
    return;
  }
  try {
    await editor.onMessageReceive(message.data, (data) => post({ type: 'app', data }));
  } catch (error) {
    report(error);
  }
}
