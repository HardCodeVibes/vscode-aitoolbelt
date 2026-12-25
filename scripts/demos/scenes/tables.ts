// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { copyFixture } from '../lib/fixtures.ts';
import type { Scene } from '../lib/stage.ts';

export const scene: Scene = {
  window: { width: 960, height: 540 },
  scale: 1,
  openFolder: 'demo-shop',
  setup: (workDir) => copyFixture('demo-shop', path.join(workDir, 'demo-shop')),

  async play(stage) {
    const { page } = stage;
    await stage.hold(500);
    await stage.click(page.locator('.explorer-folders-view').getByText('orders.csv'), { count: 2 });
    await page.locator('.view-lines').getByText('Customer').first().waitFor();
    await stage.hold(1100);
    await stage.click(page.getByRole('button', { name: /Open as table/i }).first());

    const table = await stage.webview('text=First Row Is Header');
    await stage.hold(1200);
    await stage.click(table.getByPlaceholder('Search'));
    await stage.type('grace');
    await stage.hold(1300);
    await stage.click(table.getByText('Write', { exact: true }));
    await stage.hold(500);
    await stage.click(table.getByText('open', { exact: true }).first(), { count: 2 });
    // The editor takes keys when it has the text of the cell.
    await table.locator('textarea.cell-editor:not(.idle):not([readonly])').waitFor();
    await stage.hold(400);
    await stage.type('paid');
    await stage.press('Enter');
    await stage.hold(900);
    await stage.press('Control+s');
    await stage.hold(2000);
  },
};
