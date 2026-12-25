// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { chmod, mkdir, utimes, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import { writeDemoShop } from '../lib/environment.ts';
import type { Scene } from '../lib/stage.ts';

const HOUR = 60 * 60 * 1000;

interface Sample {
  agent: 'claude' | 'opencode' | 'pi';
  title: string;
  hoursAgo: number;
}

const SAMPLES: Sample[] = [
  { agent: 'claude', title: 'Add the address step to the checkout', hoursAgo: 0.4 },
  { agent: 'opencode', title: 'Dark mode for the product list', hoursAgo: 3 },
  { agent: 'pi', title: 'Write tests for the cart', hoursAgo: 8 },
  { agent: 'claude', title: 'Fix the checkout error for old products', hoursAgo: 27 },
  { agent: 'opencode', title: 'Make the search faster', hoursAgo: 52 },
  { agent: 'claude', title: 'Send an email after each order', hoursAgo: 100 },
];

/** Writes the sessions in the formats of the real agents. The real collector reads them. */
async function writeSessions(home: string): Promise<void> {
  const list: unknown[] = [];
  for (const [i, { agent, title, hoursAgo }] of SAMPLES.entries()) {
    const time = new Date(Date.now() - hoursAgo * HOUR);
    const id = `5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c3${i}`;
    if (agent === 'opencode') {
      const ms = time.getTime();
      list.push({
        id: `ses_${i}`,
        title,
        directory: '/workspace',
        time: { created: ms, updated: ms },
      });
      continue;
    }
    const [folder, lines] =
      agent === 'claude'
        ? [
            '.claude/projects/-workspace',
            [
              { type: 'user', cwd: '/workspace', timestamp: time, message: { content: title } },
              { type: 'ai-title', aiTitle: title },
            ],
          ]
        : [
            '.pi/agent/sessions/--workspace--',
            [
              { type: 'session', id, timestamp: time, cwd: '/workspace' },
              { type: 'session_info', name: title },
              { type: 'message', message: { role: 'user', content: title } },
            ],
          ];
    const file = path.join(home, folder, `${id}.jsonl`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    await utimes(file, time, time);
  }
  const opencode = path.join(home, '.opencode', 'bin', 'opencode');
  await mkdir(path.dirname(opencode), { recursive: true });
  await writeFile(opencode, `#!/bin/sh\ncat <<'END'\n${JSON.stringify(list)}\nEND\n`);
  await chmod(opencode, 0o755);
}

export const scene: Scene = {
  window: { width: 960, height: 540 },
  scale: 1,
  openFolder: 'demo-shop',
  docker: {
    container: 'running',
    image: true,
    agents: ['claude', 'opencode', 'pi'],
    dialogs: {
      claude: [{ say: 'Fixed: the cart skips products that are not in the shop any more.' }],
    },
  },
  async setup(workDir) {
    await writeDemoShop(workDir, ['claude', 'opencode', 'pi']);
    await writeSessions(path.join(workDir, 'container-home'));
  },

  async play(stage) {
    const { page } = stage;
    await stage.hold(400);
    await stage.command('AI Tools: Open coding sessions');
    const list = await stage.webview('text=Write tests for the cart');
    await stage.hold(1600);
    await stage.click(list.locator('.search'));
    await stage.type('checkout');
    await stage.hold(1100);
    const session = list
      .locator('.session-list > *', { hasText: 'Fix the checkout error' })
      .first();
    await stage.click(session.locator('.favorite-button'));
    await stage.hold(900);
    await stage.click(session.locator('.resume-button'));
    await page.locator('.xterm-rows', { hasText: 'Fixed' }).waitFor();
    await stage.hold(2800);
  },
};
