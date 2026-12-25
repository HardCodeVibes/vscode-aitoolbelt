// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { MAX_EXPORT_BYTES, isMockupMessage } from '../src/mockups/protocol';

const size = { width: 390, height: 844 };

describe('isMockupMessage', () => {
  it.each([
    { type: 'ready' },
    { type: 'setFeedback', chosen: true, comment: 'x'.repeat(2000), seq: 1 },
    { type: 'sendFeedback' },
    { type: 'requestExportLibrary' },
    { type: 'requestZipDesigns' },
    { type: 'save', format: 'pngScreen', data: 'AA==' },
    { type: 'save', format: 'figmaHtml', data: '<p>' },
    { type: 'saveHtml' },
    {
      type: 'saveZip',
      items: [
        { id: 'a', size, png: 'AA==', svg: '<svg/>' },
        { id: 'b', size },
      ],
    },
    { type: 'sendToFigma', html: '<p>' },
    { type: 'figmaCopied' },
    { type: 'exportFailed', format: 'zip', reason: 'timeout' },
  ])('accepts $type', (message) => {
    expect(isMockupMessage(message)).toBe(true);
  });

  it.each([
    undefined,
    null,
    [],
    { type: 'nope' },
    { type: 'setFeedback', chosen: 1, comment: '', seq: 1 },
    { type: 'setFeedback', chosen: true, comment: '' },
    { type: 'setFeedback', chosen: true, comment: '', seq: -1 },
    { type: 'setFeedback', chosen: true, comment: 'x'.repeat(2001), seq: 1 },
    { type: 'save', format: 'exe', data: '' },
    { type: 'save', format: 'zip', data: '' },
    { type: 'save', format: 'svg', data: 1 },
    { type: 'saveZip', items: Array.from({ length: 21 }, () => ({ id: 'a', size })) },
    { type: 'saveZip', items: [{ id: 'a' }] },
    { type: 'saveZip', items: [{ id: 'a', size: { width: 1e9, height: 1 } }] },
    { type: 'saveZip', items: [{ id: 'a', size, png: 1 }] },
    { type: 'sendToFigma' },
    { type: 'exportFailed', format: 'nope', reason: 'failed' },
    // Free text could come from the mockup and hold a link that VS Code makes clickable.
    { type: 'exportFailed', format: 'svg', reason: 'see [details](command:x)' },
  ])('refuses %j', (message) => {
    expect(isMockupMessage(message)).toBe(false);
  });

  it('refuses exports over 50 MB', () => {
    const text = 'x'.repeat(MAX_EXPORT_BYTES + 1);
    expect(isMockupMessage({ type: 'save', format: 'svg', data: text })).toBe(false);
    // Base64 is 4/3 of the size, so the same text is fine for a PNG.
    expect(isMockupMessage({ type: 'save', format: 'pngFull', data: text })).toBe(true);
  });
});
