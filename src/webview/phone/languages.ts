// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The languages of the reader. It needs CodeMirror, so load it only with `import()`: the list of windows
 * must be there fast.
 */

import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import type { Extension } from '@codemirror/state';
import type { Parser } from '@lezer/common';

import { t } from './strings';

export const PLAIN = 'Plain Text';

/** PLAIN first, then by name. */
export const LANGUAGE_NAMES: readonly string[] = [
  PLAIN,
  ...languages
    .map(({ name }) => name)
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })),
];

/** Language ids of VS Code that CodeMirror does not know by this name. */
const NAMES_BY_ID: Record<string, string> = {
  'cuda-cpp': 'C++',
  dockercompose: 'YAML',
  handlebars: 'HTML',
  javascriptreact: 'JSX',
  jsonc: 'JSON',
  jsonl: 'JSON',
  mdx: 'Markdown',
  'objective-cpp': 'Objective-C++',
  razor: 'HTML',
  shellscript: 'Shell',
  snippets: 'JSON',
  typescriptreact: 'TSX',
  vb: 'VB.NET',
};

/** The same for the endings of files. */
const NAMES_BY_ENDING: Record<string, string> = {
  'code-workspace': 'JSON',
  ipynb: 'JSON',
  jsonc: 'JSON',
  jsonl: 'JSON',
  mdx: 'Markdown',
  zsh: 'Shell',
};

/** First the language id of VS Code, then the file name. */
export function languageNameFor(vscodeLanguage: string, fileName: string): string {
  const lower = fileName.toLowerCase();
  return (
    NAMES_BY_ID[vscodeLanguage] ??
    LanguageDescription.matchLanguageName(languages, vscodeLanguage, false)?.name ??
    NAMES_BY_ENDING[lower.slice(lower.lastIndexOf('.') + 1)] ??
    (
      LanguageDescription.matchFilename(languages, fileName) ??
      LanguageDescription.matchFilename(languages, lower)
    )?.name ??
    PLAIN
  );
}

/** Undefined: text without colors. */
export async function loadLanguage(name: string): Promise<Extension | undefined> {
  return await languages.find((language) => language.name === name)?.load();
}

/** For colors without an editor. Undefined: text without colors. */
export async function loadParser(name: string): Promise<Parser | undefined> {
  return (await languages.find((language) => language.name === name)?.load())?.language.parser;
}

/** The names of languages are the same in all translations. */
export const shownName = (name: string): string => (name === PLAIN ? t(PLAIN) : name);
