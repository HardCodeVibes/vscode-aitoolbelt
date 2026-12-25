// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { isFromAppMessage, isToAppMessage } from '../src/apps/protocol';

describe('app protocol', () => {
  it('isFromAppMessage accepts app and ready messages', () => {
    expect(isFromAppMessage({ type: 'app', data: { a: 1 } })).toBe(true);
    expect(isFromAppMessage({ type: 'app' })).toBe(true);
    expect(isFromAppMessage({ type: 'ready' })).toBe(true);
  });

  it('isFromAppMessage refuses other types', () => {
    expect(isFromAppMessage({ type: 'error', text: 'x' })).toBe(false);
    expect(isFromAppMessage({ type: 'other' })).toBe(false);
    expect(isFromAppMessage({})).toBe(false);
    expect(isFromAppMessage(null)).toBe(false);
    expect(isFromAppMessage('ready')).toBe(false);
    expect(isFromAppMessage([])).toBe(false);
  });

  it('isToAppMessage checks app and error messages', () => {
    expect(isToAppMessage({ type: 'app', data: 1 })).toBe(true);
    expect(isToAppMessage({ type: 'error', text: 'x' })).toBe(true);
    expect(isToAppMessage({ type: 'error' })).toBe(false);
    expect(isToAppMessage({ type: 'error', text: 5 })).toBe(false);
    expect(isToAppMessage({ type: 'ready' })).toBe(false);
    expect(isToAppMessage(undefined)).toBe(false);
  });
});
