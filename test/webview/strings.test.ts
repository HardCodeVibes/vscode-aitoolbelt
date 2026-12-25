// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '';
});

async function loadT() {
  return (await import('../../src/webview/strings')).t;
}

describe('t', () => {
  it('uses English and fills placeholders without translations', async () => {
    const t = await loadT();
    expect(t('{0} of {1} sessions', 2, 5)).toBe('2 of 5 sessions');
  });

  it('uses the translations from data-strings', async () => {
    const root = document.createElement('div');
    root.id = 'root';
    root.dataset['strings'] = JSON.stringify({
      Resume: 'Fortsetzen',
      '{0} sessions': '{0} Sitzungen',
    });
    document.body.append(root);
    const t = await loadT();
    expect(t('Resume')).toBe('Fortsetzen');
    expect(t('{0} sessions', 3)).toBe('3 Sitzungen');
    expect(t('Refresh')).toBe('Refresh');
  });

  it('ignores broken data', async () => {
    document.body.innerHTML = '<div id="root" data-strings="{oops"></div>';
    const t = await loadT();
    expect(t('Resume')).toBe('Resume');
  });
});
