// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { buildMockupPanelHtml } from '../src/mockups/panelHtml';

const html = buildMockupPanelHtml({
  cspSource: 'https://src.test',
  lang: 'en',
  title: '</script><img onerror=x>',
  scriptUri: 'https://src.test/a.js',
  styleUri: 'https://src.test/a.css',
  codiconCssUri: 'https://src.test/c.css',
  strings: { Fit: '"><img onerror=y>' },
});

describe('buildMockupPanelHtml', () => {
  it('allows inline scripts for the mockup, but no network and no frames from the web', () => {
    const S = 'https://src.test';
    expect(html).toContain(
      `content="default-src 'none'; script-src ${S} 'unsafe-inline'; style-src ${S} 'unsafe-inline'; img-src ${S} data: blob:; font-src ${S} data: blob:; media-src data: blob:; connect-src data: blob:; frame-src 'none'; form-action 'none'; base-uri 'none'"`,
    );
    // A nonce would turn off 'unsafe-inline', and the mockups could not run.
    expect(html).not.toContain('nonce');
  });

  it('escapes all texts', () => {
    expect(html).not.toContain('<img');
    expect(html.match(/<script/g)).toHaveLength(1);
  });
});
