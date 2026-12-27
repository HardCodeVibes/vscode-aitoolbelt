// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import type { Scene } from '../lib/stage.ts';

const SQL = `SELECT id, customer, total
FROM orders
WHERE status = 'open'
ORDER BY created_at;
`;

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
        { waitFor: 'Open README.md' },
        { pause: 700 },
        { call: 'vscode_open_file', arguments: { path: '/workspace/README.md' } },
        { say: 'I opened README.md in VS Code, as a preview.' },
        { waitFor: 'SQL for all open orders' },
        { pause: 700 },
        { call: 'vscode_get_supported_languages', arguments: {} },
        { call: 'vscode_open_editor', arguments: { language: 'sql', content: SQL } },
        { call: 'vscode_submit_to_clipboard', arguments: { data: SQL } },
        { say: 'The SQL is in a new editor. Click Copy to get it.' },
      ],
    },
  },
  setup: async (workDir) => {
    await writeDemoShop(workDir, ['claude']);
  },
  prepare: (stage) => openAgent(stage, 'Claude Code'),

  async play(stage) {
    const { page } = stage;
    await stage.hold(700);
    await stage.click(page.locator('.xterm-screen').first());
    await stage.type('Open README.md in VS Code');
    await stage.hold(400);
    await stage.press('Enter');
    await stage.webview('text=A small web shop');
    await page.locator('.xterm-rows', { hasText: 'as a preview' }).first().waitFor();
    await stage.hold(2000);
    await stage.click(page.locator('.xterm-screen').first());
    await stage.type('Give me the SQL for all open orders');
    await stage.hold(400);
    await stage.press('Enter');
    const popup = page.locator('.notification-toast', { hasText: 'copy text to your clipboard' });
    await popup.waitFor();
    await page.locator('.xterm-rows', { hasText: 'Click Copy' }).first().waitFor();
    await stage.hold(2200);
    await stage.click(popup.getByRole('button', { name: 'Copy', exact: true }));
    await page.locator('.statusbar-item', { hasText: 'Text copied.' }).waitFor();
    await stage.hold(2500);
  },
};
