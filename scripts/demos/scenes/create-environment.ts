// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';

import type { Scene } from '../lib/stage.ts';

export const scene: Scene = {
  window: { width: 960, height: 540 },
  scale: 1,
  openFolder: 'projects',
  docker: { container: 'none', image: false, agents: ['claude', 'pi'], dialogs: {} },
  setup: async (workDir) => {
    await mkdir(path.join(workDir, 'projects', 'demo-shop'), { recursive: true });
  },

  async play(stage) {
    const { page } = stage;
    const row = (text: string) =>
      page.locator('.quick-input-list .monaco-list-row', { hasText: text }).first();
    await stage.hold(400);
    await stage.command('AI Tools: Create coding environment');
    await stage.click(row('demo-shop'));
    await stage.hold(500);
    await stage.click(page.locator('.quick-input-widget').getByText('Select Folder').last());
    await stage.click(row('pi.dev').locator('.monaco-custom-toggle, input').first());
    await stage.hold(900);
    const opened = page.context().waitForEvent('page');
    await stage.click(page.locator('.quick-input-widget').getByText('OK', { exact: true }));

    const next = await opened;
    await stage.cut(async () => {
      next.setDefaultTimeout(20_000);
      await next.locator('.monaco-workbench.vs-dark').waitFor();
      await next.locator('.xterm-rows', { hasText: 'Building' }).waitFor();
      await stage.switchTo(next);
      await stage.hold(200);
    });
    const button = (name: string) => next.getByRole('button', { name, exact: true });
    await next.getByText('The coding environment is built.').waitFor();
    await stage.hold(900);
    await stage.click(button('Yes'));
    await next.getByText('The coding environment is running.').waitFor();
    await stage.hold(700);
    await stage.click(button('Yes'));
    await button('Set Up').waitFor();
    await stage.hold(1200);
    await stage.click(button('Set Up'));
    await stage.click(
      next.locator('.quick-input-list .monaco-list-row', { hasText: 'Claude Code' }).first(),
    );
    await next.locator('.xterm-rows', { hasText: 'Claude Code' }).first().waitFor();
    await stage.hold(2800);
  },
};
