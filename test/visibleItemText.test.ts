// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { itemText } from '../src/archives/visibleText';

describe('itemText', () => {
  it('leaves no icon of VS Code in a text of somebody else', () => {
    expect(itemText('$(verified) shop $(sync~spin)')).toBe('$ (verified) shop $ (sync~spin)');
    expect(itemText('$\u{200b}(verified)')).toBe('$[U+200B](verified)');
  });

  it('keeps other texts', () => {
    expect(itemText('api/shop (2) $5.http-workflows')).toBe('api/shop (2) $5.http-workflows');
  });
});
