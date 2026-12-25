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
        { waitFor: 'Open README.md' },
        { pause: 700 },
        { call: 'vscode_open_file', arguments: { path: '/workspace/README.md' } },
        { say: 'I opened README.md in VS Code, as a preview.' },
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
    await stage.hold(3500);
  },
};
