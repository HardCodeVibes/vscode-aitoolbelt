// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  snapdom: vi.fn(),
  toCanvas: vi.fn(),
  vector: vi.fn(() => 'vector-plugin'),
}));

vi.mock('@zumer/snapdom', () => ({
  snapdom: Object.assign(mocks.snapdom, { toCanvas: mocks.toCanvas }),
}));
vi.mock('@zumer/snapdom-vector', () => ({ vector: mocks.vector }));

import { pngScale, runExport, staticHtml } from '../../src/webview/mockups/exportLibrary';

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

describe('pngScale', () => {
  it('is 2, or less for a big page', () => {
    expect(pngScale(1440, 900)).toBe(2);
    expect(pngScale(390, 16_384)).toBe(1);
    expect(pngScale(390, 32_768)).toBe(0.5);
    expect(pngScale(0, 0)).toBe(2);
  });
});

describe('staticHtml', () => {
  it('has the current state without code, and leaves the page alone', () => {
    document.body.innerHTML =
      '<script>a()</script><button onclick="b()">B</button><input id="t" value="old"><input id="c" type="checkbox"><input id="d" type="checkbox" checked><textarea>old</textarea><select><option selected>1</option><option>2</option></select>';
    const meta = document.createElement('meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    document.head.append(meta);
    (document.querySelector('#t') as HTMLInputElement).value = 'new';
    (document.querySelector('#c') as HTMLInputElement).checked = true;
    (document.querySelector('#d') as HTMLInputElement).checked = false;
    (document.querySelector('textarea') as HTMLTextAreaElement).value = 'typed';
    (document.querySelector('select') as HTMLSelectElement).selectedIndex = 1;
    const before = document.documentElement.outerHTML;

    const html = staticHtml(document);
    expect(document.documentElement.outerHTML).toBe(before);
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).not.toMatch(/<script|onclick|Content-Security-Policy/i);
    const copy = new DOMParser().parseFromString(html, 'text/html');
    expect(copy.querySelector('#t')?.getAttribute('value')).toBe('new');
    expect(copy.querySelector('#c')?.hasAttribute('checked')).toBe(true);
    expect(copy.querySelector('#d')?.hasAttribute('checked')).toBe(false);
    expect(copy.querySelector('textarea')?.textContent).toBe('typed');
    expect([...copy.querySelectorAll('option')].map((o) => o.hasAttribute('selected'))).toEqual([
      false,
      true,
    ]);
    meta.remove();
  });
});

it('staticHtml has no other way to run code or to leave the page', () => {
  document.body.innerHTML =
    '<a id="a" href=" java\nscript:x()">A</a><a id="b" href="#b">B</a><form action="JavaScript:x()"></form><iframe srcdoc="x"></iframe><object></object><embed><template><script>x()</script></template><noscript>no</noscript><meta http-equiv="Refresh" content="0;url=https://x.test"><p>text</p>';
  const copy = new DOMParser().parseFromString(staticHtml(document), 'text/html');
  expect(
    copy.querySelectorAll('iframe, object, embed, template, noscript, meta[http-equiv]'),
  ).toHaveLength(0);
  expect(copy.querySelector('#a')?.hasAttribute('href')).toBe(false);
  expect(copy.querySelector('form')?.hasAttribute('action')).toBe(false);
  expect(copy.querySelector('#b')?.getAttribute('href')).toBe('#b');
  expect(copy.querySelector('p')?.textContent).toBe('text');
});

describe('runExport', () => {
  it('makes PNG files without the data: prefix', async () => {
    mocks.toCanvas.mockResolvedValue({ toDataURL: () => 'data:image/png;base64,AAAA' });
    expect(await runExport(window, 'pngFull')).toBe('AAAA');
    expect(mocks.toCanvas).toHaveBeenLastCalledWith(
      document.documentElement,
      expect.objectContaining({ dpr: 1, scale: 2, backgroundColor: '#ffffff' }),
    );
    expect(mocks.toCanvas.mock.lastCall?.[1]).not.toHaveProperty('clip');
    await runExport(window, 'pngScreen');
    expect(mocks.toCanvas.mock.lastCall?.[1]).toMatchObject({ clip: 'viewport' });
    expect(mocks.vector).not.toHaveBeenCalled();
  });

  it('keeps what a "#" link opened, and restores the page', async () => {
    document.body.innerHTML =
      '<style>.page:not(:target) { display: none } a:target-within { color: red }</style><div class="page" id="one"></div><div class="page" id="two"></div>';
    const before = document.documentElement.outerHTML;
    const real = document.querySelector.bind(document);
    const spy = vi
      .spyOn(document, 'querySelector')
      .mockImplementation((selector: string) => real(selector === ':target' ? '#two' : selector));
    const html = await runExport(window, 'figmaHtml');
    let during = '';
    mocks.snapdom.mockImplementation(() => {
      during = document.documentElement.outerHTML;
      return Promise.reject(new Error('no'));
    });
    await expect(runExport(window, 'svg')).rejects.toThrow('no');
    spy.mockRestore();
    for (const text of [html, during]) {
      expect(text).toContain('.page:not([data-aitoolbelt-target])');
      expect(text).toContain('a:target-within');
      expect(text).toMatch(/id="two" data-aitoolbelt-target/);
      expect(text).not.toMatch(/id="one" data-aitoolbelt-target/);
    }
    expect(document.documentElement.outerHTML).toBe(before);
  });

  it('refuses an empty canvas', async () => {
    mocks.toCanvas.mockResolvedValue({ toDataURL: () => 'data:,' });
    await expect(runExport(window, 'pngFull')).rejects.toThrow();
  });

  it('makes SVG with the vector plugin', async () => {
    mocks.snapdom.mockResolvedValue({ toVector: () => Promise.resolve('<svg/>') });
    expect(await runExport(window, 'svg')).toBe('<svg/>');
    expect(mocks.snapdom.mock.lastCall?.[1]).toMatchObject({ plugins: ['vector-plugin'] });
  });

  it('reads the Figma data and restores the clipboard, also after an error', async () => {
    const write = vi.fn();
    const clipboard = { write };
    class Item {
      readonly original = true;
    }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    Object.assign(window, { ClipboardItem: Item });
    const toFigma = async (): Promise<void> => {
      const item = new ClipboardItem({
        'text/html': Promise.resolve(new Blob(['<span>f</span>'], { type: 'text/html' })),
      });
      await navigator.clipboard.write([item]);
    };
    mocks.snapdom.mockResolvedValue({ toFigma });
    expect(await runExport(window, 'figmaClipboard')).toBe('<span>f</span>');
    expect(write).not.toHaveBeenCalled();
    expect(navigator.clipboard).toBe(clipboard);
    expect(window.ClipboardItem).toBe(Item);

    mocks.snapdom.mockResolvedValue({ toFigma: () => Promise.reject(new Error('no')) });
    await expect(runExport(window, 'figmaClipboard')).rejects.toThrow('no');
    expect(navigator.clipboard).toBe(clipboard);
    expect(window.ClipboardItem).toBe(Item);
  });
});
