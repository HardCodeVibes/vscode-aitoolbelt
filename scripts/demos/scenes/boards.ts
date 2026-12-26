// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

const BOARD = '/workspace/.aitools/boards/web-shop.ai-board';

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
        { waitFor: 'guest' },
        { pause: 300 },
        { say: 'I add two cards to the board and update the address step.' },
        // Time for the user to switch to the board.
        { pause: 2600 },
        {
          call: 'vscode_update_board',
          arguments: {
            path: BOARD,
            operations: [
              {
                op: 'add',
                type: 'story',
                title: 'Guest email step',
                parent: 1,
                storyPoints: 3,
                description:
                  'A guest enters only an email address.\n\n- No password\n- Send the order mail to it',
                checklist: [{ text: 'Email field' }, { text: 'Check the address' }],
              },
              { op: 'add', type: 'task', title: 'Guest order tests', parent: 1 },
            ],
          },
        },
        { pause: 1600 },
        {
          call: 'vscode_update_board',
          arguments: {
            path: BOARD,
            operations: [
              // The revision of card #5 in fixtures/boards.
              { op: 'move', id: 5, rev: 'e41c1b', status: 'in-review' },
              { op: 'comment', id: 5, text: 'Ready for your review.' },
            ],
          },
        },
        { say: 'Done. The address step is ready for review.' },
      ],
    },
  },
  async setup(workDir) {
    const folder = await writeDemoShop(workDir, ['claude']);
    await copyFixture('boards', path.join(folder, 'workspace', '.aitools', 'boards'));
    // The name of the user on the cards.
    await writeFile(path.join(workDir, 'home', '.gitconfig'), '[user]\n\tname = Sam\n');
  },
  async prepare(stage) {
    await openAgent(stage, 'Claude Code');
    await stage.page.keyboard.press('Control+b');
    await stage.command('AI Tools: Open board');
    await stage.page.locator('.quick-input-list .monaco-list-row', { hasText: 'Web shop' }).click();
    await stage.webview('text=Wrong total with vouchers');
  },

  async play(stage) {
    const { page } = stage;
    const terminalTab = page.locator('.tab', { hasText: 'Claude' }).first();
    const boardTab = page.locator('.tab', { hasText: 'web-shop.ai-board' }).first();
    const board = await stage.webview('text=Wrong total with vouchers');
    await stage.hold(1200);
    await stage.drag(
      board.locator('[data-drag-card="4"]'),
      board.locator('[data-cell="1/in-progress"]'),
    );
    await board.locator('[data-cell="1/in-progress"] [data-drag-card="4"]').waitFor();
    await stage.hold(900);
    await stage.click(terminalTab);
    await stage.click(page.locator('.xterm-screen').first(), { at: { x: 330, y: 300 } });
    await stage.type('Add cards for guest checkout');
    await stage.press('Enter');
    await stage.hold(1100);
    await stage.click(boardTab);
    // Again: the WebView of a hidden tab is new.
    const live = await stage.webview('text=Guest email step');
    await live.locator('[data-cell="1/in-review"] [data-drag-card="5"]').waitFor();
    await stage.hold(1800);
    await stage.click(live.locator('[data-drag-card="13"] .card-title'));
    await live.getByText('A guest enters only an email address.').waitFor();
    await stage.hold(3200);
    await stage.press('Escape');
    await stage.hold(1500);
  },
};
