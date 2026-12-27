// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import * as path from 'node:path';

import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

const PRODUCTS = [
  { id: 'p_1077', name: 'Desk lamp', price: 39 },
  { id: 'p_1042', name: 'Coffee mug', price: 12.5 },
];

const SCRIPT = [
  'export async function execute(ctx) {',
  '  const list = ctx.steps.getProducts;',
  '  const mug = list.body.find(',
  '    (item) => item.price < 20,',
  '  );',
  '',
  '  return { productId: mug.id };',
  '}',
].join('\n');
/** Goes into the empty line of the script. */
const TYPED = "  ctx.debug('product', mug.name);";

let shop: Server | undefined;

/** The shop of the demo. It has only made-up data and listens only on this machine. */
function startShop(): Promise<number> {
  const server = createServer((request, response) => {
    request.resume();
    const text = JSON.stringify(PRODUCTS);
    // Few headers, so the picture has room for the body.
    response.sendDate = false;
    response.removeHeader('Connection');
    response.writeHead(200, {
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
    await writeFile(
      path.join(settings, 'settings.json'),
      '{ "breadcrumbs.enabled": false, "workbench.activityBar.location": "hidden" }\n',
    );
    // The scene has its own port each time.
    const port = String(await startShop());
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('127.0.0.1:8080', '127.0.0.1:' + port));
  },

  /** The client is open with the first endpoint. */
  async prepare(stage) {
    const { page } = stage;
    await page.locator('.explorer-folders-view').getByText('shop-api.yaml').dblclick();
    await page.locator('.view-lines').getByText('openapi').first().waitFor();
    await page.keyboard.press('Control+b');
    await page
      .getByRole('button', { name: /Open as API client/i })
      .first()
      .click();
    const client = await stage.webview('text=Shop API');
    await client.getByRole('button', { name: 'Add to Workflow' }).waitFor();
    // The tooltip of the button in the title goes away.
    await page.mouse.move(480, 400);
  },

  async play(stage) {
    const { page } = stage;
    const client = await stage.webview('text=Shop API');
    await stage.hold(900);
    await stage.click(client.getByRole('button', { name: 'Add to Workflow' }));
    await stage.hold(500);
    await stage.click(client.getByRole('menuitem', { name: 'New Workflow...' }));
    await client.locator('.wf-new input').waitFor();
    await stage.type('Find a gift');
    await stage.hold(300);
    await stage.click(client.locator('.wf-new').getByRole('button', { name: 'Create' }));
    await client.locator('.wf-step').first().waitFor();
    await stage.hold(1200);

    await stage.click(client.getByRole('button', { name: 'Add Step' }));
    await stage.hold(400);
    await stage.click(client.getByRole('menuitem', { name: 'TypeScript Script' }));
    const editor = client.locator('.wf-step.is-open .wf-editor .cm-content');
    await editor.getByText('execute').first().waitFor();
    await stage.hold(700);
    await stage.click(editor);
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(SCRIPT);
    await stage.hold(700);
    await stage.click(editor.locator('.cm-line').nth(SCRIPT.split('\n').indexOf('')));
    await stage.type(TYPED);
    await stage.hold(700);

    await stage.click(client.locator('.wf-head').getByRole('button', { name: 'Run', exact: true }));
    const steps = client.locator('.wf-run-steps button');
    await steps.nth(1).getByText('Passed').waitFor();
    await client.locator('.wf-debug').getByText('Coffee mug').waitFor();
    await stage.hold(2200);
    await stage.click(steps.first());
    await client.locator('.wf-result .cm-content').getByText('Desk lamp').first().waitFor();
    await stage.hold(2000);
    await stage.click(steps.nth(1));
    await client.locator('.wf-debug').getByText('Coffee mug').waitFor();
    await stage.hold(4000);
    shop?.close();
  },
};
