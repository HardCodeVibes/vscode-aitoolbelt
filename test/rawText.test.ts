// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  MAX_RAW_TEXT_BYTES,
  chooseEditor,
  rawTextOf,
  rawTextProblem,
  startsShellMode,
} from '../src/prompts/rawText';

describe('rawTextOf', () => {
  it('uses the whole document without a selection', () => {
    expect(rawTextOf('a\r\nb', [])).toBe('a\nb');
    expect(rawTextOf('abc', [{ start: 1, text: '' }])).toBe('abc');
  });
  it('joins selections in document order and ignores empty ones', () => {
    const selections = [
      { start: 9, text: 'two' },
      { start: 5, text: '' },
      { start: 0, text: 'one' },
    ];
    expect(rawTextOf('one, and two', selections)).toBe('one\ntwo');
  });
  it('does not replace a white space selection with the document', () => {
    expect(rawTextOf('a  b', [{ start: 1, text: '  ' }])).toBe('  ');
  });
});

describe('rawTextProblem', () => {
  it('checks empty text and the size in UTF-8 bytes', () => {
    expect(rawTextProblem(' \n\t')).toBe('empty');
    expect(rawTextProblem('x')).toBeUndefined();
    expect(rawTextProblem('a'.repeat(MAX_RAW_TEXT_BYTES))).toBeUndefined();
    expect(rawTextProblem('a'.repeat(MAX_RAW_TEXT_BYTES + 1))).toBe('tooLarge');
    expect(rawTextProblem('ä'.repeat(MAX_RAW_TEXT_BYTES / 2 + 1))).toBe('tooLarge');
  });
});

describe('startsShellMode', () => {
  it('finds "!" at the start, also after white space and control characters', () => {
    expect(startsShellMode('!ls')).toBe(true);
    expect(startsShellMode('![Logo](a.png)')).toBe(true);
    expect(startsShellMode(' \n\x00!ls')).toBe(true);
    expect(startsShellMode('Hello!')).toBe(false);
    expect(startsShellMode('/review')).toBe(false);
  });
});

describe('chooseEditor', () => {
  const a1 = { uri: 'file:///a', id: 1 };
  const a2 = { uri: 'file:///a', id: 2 };
  const b = { uri: 'file:///b', id: 3 };
  it('prefers the active editor of the document', () => {
    expect(chooseEditor('file:///a', a2, [a1, a2, b])).toBe(a2);
    expect(chooseEditor('file:///a', b, [a1, b])).toBe(a1);
  });
  it('falls back to the active editor', () => {
    expect(chooseEditor(undefined, b, [a1, b])).toBe(b);
    expect(chooseEditor('file:///c', b, [a1, b])).toBe(b);
    expect(chooseEditor(undefined, undefined, [a1])).toBeUndefined();
  });
});
