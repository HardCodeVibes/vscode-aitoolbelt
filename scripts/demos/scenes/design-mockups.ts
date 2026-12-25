// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

const FOLDER = '/workspace/.aitools/mockups';
const SIZE = { device: 'custom', width: 960, height: 560 };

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
        { waitFor: 'login' },
        { pause: 700 },
        { say: 'I made two designs. Please choose one.' },
        {
          call: 'vscode_show_design_mockups',
          arguments: {
            designs: [
              { path: `${FOLDER}/login-a.html`, title: 'Login A', ...SIZE },
              { path: `${FOLDER}/login-b.html`, title: 'Login B', ...SIZE },
            ],
          },
        },
        { waitFor: 'reviewed your design mockups' },
        { pause: 700 },
        { say: 'You chose Login B. I make the button larger and build the page.' },
      ],
    },
  },
  async setup(workDir) {
    const folder = await writeDemoShop(workDir, ['claude']);
    await copyFixture('mockups', path.join(folder, 'workspace', '.aitools', 'mockups'));
  },
  async prepare(stage) {
    await openAgent(stage, 'Claude Code');
    await stage.page.keyboard.press('Control+b');
  },

  async play(stage) {
    const { page } = stage;
    await stage.hold(400);
    await stage.click(page.locator('.xterm-screen').first());
    await stage.type('Show me two ideas for the login page');
    await stage.press('Enter');
    await stage.webview('.feedback');
    await stage.hold(2200);
    await stage.click(page.locator('.tab', { hasText: 'Login B' }).first());
    const design = await stage.webview('h1:text("Login B")');
    await stage.hold(1500);
    await stage.click(design.locator('vscode-checkbox'), { at: { x: 10, y: 12 } });
    await stage.hold(300);
    await stage.click(design.locator('.comment'));
    await stage.type('Make the button larger.');
    await stage.hold(600);
    await stage.click(design.locator('vscode-button', { hasText: 'Send Feedback' }));
    await page.locator('.xterm-rows', { hasText: 'build the page' }).waitFor();
    await stage.hold(3200);
  },
};
