// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import * as path from 'node:path';

import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

const PRODUCTS = [
  { id: 'p_1042', name: 'Coffee mug', price: 12.5 },
  { id: 'p_1077', name: 'Desk lamp', price: 39 },
];
const ITEM = { name: 'Coffee mug', quantity: 2, total: 25 };

let shop: Server | undefined;

/** The shop of the demo. It has only made-up data and listens only on this machine. */
function startShop(): Promise<number> {
  const server = createServer((request, response) => {
    const isNew = request.method === 'POST';
    request.resume();
    const text = JSON.stringify(isNew ? ITEM : PRODUCTS);
    // Few headers, so the picture has room for the body.
    response.sendDate = false;
    response.removeHeader('Connection');
    response.writeHead(isNew ? 201 : 200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(text),
    });
    response.end(text);
  });
  // It must not keep the program open when the scene fails.
  server.unref();
  shop = server;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

export const scene: Scene = {
  window: { width: 960, height: 540 },
  scale: 1,
  openFolder: 'demo-shop',
  async setup(workDir) {
    const folder = path.join(workDir, 'demo-shop');
    await copyFixture('api', folder);
    const file = path.join(folder, 'shop-api.yaml');
    const settings = path.join(folder, '.vscode');
    await mkdir(settings);
    // More room for the client.
    await writeFile(path.join(settings, 'settings.json'), '{ "breadcrumbs.enabled": false }\n');
    // The scene has its own port each time.
    const port = String(await startShop());
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('127.0.0.1:8080', '127.0.0.1:' + port));
  },

  /** An older request for the history. */
  async prepare(stage) {
    const { page } = stage;
    await page.locator('.explorer-folders-view').getByText('shop-api.yaml').dblclick();
    await page.locator('.view-lines').getByText('openapi').first().waitFor();
    await page.keyboard.press('Control+b');
    const button = page.getByRole('button', { name: /Open as API client/i }).first();
    await button.click();
    const client = await stage.webview('text=Shop API');
    await client.getByRole('button', { name: 'Send', exact: true }).click();
    await client.locator('.history-row').first().waitFor();
    // The text is still open in its own tab.
    await page.locator('.tab.active .tab-actions .action-label').click();
    await page.locator('.view-lines').getByText('openapi').first().waitFor();
  },

  async play(stage) {
    const { page } = stage;
    await stage.hold(900);
    await stage.click(page.getByRole('button', { name: /Open as API client/i }).first());
    const client = await stage.webview('text=Shop API');
    await stage.hold(1000);
    await stage.click(client.locator('.endpoint-button'));
    await stage.hold(300);
    await stage.type('item');
    await stage.hold(600);
    await stage.click(client.locator('.endpoint-row', { hasText: 'Add an item to a cart' }));
    const field = (name: string) => client.locator(`[data-field="${name}"] input`);
    await field('cartId').waitFor();
    await client.locator('.endpoint-list').waitFor({ state: 'hidden' });
    await stage.hold(900);

    await stage.click(field('cartId'));
    await stage.type('c_81f2');
    await stage.click(field('token'));
    await stage.type('demo-token');
    await stage.hold(400);
    await stage.click(client.getByRole('button', { name: 'Send', exact: true }));
    // The token did not go to this server before.
    const dialog = page.locator('.monaco-dialog-box');
    await dialog.waitFor();
    await stage.hold(1600);
    await stage.click(dialog.locator('.monaco-button', { hasText: /^Send$/ }));
    await client.locator('.response').getByText('201 Created').first().waitFor();
    await stage.hold(3200);

    await stage.click(client.locator('.history-row').nth(1));
    await client.locator('.response .cm-content').getByText('Desk lamp').first().waitFor();
    await stage.hold(1400);
    // More room for the body.
    await stage.click(client.locator('.response').getByRole('button', { name: 'Sent Request' }));
    await stage.hold(2600);
    shop?.close();
  },
};
