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
        { waitFor: 'cart.ts' },
        { pause: 900 },
        {
          say: 'Review of src/cart.ts:\n1. findProduct() can return undefined.\n2. The quantity can be negative.\n3. There is no test for an empty cart.',
        },
      ],
    },
  },
  async setup(workDir) {
    const folder = await writeDemoShop(workDir, ['claude']);
    await copyFixture('review.ai-prompt', path.join(folder, 'review.ai-prompt'));
  },
  prepare: (stage) => openAgent(stage, 'Claude Code'),

  async play(stage) {
    const { page } = stage;
    await stage.hold(600);
    await stage.click(page.locator('.explorer-folders-view').getByText('review.ai-prompt'), {
      count: 2,
    });
    await page.locator('.view-lines').getByText('Focus').first().waitFor();
    await stage.hold(1500);
    await stage.click(page.getByRole('button', { name: /Open prompt form/i }).first());

    const form = await stage.webview('text=Fields');
    await stage.hold(700);
    await stage.click(form.locator('vscode-textfield[aria-label="Focus"]'));
    await stage.type('Error handling');
    await stage.hold(300);
    await stage.click(form.locator('vscode-textarea[aria-label="Notes"]'));
    await stage.type('Customers saw an error in the checkout.');
    await stage.hold(1300);
    await stage.click(form.locator('vscode-button', { hasText: 'Submit' }));
    await page.locator('.xterm-rows', { hasText: 'empty cart' }).waitFor();
    await stage.hold(2800);
  },
};
