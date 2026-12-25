// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { PROMPT_STRINGS, isPromptMessage } from '../src/prompts/protocol';

describe('isPromptMessage', () => {
  it('accepts every valid message', () => {
    const valid: unknown[] = [
      { type: 'ready' },
      { type: 'setValue', name: 'A', value: '' },
      { type: 'choosePath', name: 'A' },
      { type: 'runScript', name: 'A' },
      { type: 'cancelScript', name: 'A' },
      { type: 'approveScripts' },
      { type: 'send', submit: false },
      { type: 'send', submit: true },
      { type: 'setEnvironment', key: 'k' },
      { type: 'openText' },
    ];
    for (const message of valid) {
      expect(isPromptMessage(message), JSON.stringify(message)).toBe(true);
    }
  });

  it('refuses broken messages', () => {
    const invalid: unknown[] = [
      null,
      undefined,
      'ready',
      42,
      {},
      { type: 'unknown' },
      { type: 'setValue', value: 'x' },
      { type: 'setValue', name: 'A' },
      { type: 'setValue', name: 1, value: 'x' },
      { type: 'choosePath' },
      { type: 'runScript', name: 5 },
      { type: 'cancelScript' },
      [],
      [{ type: 'ready' }],
      { type: 'setValue', name: 'A', value: 1 },
      { type: 'setValue', name: '', value: 'x' },
      { type: 'choosePath', name: '' },
      { type: 'runScript', name: '' },
      { type: 'cancelScript', name: '' },
      { type: 'send', submit: null },
      { type: 'setEnvironment', key: 5 },
      { type: 'send' },
      { type: 'send', submit: 'yes' },
      { type: 'setEnvironment' },
    ];
    for (const message of invalid) {
      expect(isPromptMessage(message), JSON.stringify(message)).toBe(false);
    }
  });
});

describe('PROMPT_STRINGS', () => {
  it('has no duplicates', () => {
    expect(new Set(PROMPT_STRINGS).size).toBe(PROMPT_STRINGS.length);
  });
});
