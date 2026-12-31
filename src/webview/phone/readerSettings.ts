// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { useCallback, useState } from 'react';

const KEY = 'aitoolbelt.reader';
export const MAX_FILES = 200;

export interface ReaderSettings {
  isWrapped: boolean;
  isLarge: boolean;
  /** Markdown files show the rendered text. */
  isPreview: boolean;
  /** All columns of a terminal fit into the page. */
  isWholeWidth: boolean;
  /** File and name of the language that the user picked for it, the oldest first. */
  languages: readonly (readonly [string, string])[];
}

const isEntry = (value: unknown): value is [string, string] =>
  Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === 'string');

function read(): ReaderSettings {
  let saved: Partial<Record<keyof ReaderSettings, unknown>> = {};
  try {
    saved = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as typeof saved;
  } catch {
    // Blocked by the browser, or not from us.
  }
  const { isWrapped, isLarge, isPreview, isWholeWidth, languages } = saved;
  return {
    isWrapped: isWrapped === true,
    isLarge: isLarge === true,
    isPreview: isPreview === true,
    isWholeWidth: isWholeWidth === true,
    languages: Array.isArray(languages) ? languages.filter(isEntry).slice(-MAX_FILES) : [],
  };
}

/** Without a name, the page picks the language again. */
export function setLanguage(
  settings: ReaderSettings,
  file: string,
  name: string | undefined,
): ReaderSettings {
  const others = settings.languages.filter(([other]) => other !== file);
  return {
    ...settings,
    languages: name === undefined ? others : [...others, [file, name] as const].slice(-MAX_FILES),
  };
}

export function useReaderSettings(): [ReaderSettings, (next: ReaderSettings) => void] {
  const [settings, setSettings] = useState(read);
  const change = useCallback((next: ReaderSettings) => {
    setSettings(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Blocked or full. The settings then work until the page is closed.
    }
  }, []);
  return [settings, change];
}
