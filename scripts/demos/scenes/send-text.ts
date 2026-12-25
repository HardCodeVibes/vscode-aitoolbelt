// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { openAgentBeside, writeDemoShop } from '../lib/environment.ts';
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
        { waitFor: 'TypeError' },
        { pause: 900 },
        { say: 'The cart has a product that is not in the list. I read src/cart.ts.' },
        { pause: 600 },
        { say: 'Fixed: total() now skips unknown products. I added a test for it.' },
      ],
    },
  },
  setup: async (workDir) => {
    await writeDemoShop(workDir, ['claude']);
  },
  async prepare(stage) {
    const { page } = stage;
    await openAgentBeside(stage, 'Claude Code');
    await page.locator('.explorer-folders-view').getByText('workspace').click();
    await page.locator('.explorer-folders-view').getByText('server.log').dblclick();
    await page.locator('.view-lines').getByText('TypeError').first().waitFor();
    await page.keyboard.press('Control+b');
  },

  async play(stage) {
    const { page } = stage;
    const line = (text: string) => page.locator('.view-line', { hasText: text }).first();
    await stage.hold(900);
    await stage.click(line('TypeError'), { at: { x: 2, y: 9 } });
    for (let i = 0; i < 3; i++) {
      await stage.press('Shift+ArrowDown');
    }
    await stage.hold(500);
    await stage.click(line('at total'), { button: 'right', at: { x: 120, y: 9 } });
    await stage.hold(500);
    await stage.click(page.getByRole('menuitem', { name: 'AI Tools' }));
    await stage.hold(400);
    await stage.click(page.getByRole('menuitem', { name: 'Submit text' }));
    await page.locator('.xterm-rows', { hasText: 'I added a test' }).waitFor();
    await stage.hold(2800);
  },
};
