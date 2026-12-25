// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Reads and changes the "sessions" part of workspace/.aitools/settings.user.json.
 * Pure functions only. Other keys of the file are always kept.
 *
 * Format:
 *   { "sessions": { "<agent>:<id>": { "title": "...", "favorite": true } } }
 */

import type { SessionSettings } from './model';

export const SETTINGS_USER_FILE = 'workspace/.aitools/settings.user.json';
export const MAX_CUSTOM_TITLE_LENGTH = 200;

/** Parses the file. An empty file is `{}`. Throws if it is not a JSON object. */
export function parseSettingsFile(text: string): Record<string, unknown> {
  if (text.trim() === '') {
    return {};
  }
  const data: unknown = JSON.parse(text);
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('The file does not contain a JSON object.');
  }
  return data as Record<string, unknown>;
}

export function readSessionSettings(
  settings: Record<string, unknown>,
): Record<string, SessionSettings> {
  const sessions = settings['sessions'];
  if (typeof sessions !== 'object' || sessions === null || Array.isArray(sessions)) {
    return {};
  }
  const result: Record<string, SessionSettings> = {};
  for (const [key, value] of Object.entries(sessions as Record<string, unknown>)) {
    if (key === '__proto__' || typeof value !== 'object' || value === null) {
      continue;
    }
    const entry = value as Record<string, unknown>;
    const item: SessionSettings = {};
    if (typeof entry['title'] === 'string') {
      item.title = entry['title'];
    }
    if (entry['favorite'] === true) {
      item.favorite = true;
    }
    result[key] = item;
  }
  return result;
}

/**
 * Returns a copy of the settings with the change for one session.
 * `undefined` in the change removes that value. Empty entries are removed.
 */
export function updateSessionSettings(
  settings: Record<string, unknown>,
  key: string,
  change: { title?: string | undefined; favorite?: boolean | undefined },
): Record<string, unknown> {
  const rawSessions = settings['sessions'];
  const sessions: Record<string, unknown> =
    typeof rawSessions === 'object' && rawSessions !== null && !Array.isArray(rawSessions)
      ? { ...(rawSessions as Record<string, unknown>) }
      : {};

  const current = sessions[key];
  const entry: Record<string, unknown> =
    typeof current === 'object' && current !== null
      ? { ...(current as Record<string, unknown>) }
      : {};

  if ('title' in change) {
    const title = change.title?.replace(/\s+/g, ' ').trim().slice(0, MAX_CUSTOM_TITLE_LENGTH);
    if (title) {
      entry['title'] = title;
    } else {
      delete entry['title'];
    }
  }
  if ('favorite' in change) {
    if (change.favorite) {
      entry['favorite'] = true;
    } else {
      delete entry['favorite'];
    }
  }

  if (Object.keys(entry).length > 0) {
    return { ...settings, sessions: { ...sessions, [key]: entry } };
  }
  // Filter instead of `delete` with a computed key.
  return {
    ...settings,
    sessions: Object.fromEntries(Object.entries(sessions).filter(([k]) => k !== key)),
  };
}

export function stringifySettingsFile(settings: Record<string, unknown>): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}
