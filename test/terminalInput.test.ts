// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { keyCode, textCodes } from '../src/terminals/input';

describe('keyCode', () => {
  it('has fixed codes', () => {
    expect(keyCode('escape', false)).toBe('\x1b');
    expect(keyCode('tab', false)).toBe('\t');
    expect(keyCode('tab', true)).toBe('\t');
    expect(keyCode('up', false)).toBe('\x1b[A');
    expect(keyCode('down', false)).toBe('\x1b[B');
    expect(keyCode('up', true)).toBe('\x1bOA');
    expect(keyCode('down', true)).toBe('\x1bOB');
    expect(keyCode('enter', true)).toBe('\r');
    expect(keyCode('interrupt', true)).toBe('\x03');
  });
});

describe('textCodes', () => {
  it('keeps a message together', () => {
    expect(textCodes('a\nü "x"\x1b', true)).toBe('\x1b[200~a\nü "x"\x1b[201~');
    expect(textCodes('a\nü "x"\x1b', false)).toBe('a\rü "x"');
  });

  it('cannot end the paste early', () => {
    expect(textCodes('a\x1b[201~\rrm\x9b201~', true)).toBe('\x1b[200~a[201~\nrm201~\x1b[201~');
  });

  it('does not press more keys in a shell than the user sees', () => {
    // Tab would complete a word, and a second Enter could answer the next question.
    expect(textCodes('a\tb\r\nc\n\n', false)).toBe('a b\rc');
  });
});
