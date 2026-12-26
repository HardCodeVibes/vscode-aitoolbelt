// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { isBoardMessage, isViewState, sendText } from '../src/boards/protocol';
import { LIMITS } from '../src/boards/types';

const VIEW = {
  filter: { text: '', types: ['bug'], priorities: [], blocked: false },
  collapsed: [1, 2],
  withoutEpicCollapsed: true,
};
const add = { op: 'add', type: 'task', title: 'One' };
/** The longest base64 text of a 5 MB image. */
const MAX_BASE64 = Math.ceil(LIMITS.imageBytes / 3) * 4;

describe('isBoardMessage', () => {
  it.each([
    { type: 'ready' },
    { type: 'openJson' },
    { type: 'apply', request: 0, operations: [add, { op: 'access', value: false }] },
    { type: 'openLink', href: 'a.md' },
    { type: 'image', src: 'a.png' },
    { type: 'attachFile', request: 1 },
    { type: 'pasteImage', request: 2, data: 'aGVsbG8=' },
    { type: 'sendToAgent', id: 1 },
    { type: 'view', view: VIEW },
  ])('accepts $type', (message) => {
    expect(isBoardMessage(message)).toBe(true);
  });

  it.each([
    ['nothing', null],
    ['an unknown type', { type: 'other' }],
    ['a wrong operation', { type: 'apply', request: 1, operations: [{ ...add, title: '' }] }],
    ['an unknown operation', { type: 'apply', request: 1, operations: [{ op: 'format' }] }],
    ['no operation', { type: 'apply', request: 1, operations: [] }],
    ['too many operations', { type: 'apply', request: 1, operations: Array(51).fill(add) }],
    ['a negative request', { type: 'apply', request: -1, operations: [add] }],
    ['a request that is no whole number', { type: 'attachFile', request: 1.5 }],
    ['a link that is no text', { type: 'openLink', href: 1 }],
    ['a very long link', { type: 'openLink', href: 'a'.repeat(5000) }],
    ['a very long image address', { type: 'image', src: 'a'.repeat(5000) }],
    ['an image above 5 MB', { type: 'pasteImage', request: 1, data: 'A'.repeat(MAX_BASE64 + 4) }],
    ['data that is no base64', { type: 'pasteImage', request: 1, data: 'data:image/png,x' }],
    ['a card id 0', { type: 'sendToAgent', id: 0 }],
    ['no view', { type: 'view' }],
    ['a view with a wrong filter', { type: 'view', view: { ...VIEW, filter: {} } }],
    ['a view with another field', { type: 'view', view: { ...VIEW, more: 'x' } }],
    [
      'a view with a very long search',
      { type: 'view', view: { ...VIEW, filter: { ...VIEW.filter, text: 'a'.repeat(201) } } },
    ],
  ])('refuses %s', (_name, message) => {
    expect(isBoardMessage(message)).toBe(false);
  });

  it('accepts the largest image', () => {
    const data = 'A'.repeat(MAX_BASE64);
    expect(isBoardMessage({ type: 'pasteImage', request: 1, data })).toBe(true);
  });
});

describe('isViewState', () => {
  it('limits the list of collapsed rows', () => {
    expect(isViewState({ ...VIEW, collapsed: Array(LIMITS.cards).fill(1) })).toBe(true);
    expect(isViewState({ ...VIEW, collapsed: Array(LIMITS.cards + 1).fill(1) })).toBe(false);
  });
});

describe('sendText', () => {
  it('names the card, the board and the tool', () => {
    expect(sendText('/workspace/.aitools/boards/shop.ai-board', 12)).toBe(
      'Work on card #12 of the board /workspace/.aitools/boards/shop.ai-board. Read it with vscode_get_board_cards.',
    );
  });
});
