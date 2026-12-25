// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Messages between the extension and the "Coding Sessions" WebView.
 * The WebView can only send these messages; it never runs commands itself.
 */

import type { SessionView } from './model';

export type ToWebviewMessage =
  | { type: 'loading' }
  | {
      type: 'sessions';
      sessions: SessionView[];
      /** Agents that could not be read, with the reason. */
      warnings: string[];
    }
  | { type: 'error'; message: string };

export type FromWebviewMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'setFavorite'; key: string; favorite: boolean }
  | { type: 'rename'; key: string; title: string }
  | { type: 'resetTitle'; key: string }
  | { type: 'resume'; key: string }
  | { type: 'copyId'; key: string };

/** Checks a message from the WebView. Everything else is ignored. */
export function isFromWebviewMessage(value: unknown): value is FromWebviewMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  const key = typeof message['key'] === 'string';
  switch (message['type']) {
    case 'ready':
    case 'refresh':
      return true;
    case 'setFavorite':
      return key && typeof message['favorite'] === 'boolean';
    case 'rename':
      return key && typeof message['title'] === 'string';
    case 'resetTitle':
    case 'resume':
    case 'copyId':
      return key;
    default:
      return false;
  }
}

/**
 * All texts of the WebView. The WebView cannot call `vscode.l10n.t`, so the extension
 * translates this list and puts it into the HTML (`data-strings`). `{0}` is a placeholder.
 */
export const WEBVIEW_STRINGS = [
  'Search sessions',
  'Filter by agent',
  'All agents',
  'Refresh',
  'Loading sessions from the container…',
  'Try Again',
  'No sessions yet. Start an agent with "AI Tools: Open coding environment".',
  'No sessions match your search.',
  '{0} sessions',
  '{0} of {1} sessions',
  'Sessions',
  'Add to favorites',
  'Remove from favorites',
  'Original title: {0}',
  'renamed',
  'Rename (F2)',
  'Reset title',
  'Copy session ID',
  'Resume',
  'Session title',
] as const;

export type WebviewString = (typeof WEBVIEW_STRINGS)[number];
