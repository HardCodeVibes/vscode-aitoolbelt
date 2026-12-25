// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import type { Scene } from '../lib/stage.ts';
import { load } from '../lib/tools.ts';

const FILES = {
  'README.txt': 'Demo Shop, version 2.4.0\n',
  'config/shop.json': '{\n  "name": "Demo Shop",\n  "language": "en",\n  "theme": "light"\n}\n',
  'config/routes.json': '{\n  "home": "/",\n  "cart": "/cart"\n}\n',
  'public/index.html': '<!doctype html>\n<title>Demo Shop</title>\n',
  'public/style.css': 'body {\n  margin: 0;\n}\n',
  'server.js': "console.log('Demo Shop');\n",
};

export const scene: Scene = {
  window: { width: 960, height: 540 },
  scale: 1,
  openFolder: 'releases',
  async setup(workDir) {
    const { strToU8, zipSync } = load('fflate') as typeof import('fflate');
    const entries = Object.entries(FILES).map(([name, text]) => [name, strToU8(text)] as const);
    const folder = path.join(workDir, 'releases');
    await mkdir(folder);
    await writeFile(path.join(folder, 'demo-shop-2.4.0.zip'), zipSync(Object.fromEntries(entries)));
  },

  async play(stage) {
    const { page } = stage;
    await stage.hold(500);
    const zip = page.locator('.explorer-folders-view').getByText('demo-shop-2.4.0.zip');
    await stage.click(zip, { count: 2 });
    const archive = await stage.webview('text=README.txt');
    await stage.hold(1200);
    await stage.click(archive.getByText('Write', { exact: true }));
    await stage.hold(400);
    await stage.click(archive.locator('.rows').getByText('config'), { count: 2 });
    await stage.hold(600);
    await stage.click(archive.getByText('shop.json'), { count: 2 });
    const theme = page.locator('.view-line', { hasText: '"theme"' }).first();
    await theme.waitFor();
    await stage.hold(800);
    await stage.click(theme.getByText('"light"').last(), { count: 2 });
    await stage.type('dark');
    await stage.hold(400);
    await stage.press('Control+s');
    await stage.hold(600);
    await stage.click(page.locator('.tab', { hasText: 'demo-shop-2.4.0.zip' }).first());
    await stage.webview('text=1 unsaved change');
    await stage.hold(1500);
    await stage.press('Control+s');
    await stage.hold(2200);
  },
};
