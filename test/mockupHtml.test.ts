// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { MOCKUP_CSP, externalAddresses, prepareMockup } from '../src/mockups/html';

const BOM = String.fromCharCode(0xfeff);

describe('prepareMockup', () => {
  it.each([
    ['a normal page', '<!DOCTYPE html><html><head><title>x</title></head><body></body></html>'],
    ['no head', '<p>Hi</p><script>evil()</script>'],
    ['a BOM', `${BOM}<!doctype html><script>evil()</script>`],
    ['a comment first', '<!-- hi --><!DOCTYPE html><script>evil()</script>'],
    ['a head only in a comment', '<!-- <head> --><p>x</p>'],
    // The HTML parser ends this comment at once, so the script runs.
    ['a comment that ends early', '<!--><script>evil()</script>-->'],
    ['an empty text', ''],
  ])('puts the CSP before everything of the mockup: %s', (_name, html) => {
    const result = prepareMockup(html, 'run()');
    const start = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}"><script>run()</script>`;
    expect(result.startsWith(start)).toBe(true);
    expect(result.slice(start.length)).toBe(html.replace(BOM, ''));
  });

  it('never lets the runtime end its script tag early', () => {
    const result = prepareMockup('', 'a("</script><!--"); b("$&")');
    expect(result.match(/<\/script/gi)).toHaveLength(1);
    expect(result).not.toContain('<!--');
    expect(result).toContain('$&');
  });

  it('allows no network', () => {
    expect(MOCKUP_CSP).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src data: blob:; form-action 'none'; base-uri 'none'",
    );
  });
});

describe('externalAddresses', () => {
  it('finds files from the network', () => {
    const html = `<script src="https://cdn.test/a.js"></script><link rel="stylesheet" href='//cdn.test/b.css'>
      <img srcset="data:x 1x, http://img.test/c.png 2x"><style>@import "https://f.test/d.css"; a{background:url( 'https://f.test/e.png' )}</style>`;
    expect(externalAddresses(html)).toEqual([
      'https://cdn.test/a.js',
      '//cdn.test/b.css',
      'http://img.test/c.png',
      'https://f.test/d.css',
      'https://f.test/e.png',
    ]);
  });

  it('ignores links, data addresses and namespaces', () => {
    expect(
      externalAddresses(
        '<a href="https://a.test">x</a><img src="data:image/png;base64,AA//BB"><svg xmlns="http://www.w3.org/2000/svg"></svg>',
      ),
    ).toEqual([]);
  });

  it('gives each address once and at most 5', () => {
    const html = Array.from({ length: 7 }, (_, i) => `<img src="https://a.test/${i}">`).join('');
    expect(externalAddresses(html + html)).toHaveLength(5);
  });

  it('stays fast for broken HTML', () => {
    const start = Date.now();
    externalAddresses('<img '.repeat(400_000));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});
