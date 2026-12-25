// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: reads the .manifest file of an AI app and names the files of an app.
import JSON5 from 'json5';

export interface AppManifest {
  author?: string;
  displayName?: string;
  description?: string;
  version?: string;
}

export const APP_ENTRY = 'view.tsx';
export const APP_EDITOR = 'editor.ts';
export const APP_MANIFEST = '.manifest';
export const AI_APP_EXT = '.ai-app';

/** Icon file names, in the order of preference. */
export const ICON_FILES = [
  'icon.svg',
  'icon.png',
  'icon.jpg',
  'icon.jpeg',
  'icon.webp',
  'icon.gif',
] as const;

const STRING_KEYS = ['author', 'displayName', 'description', 'version'] as const;

// The official semver.org expression.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function isStringKey(key: string): key is (typeof STRING_KEYS)[number] {
  return (STRING_KEYS as readonly string[]).includes(key);
}

export function parseManifest(
  text: string,
): { ok: true; value: AppManifest; warnings: string[] } | { ok: false; error: string } {
  if (text.trim() === '') {
    return { ok: true, value: {}, warnings: [] };
  }

  let data: unknown;
  try {
    data = JSON5.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `The .manifest file is not valid JSON5: ${reason}` };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, error: 'The .manifest file must contain an object.' };
  }

  const value: AppManifest = {};
  const warnings: string[] = [];
  for (const [key, entry] of Object.entries(data)) {
    if (!isStringKey(key)) {
      warnings.push(`Unknown key "${key}"`);
      continue;
    }
    if (typeof entry !== 'string') {
      return { ok: false, error: `The key "${key}" in .manifest must be a string.` };
    }
    if (key === 'version' && !SEMVER.test(entry)) {
      return {
        ok: false,
        error: `The key "version" in .manifest must be a semantic version like 1.0.0, not "${entry}".`,
      };
    }
    value[key] = entry;
  }
  return { ok: true, value, warnings };
}

/** The app name of a file or folder name: a trailing ".ai-app" is removed (any case). */
export function appNameOf(fileOrFolderName: string): string {
  return fileOrFolderName.toLowerCase().endsWith(AI_APP_EXT)
    ? fileOrFolderName.slice(0, -AI_APP_EXT.length)
    : fileOrFolderName;
}

/** The first icon file name that exists, by the order of `ICON_FILES`. */
export function pickIcon(fileNames: readonly string[]): string | undefined {
  return ICON_FILES.find((icon) => fileNames.includes(icon));
}
