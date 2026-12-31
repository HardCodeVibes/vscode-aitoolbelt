// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import * as esbuild from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { copyFontLicenses, remotePageOptions } from '../scripts/build/remotePage';
import { listen } from '../src/bridge/httpApi';
import { createHostApi } from '../src/remote/hostApi';
import { RemoteStore } from '../src/remote/store';

const ROOT = path.join(__dirname, '..');
const FONTS = ['archivo', 'geist-mono', 'inter'];

describe('packaging of the page for phones', () => {
  let folder: string;

  beforeAll(async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'remote-page-'));
    copyFontLicenses(ROOT, folder);
    await esbuild.build({ ...remotePageOptions(ROOT), outdir: folder, minify: true });
  });
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('is in the .vsix file and in the build', () => {
    expect(readFileSync(path.join(ROOT, '.vscodeignore'), 'utf8').split('\n')).toContain(
      '!dist/remote/**',
    );
    const build = readFileSync(path.join(ROOT, 'esbuild.mjs'), 'utf8');
    expect(build).toContain("outdir: 'dist/remote'");
    expect(build).toContain("copyFontLicenses('.', 'dist/remote')");
  });

  it('is flat, with the fonts and their licenses', () => {
    const entries = readdirSync(folder, { withFileTypes: true });
    expect(entries.filter((entry) => !entry.isFile())).toEqual([]);
    expect(entries.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'index.js',
        'index.css',
        'codicon.ttf',
        ...FONTS.flatMap((font) => [`${font}.woff2`, `${font}-LICENSE.txt`]),
      ]),
    );
  });

  it('has all parts, and the first load is without CodeMirror', () => {
    const read = (name: string) => readFileSync(path.join(folder, name), 'utf8');
    const scripts = readdirSync(folder).filter((name) => name.endsWith('.js'));
    const partsOf = (name: string, pattern: RegExp) =>
      [...read(name).matchAll(pattern)].map(([, part]) => part ?? '');
    for (const script of scripts) {
      for (const part of partsOf(script, /\bimport\("\.\/([^"]+)"\)/g)) {
        expect(scripts).toContain(part);
      }
    }
    const first = new Set(['index.js']);
    for (const script of first) {
      for (const part of partsOf(script, /(?:\bfrom|\bimport)\s*"\.\/([^"]+)"/g)) {
        first.add(part);
      }
    }
    expect(scripts.some((name) => read(name).includes('cm-lineNumbers'))).toBe(true);
    expect([...first].filter((name) => read(name).includes('cm-lineNumbers'))).toEqual([]);
    // The name of an option of react-markdown.
    expect(scripts.some((name) => read(name).includes('skipHtml'))).toBe(true);
    expect([...first].filter((name) => read(name).includes('skipHtml'))).toEqual([]);
    // The lines of terminals.
    expect(scripts.some((name) => read(name).includes('term-line'))).toBe(true);
    expect([...first].filter((name) => read(name).includes('term-line'))).toEqual([]);
    // Mermaid loads only when there is a diagram, so also not with the preview.
    const withPreview = new Set(scripts.filter((name) => read(name).includes('skipHtml')));
    for (const script of withPreview) {
      for (const part of partsOf(script, /(?:\bfrom|\bimport)\s*"\.\/([^"]+)"/g)) {
        withPreview.add(part);
      }
    }
    expect(scripts.some((name) => read(name).includes('data-mermaid-version'))).toBe(true);
    expect(
      [...first, ...withPreview].filter((name) => read(name).includes('data-mermaid-version')),
    ).toEqual([]);
  });

  it('works with the real server: all files that the styles name are there', async () => {
    const api = createHostApi({
      store: new RemoteStore(path.join(folder, 'store')),
      userName: 'ada',
      passwordHash: () => Promise.resolve(undefined),
      known: () => ({ computerName: 'computer' }),
      windows: () => Promise.resolve(new Map()),
      progress: () => [],
      strings: () => ({}),
      language: 'en',
      pageFolder: folder,
    });
    const server = await listen(api.handler, ['127.0.0.1']);
    try {
      const get = (target: string) => fetch(`http://127.0.0.1:${server.port}${target}`);
      const page = await (await get('/')).text();
      const names = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(([, name]) => name);
      expect(names).toEqual(['/assets/index.css', '/assets/index.js']);
      const styles = await (await get('/assets/index.css')).text();
      const urls = [...styles.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map(([, url]) => url ?? '');
      expect(urls).toHaveLength(4);
      for (const url of urls) {
        const { pathname } = new URL(url, 'http://127.0.0.1/assets/index.css');
        expect((await get(pathname)).status, url).toBe(200);
      }
      expect((await get('/assets/index.js')).status).toBe(200);
    } finally {
      api.close();
      await server.close();
    }
  });
});
