// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { isChangelogMessage, isWebLink } from '../src/changelog/protocol';

describe('changelog protocol', () => {
  it('accepts only known messages', () => {
    expect(isChangelogMessage({ type: 'ready' })).toBe(true);
    expect(isChangelogMessage({ type: 'setShowOnUpdate', value: false })).toBe(true);
    expect(isChangelogMessage({ type: 'setShowOnUpdate', value: 'no' })).toBe(false);
    expect(isChangelogMessage({ type: 'openLink', url: 1 })).toBe(false);
    expect(isChangelogMessage({ type: 'runCommand' })).toBe(false);
    expect(isChangelogMessage(undefined)).toBe(false);
  });

  it('opens only web links', () => {
    expect(isWebLink('https://github.com/HardCodeVibes/vscode-aitoolbelt')).toBe(true);
    expect(isWebLink('http://example.com')).toBe(true);
    expect(isWebLink('command:workbench.action.reloadWindow')).toBe(false);
    expect(isWebLink('file:///etc/passwd')).toBe(false);
    expect(isWebLink('javascript:alert(1)')).toBe(false);
    expect(isWebLink('/relative')).toBe(false);
  });
});
