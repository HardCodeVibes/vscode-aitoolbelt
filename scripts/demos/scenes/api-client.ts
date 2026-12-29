// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import * as path from 'node:path';
import { buffer } from 'node:stream/consumers';

import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

const PRODUCTS = [
  { id: 'p_1042', name: 'Coffee mug', price: 12.5 },
  { id: 'p_1077', name: 'Desk lamp', price: 39 },
];
const PHOTO = 'coffee-mug.png';
const ITEM = { name: 'Coffee mug', quantity: 2, total: 25 };

let shop: Server | undefined;

/** The name and the size of the photo that the shop got. Node.js reads the form. */
async function readPhoto(type: string, body: Buffer): Promise<string> {
  const form = await new Response(new Uint8Array(body), {
    headers: { 'Content-Type': type },
  }).formData();
  const photo = form.get('photo');
  if (!(photo instanceof File)) {
    throw new Error('The form has no photo.');
  }
  // One line: there is not much room below the note about files.
  return `Got ${photo.name}, ${photo.size} bytes`;
}

async function answerTo(request: IncomingMessage): Promise<object | string> {
  const body = await buffer(request);
  if (request.method !== 'POST') {
    return PRODUCTS;
  }
  return request.url?.endsWith('/photos') === true
    ? readPhoto(request.headers['content-type'] ?? '', body)
    : ITEM;
}

/** The shop of the demo. It has only made-up data and listens only on this machine. */
function startShop(): Promise<number> {
  const server = createServer((request, response) => {
    const send = (status: number, content: object | string): void => {
      const isText = typeof content === 'string';
      const text = isText ? content : JSON.stringify(content);
      // Few headers, so the picture has room for the body.
      response.sendDate = false;
      response.removeHeader('Connection');
      response.writeHead(status, {
        'Content-Type': isText ? 'text/plain' : 'application/json',
        'Content-Length': Buffer.byteLength(text),
      });
      response.end(text);
    };
    answerTo(request).then(
      (content) => {
        send(request.method === 'POST' ? 201 : 200, content);
      },
      (error: unknown) => {
        send(400, { error: String(error) });
      },
    );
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
    await copyFixture('photos', folder);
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
    await stage.hold(700);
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
    await stage.hold(1400);
    await stage.click(dialog.locator('.monaco-button', { hasText: /^Send$/ }));
    await client.locator('.response').getByText('201 Created').first().waitFor();
    await stage.hold(1600);

    // A form with a file.
    await stage.click(client.locator('.endpoint-button'));
    await stage.hold(300);
    await stage.type('photo');
    await stage.hold(500);
    await stage.click(client.locator('.endpoint-row', { hasText: 'Upload a photo of a product' }));
    const photo = client.locator('[data-field="photo"]');
    await photo.waitFor();
    await client.locator('.endpoint-list').waitFor({ state: 'hidden' });
    await stage.hold(1400);
    await stage.click(photo.getByText('Choose...'));
    const file = page.locator('.quick-input-list .monaco-list-row', { hasText: PHOTO }).first();
    await file.waitFor();
    await stage.hold(600);
    await stage.click(file);
    await photo.getByText('KB').waitFor();
    await stage.hold(800);
    await stage.click(client.getByRole('button', { name: 'Send', exact: true }));
    await client
      .locator('.response .cm-content')
      .getByText('Got ' + PHOTO)
      .first()
      .waitFor();
    await stage.hold(2600);
    shop?.close();
  },
};
