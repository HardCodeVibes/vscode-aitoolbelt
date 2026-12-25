// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import type { Scene } from '../lib/stage.ts';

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
        { waitFor: 'checkout' },
        { pause: 500 },
        { say: 'I split the work into four tasks.' },
        {
          call: 'vscode_open_progress',
          arguments: {
            title: 'Checkout',
            tasks: [
              { id: '1', title: 'Read the code', status: 'running' },
              { id: '2', title: 'Add the address step' },
              { id: '3', title: 'Add the payment step' },
              { id: '4', title: 'Run the tests' },
            ],
          },
        },
        { pause: 2200 },
        {
          call: 'vscode_update_progress',
          arguments: {
            id: '$id',
            tasks: [
              { id: '1', status: 'done' },
              { id: '2', status: 'running' },
            ],
          },
        },
        { pause: 1500 },
        {
          call: 'vscode_update_progress',
          arguments: {
            id: '$id',
            tasks: [
              { id: '2', status: 'done' },
              { id: '3', status: 'waiting', note: 'Card only, or also PayPal?' },
            ],
          },
        },
        { say: 'Do you want card only, or also PayPal?' },
        { waitFor: 'PayPal' },
        {
          call: 'vscode_update_progress',
          arguments: { id: '$id', tasks: [{ id: '3', status: 'running', note: '' }] },
        },
        { pause: 1200 },
        {
          call: 'vscode_update_progress',
          arguments: {
            id: '$id',
            tasks: [
              { id: '3', status: 'done' },
              { id: '4', status: 'running' },
            ],
          },
        },
        { pause: 1200 },
        {
          call: 'vscode_update_progress',
          arguments: { id: '$id', tasks: [{ id: '4', status: 'done' }] },
        },
        {
          call: 'vscode_close_progress',
          arguments: {
            id: '$id',
            result: 'done',
            handover: {
              summary: 'The checkout has an address step and a payment step with card and PayPal.',
              openPoints: ['Set PAYPAL_KEY on the server.'],
              files: [
                { path: '/workspace/src/checkout.ts', change: 'changed' },
                { path: '/workspace/src/payment.ts', change: 'added' },
              ],
              checks: [{ name: 'npm test', result: 'done', note: '42 tests' }],
            },
          },
        },
        { say: 'Done. The handover is ready.' },
      ],
    },
  },
  setup: async (workDir) => {
    await writeDemoShop(workDir, ['claude']);
  },
  async prepare(stage) {
    await openAgent(stage, 'Claude Code');
    await stage.page.locator('.activitybar [aria-label*="AI ToolBelt"]').first().click();
    await stage.webview('text=No AI agent reports progress yet.');
  },

  async play(stage) {
    const { page } = stage;
    const terminal = page.locator('.xterm-screen').first();
    await stage.hold(500);
    await stage.click(terminal);
    await stage.type('Build the new checkout');
    await stage.press('Enter');
    const view = await stage.webview('text=Read the code');
    await stage.hold(500);
    await stage.click(view.getByLabel('Show Tasks'));
    await view.getByText('Card only, or also PayPal?').first().waitFor();
    await stage.hold(1600);
    await stage.click(terminal, { at: { x: 330, y: 380 } });
    await stage.type('Also PayPal');
    await stage.press('Enter');
    // The handover opens by itself.
    await stage.webview('text=Set PAYPAL_KEY');
    await stage.hold(4000);
  },
};
