// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

/**
 * Not in the work folder: it is behind a link, and agents do not get files behind links. The scene deletes
 * this folder, so no other program may use the name.
 */
const PLANS = path.join(tmpdir(), 'aitoolbelt-demo-shop-plans');
const BOARD = 'web-shop.ai-board';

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
        { waitFor: 'gift cards' },
        { pause: 300 },
        { call: 'vscode_list_boards', arguments: {} },
        {
          call: 'vscode_update_board',
          arguments: {
            path: '$tab',
            operations: [
              {
                op: 'add',
                type: 'story',
                title: 'Pay with a gift card',
                parent: 1,
                priority: 'high',
                storyPoints: 3,
              },
            ],
          },
        },
        { say: 'I added the story to the board in your open tab.' },
      ],
    },
  },
  async setup(workDir) {
    await writeDemoShop(workDir, ['claude']);
    await rm(PLANS, { recursive: true, force: true });
    await copyFixture('boards', PLANS);
    // The name of the user on the cards.
    await writeFile(path.join(workDir, 'home', '.gitconfig'), '[user]\n\tname = Sam\n');
  },
  async prepare(stage) {
    await openAgent(stage, 'Claude Code');
    await stage.page.keyboard.press('Control+b');
  },

  async play(stage) {
    const { page } = stage;
    const terminal = page.locator('.xterm-rows').first();
    const boardTab = page.locator('.tab', { hasText: BOARD }).first();
    await stage.hold(500);
    await stage.command('File: Open File');
    await page.locator('.quick-input-title', { hasText: 'Open File' }).waitFor();
    await stage.hold(400);
    // At once, like a paste: while typing, the list would show other folders of this machine.
    await page.locator('.quick-input-widget input').first().fill(path.join(PLANS, BOARD));
    await stage.hold(1300);
    await stage.press('Enter');
    await stage.webview('text=Wrong total with vouchers');
    await stage.hold(1600);

    await stage.click(page.locator('.tab', { hasText: 'Claude' }).first());
    await stage.click(page.locator('.xterm-screen').first(), { at: { x: 330, y: 300 } });
    await stage.type('Add a story for gift cards to my board');
    await stage.press('Enter');
    await terminal.getByText('in your open tab.').waitFor();
    await stage.hold(1500);

    await stage.click(boardTab);
    const board = await stage.webview('text=Pay with a gift card');
    await board.getByText('Pay with a gift card').scrollIntoViewIfNeeded();
    await stage.hold(2200);

    await stage.click(boardTab.locator('.tab-actions .action-label').first());
    const warning = page.locator('.notification-toast', { hasText: 'Agents cannot use' });
    await warning.waitFor();
    await stage.hold(2800);
    await stage.click(warning.getByRole('button', { name: 'Open Again' }));
    await stage.webview('text=Pay with a gift card');
    await stage.hold(1800);
    await rm(PLANS, { recursive: true, force: true });
  },
};
