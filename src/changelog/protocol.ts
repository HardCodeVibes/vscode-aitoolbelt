// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the "Changelog" WebView. */

import type { ChangelogSection } from './changelog';

export type ChangelogToWebview = {
  type: 'changelog';
  /** "update": only the new versions; "all": every version. */
  mode: 'update' | 'all';
  sections: ChangelogSection[];
  /** The version before the update (mode "update"). */
  since?: string;
  current: string;
  /** Value of the setting `aitoolbelt.showChangelogOnUpdate`. */
  showOnUpdate: boolean;
};

export type ChangelogFromWebview =
  | { type: 'ready' }
  | { type: 'showAll' }
  | { type: 'setShowOnUpdate'; value: boolean }
  | { type: 'openLink'; url: string };

export function isChangelogMessage(value: unknown): value is ChangelogFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'showAll':
      return true;
    case 'setShowOnUpdate':
      return typeof message['value'] === 'boolean';
    case 'openLink':
      return typeof message['url'] === 'string';
    default:
      return false;
  }
}

/** Only web links may be opened from the changelog. */
export function isWebLink(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** All texts of the Changelog WebView (translated by the extension, see WEBVIEW_STRINGS). */
export const CHANGELOG_STRINGS = [
  "What's New in AI ToolBelt",
  'Updated from {0} to {1}',
  'All versions',
  'Version {0}',
  'Show All Versions',
  'Show after updates',
  'Open the changelog any time with "AI Tools: Show changelog".',
  'No changes to show.',
] as const;

export type ChangelogString = (typeof CHANGELOG_STRINGS)[number];
