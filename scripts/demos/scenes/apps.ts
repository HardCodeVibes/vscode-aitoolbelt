// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import { copyFixture } from '../lib/fixtures.ts';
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
        { waitFor: 'contrast' },
        { pause: 500 },
        { call: 'vscode_get_app_documentation', arguments: {} },
        { pause: 900 },
        {
          call: 'vscode_submit_app',
          arguments: {
            path: '/workspace/apps/color-contrast',
            message: 'Type two colors. The app shows the contrast and the WCAG levels.',
          },
        },
        { say: 'The app is ready for your review.' },
        { waitFor: 'approved' },
      ],
    },
  },
  async setup(workDir) {
    const folder = await writeDemoShop(workDir, ['claude']);
    await copyFixture('color-contrast', path.join(folder, 'workspace', 'apps', 'color-contrast'));
  },
  async prepare(stage) {
    await openAgent(stage, 'Claude Code');
    await stage.page.keyboard.press('Control+b');
  },

  async play(stage) {
    const { page } = stage;
    const row = (text: string) =>
      page.locator('.quick-input-list .monaco-list-row', { hasText: text }).first();
    await stage.hold(400);
    await stage.click(page.locator('.xterm-screen').first());
    await stage.type('Build a color contrast app');
    await stage.press('Enter');
    await stage.click(page.locator('.notification-toast').getByRole('button', { name: /Review/ }));
    const review = await stage.webview('text=Approve and Save...');
    await stage.hold(1100);
    await stage.click(review.locator('vscode-button', { hasText: 'Try It' }));
    await stage.hold(600);
    await stage.click(page.getByRole('button', { name: 'Run Anyway' }));
    const app = await stage.webview('text=Free delivery');
    await stage.hold(900);
    await stage.click(app.locator('input').first(), { count: 3 });
    await stage.type('#1c2433');
    await stage.hold(1300);
    await stage.click(page.locator('.tab', { hasText: 'Review' }).first());
    const again = await stage.webview('text=Approve and Save...');
    await stage.click(again.locator('vscode-button', { hasText: 'Approve and Save' }));
    await stage.click(row('Folder'));
    await stage.click(row('Local'));
    await stage.hold(1100);
    await stage.command('AI Tools: Run app');
    await stage.click(row('Color Contrast'));
    await stage.webview('text=Free delivery');
    await stage.hold(2500);
  },
};
