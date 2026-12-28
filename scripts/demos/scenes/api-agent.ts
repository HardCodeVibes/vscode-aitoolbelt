// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import * as path from 'node:path';

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

const PRODUCTS = [
  { id: 'p_1077', name: 'Desk lamp', price: 39 },
  { id: 'p_1042', name: 'Coffee mug', price: 12.5 },
];

const OPENAPI_FILE = '/workspace/docs/shop-api.yaml';
const WORKFLOW_FILE = '/workspace/.aitools/api/shop-api.http-workflows';

const WORKFLOW = {
  id: 'fill-cart',
  title: 'Put a product into a cart',
  // The setup adds the host: the shop has another port each time.
  hosts: [] as string[],
  steps: [
    { id: 'cart', type: 'request', title: 'Create a cart', request: 'POST /carts' },
    { id: 'products', type: 'request', title: 'List the products', request: 'GET /products' },
    {
      id: 'pick',
      type: 'script',
      title: 'Pick the cheapest one',
      language: 'typescript',
      script: [
        'export async function execute(ctx: StepContext) {',
        '  const list = ctx.steps.products.body;',
        '  list.sort((a, b) => a.price - b.price);',
        "  ctx.debug('picked', list[0].name);",
        '  return { productId: list[0].id };',
        '}',
      ],
    },
    {
      id: 'add',
      type: 'request',
      title: 'Add it to the cart',
      request: [
        'POST /carts/${steps.cart.body.id}/items',
        'Content-Type: application/json',
        '',
        '{ "productId": "${steps.pick.productId}", "quantity": 2 }',
      ],
      expectStatus: [201],
    },
  ],
};

let shop: Server | undefined;

/** The shop of the demo. It has only made-up data and listens only on this machine. */
function startShop(): Promise<number> {
  const server = createServer((request, response) => {
    request.resume();
    const isList = request.method === 'GET';
    const item = { id: 1, name: 'Coffee mug', quantity: 2, total: 25 };
    const data = isList ? PRODUCTS : request.url?.endsWith('/items') ? item : { id: 'c_7' };
    response.writeHead(isList ? 200 : 201, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(data));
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
  docker: {
    container: 'running',
    image: true,
    agents: ['claude'],
    dialogs: {
      claude: [
        { waitFor: 'cart' },
        { pause: 300 },
        {
          call: 'vscode_get_api_endpoints',
          arguments: { path: OPENAPI_FILE, endpoints: ['POST /carts/{cartId}/items'] },
        },
        { call: 'vscode_get_workflows', arguments: {} },
        { call: 'vscode_get_workflow_documentation', arguments: {} },
        {
          call: 'vscode_submit_workflow',
          arguments: {
            path: WORKFLOW_FILE,
            workflow: WORKFLOW,
            openapi: OPENAPI_FILE,
            message: 'Creates a cart and puts the cheapest product into it.',
          },
        },
        { say: 'I suggested a workflow. Please review it.' },
        { waitFor: 'saved it' },
        {
          call: 'vscode_run_workflow',
          arguments: {
            path: WORKFLOW_FILE,
            id: WORKFLOW.id,
            reason: 'I want to check the cart. The run creates one cart in the local shop.',
          },
        },
        { say: 'I asked for one run.' },
        { waitFor: 'Run finished: passed' },
        { call: 'vscode_get_workflow_run', arguments: { requestId: '$id', step: 'add' } },
        { say: 'The cart works: 2 coffee mugs, 25 in total.' },
      ],
    },
  },
  async setup(workDir) {
    const folder = await writeDemoShop(workDir, ['claude']);
    const docs = path.join(folder, 'workspace', 'docs');
    await copyFixture('api', docs);
    const settings = path.join(folder, '.vscode');
    await mkdir(settings, { recursive: true });
    // More room for the pages.
    await writeFile(
      path.join(settings, 'settings.json'),
      '{ "breadcrumbs.enabled": false, "workbench.activityBar.location": "hidden" }\n',
    );
    const host = `127.0.0.1:${String(await startShop())}`;
    WORKFLOW.hosts.push(`http://${host}`);
    const file = path.join(docs, 'shop-api.yaml');
    const text = await readFile(file, 'utf8');
    // The shop of the demo needs no login.
    const withoutLogin = text.replace('security:\n  - bearerAuth: []\n', '');
    await writeFile(file, withoutLogin.replace('127.0.0.1:8080', host));
  },
  async prepare(stage) {
    await openAgent(stage, 'Claude Code');
    await stage.page.keyboard.press('Control+b');
  },

  async play(stage) {
    const { page } = stage;
    const terminal = page.locator('.xterm-rows').first();
    await stage.hold(400);
    await stage.click(page.locator('.xterm-screen').first());
    await stage.type('Test the cart of the shop');
    await stage.press('Enter');

    await stage.click(page.locator('.notification-toast').getByRole('button', { name: /Review/ }));
    const review = await stage.webview('text=Approve and Save');
    // Away from the button, so the page is easy to read.
    await stage.moveTo(620, 440);
    await stage.hold(1900);
    await stage.click(review.getByRole('button', { name: /Pick the cheapest one/ }));
    await stage.hold(1500);
    await stage.click(review.locator('vscode-button', { hasText: 'Approve and Save' }));
    await terminal.getByText('I asked for one run.').waitFor();
    await stage.hold(600);

    // The command finds a request also when its message is gone.
    await stage.command('Show workflows');
    await stage.click(
      page.locator('.quick-input-list .monaco-list-row', { hasText: WORKFLOW.id }).first(),
    );
    const request = await stage.webview('text=Run Once');
    // The messages go away by themselves. They are in front of the buttons.
    await stage.cut(() => page.locator('.notification-toast').first().waitFor({ state: 'hidden' }));
    await stage.hold(1800);
    await stage.click(request.locator('vscode-button', { hasText: 'Run Once' }));
    // The result brings the terminal to the front.
    await terminal.getByText('in total.').waitFor();
    await stage.hold(1400);
    await stage.click(page.locator('.tab', { hasText: 'Run' }).first());
    const result = await stage.webview('text=The run passed.');
    await result.getByText('Open Workflow').waitFor();
    await stage.hold(2300);
    shop?.close();
  },
};
