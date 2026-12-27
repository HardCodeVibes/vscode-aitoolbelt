// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { API_STRINGS, isApiMessage } from '../src/api/protocol';

const ID = '1766700000000-01234567-89ab-cdef-0123-456789abcdef';

describe('isApiMessage', () => {
  it.each([
    { type: 'ready' },
    { type: 'openText' },
    { type: 'cancel' },
    { type: 'clearHistory' },
    { type: 'approveScripts' },
    { type: 'edit', text: 'x'.repeat(1_000_000) },
    { type: 'copyAs', format: 'curl', text: 'GET /' },
    { type: 'fill', endpointId: 'GET /' },
    { type: 'info', endpointId: 'GET /' },
    { type: 'setServer', url: 'http://localhost' },
    { type: 'setServer', url: '' },
    { type: 'setValue', name: 'a', value: '' },
    { type: 'setEnvironment', name: '' },
    { type: 'choosePath', name: 'a' },
    { type: 'runScript', name: 'a' },
    { type: 'cancelScript', name: 'a' },
    { type: 'send', text: '', allowEmpty: false },
    { type: 'openEntry', id: ID },
    { type: 'deleteEntry', id: ID },
    { type: 'useEntry', id: ID },
    { type: 'openResponse', id: ID },
    { type: 'save', id: ID, choice: 'headers' },
  ])('accepts $type', (message) => {
    expect(isApiMessage(message)).toBe(true);
  });

  const long = 'x'.repeat(1_000_001);
  it.each([
    [null],
    ['ready'],
    [{}],
    [{ type: 'other' }],
    [{ type: 'edit' }],
    [{ type: 'edit', text: 1 }],
    [{ type: 'edit', text: long }],
    [{ type: 'copyAs', format: 'cmd', text: '' }],
    [{ type: 'copyAs', format: 'toString', text: '' }],
    [{ type: 'copyAs', format: 'curl', text: long }],
    [{ type: 'fill' }],
    [{ type: 'fill', endpointId: '' }],
    [{ type: 'info', endpointId: 'x'.repeat(10_001) }],
    [{ type: 'setServer', url: 1 }],
    [{ type: 'setServer', url: 'x'.repeat(10_001) }],
    [{ type: 'setServer', url: 'http://a\nb' }],
    [{ type: 'setValue', name: '', value: 'a' }],
    [{ type: 'setValue', name: 'a' }],
    [{ type: 'setValue', name: 'a', value: long }],
    [{ type: 'setEnvironment' }],
    [{ type: 'setEnvironment', name: 'x'.repeat(10_001) }],
    [{ type: 'choosePath' }],
    [{ type: 'runScript', name: 5 }],
    [{ type: 'cancelScript', name: '' }],
    [{ type: 'send', text: '' }],
    [{ type: 'send', text: '', allowEmpty: 1 }],
    [{ type: 'send', text: long, allowEmpty: true }],
    [{ type: 'openEntry' }],
    [{ type: 'deleteEntry' }],
    [{ type: 'deleteEntry', id: undefined }],
    [{ type: 'deleteEntry', id: '../x' }],
    [{ type: 'useEntry', id: `${ID}/..` }],
    [{ type: 'openResponse', id: 1 }],
    [{ type: 'save', id: ID }],
    [{ type: 'save', id: ID, choice: 'request' }],
    [{ type: 'save', id: '', choice: 'all' }],
  ])('refuses %j', (message) => {
    expect(isApiMessage(message)).toBe(false);
  });
});

it('has each text of the view once', () => {
  expect(new Set(API_STRINGS).size).toBe(API_STRINGS.length);
});
