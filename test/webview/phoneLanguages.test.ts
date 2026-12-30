// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { highlightTree } from '@lezer/highlight';
import { language, syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import {
  LANGUAGE_NAMES,
  languageNameFor,
  loadLanguage,
  PLAIN,
} from '../../src/webview/phone/languages';
import { codeColors } from '../../src/webview/phone/TextView';

describe('languageNameFor', () => {
  it.each([
    ['typescriptreact', 'a', 'TSX'],
    ['javascriptreact', 'a', 'JSX'],
    ['typescript', 'a', 'TypeScript'],
    ['csharp', 'a', 'C#'],
    ['shellscript', 'a', 'Shell'],
    ['dockerfile', 'a', 'Dockerfile'],
    ['jsonc', 'a', 'JSON'],
    ['objective-cpp', 'a', 'Objective-C++'],
    ['vb', 'a', 'VB.NET'],
    ['makefile', 'Makefile', PLAIN],
    ['plaintext', 'a.rs', 'Rust'],
    ['', 'a.py', 'Python'],
    ['', 'MAIN.PY', 'Python'],
    ['', 'Dockerfile', 'Dockerfile'],
    ['', 'tsconfig.jsonc', 'JSON'],
    ['', 'Übung #1.ts', 'TypeScript'],
    ['unknown', 'a.unknown', PLAIN],
    ['', '', PLAIN],
  ])('%s, %s: %s', (id, fileName, name) => {
    expect(languageNameFor(id, fileName)).toBe(name);
    expect(LANGUAGE_NAMES).toContain(name);
  });
});

it('has the plain text first, then all languages by name', () => {
  const [first, ...rest] = LANGUAGE_NAMES;
  expect(first).toBe(PLAIN);
  expect(rest.length).toBeGreaterThan(100);
  expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  expect(new Set(LANGUAGE_NAMES).size).toBe(LANGUAGE_NAMES.length);
});

describe('loadLanguage', () => {
  it('loads nothing for plain text and for unknown names', async () => {
    expect(await loadLanguage(PLAIN)).toBeUndefined();
    expect(await loadLanguage('Nothing')).toBeUndefined();
  });

  it.each([
    ['TypeScript', 'const a = 1;'],
    ['Python', 'def a(): pass'],
    ['CSS', 'a { color: red }'],
    ['Shell', 'if true; then echo 1; fi'],
  ])('%s has colors', async (name, doc) => {
    const extension = await loadLanguage(name);
    const state = EditorState.create({ doc, extensions: extension ?? [] });
    expect(state.facet(language)).not.toBeNull();
    const marks: string[] = [];
    highlightTree(syntaxTree(state), codeColors, (from, to) => {
      marks.push(doc.slice(from, to));
    });
    expect(marks).not.toEqual([]);
  });
});
