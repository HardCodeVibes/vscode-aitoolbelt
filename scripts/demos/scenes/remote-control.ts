// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdir, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import * as path from 'node:path';

import { openAgent, writeDemoShop } from '../lib/environment.ts';
import { copyFixture } from '../lib/fixtures.ts';
import { Phone } from '../lib/phone.ts';
import type { Scene, Stage } from '../lib/stage.ts';
import { isInContainer } from '../lib/tools.ts';

/** Only for this recording. The server ends with it, so the QR code in the GIF is of no use. */
const PASSWORD = 'mugs4you!';

const CHECKOUT = `# Checkout

The order goes to the **bank** first, then to the warehouse.

\`\`\`mermaid
flowchart TD
  A[Cart] --> B[Payment]
  B --> C[Invoice]
  B --> D[Warehouse]
\`\`\`

## Steps

- [x] Address
- [ ] Payment
- [ ] Invoice

| Service | State |
| ------- | ----- |
| Orders  | ready |
| Bank    | test  |
`;

async function openFile(stage: Stage, name: string): Promise<void> {
  await stage.press('Control+p');
  await stage.page.locator('.quick-input-widget input').first().fill(name);
  await stage.page.locator('.quick-input-list .monaco-list-row', { hasText: name }).first().click();
  await stage.page.locator('.tab', { hasText: name }).first().waitFor();
}

/** A second window of VS Code, with another folder. */
async function openBlog(stage: Stage): Promise<void> {
  const address = new URL(stage.page.url());
  address.searchParams.set('folder', path.join(stage.workDir, 'blog'));
  const page = await stage.page.context().newPage();
  await page.goto(address.href);
  await page.locator('.explorer-folders-view', { hasText: 'posts' }).waitFor();
  await page.keyboard.press('Control+p');
  await page.locator('.quick-input-widget input').first().fill('spring-sale');
  await page.locator('.quick-input-list .monaco-list-row', { hasText: 'spring-sale' }).click();
  await page.locator('.tab', { hasText: 'spring-sale' }).waitFor();
  await stage.page.bringToFront();
}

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
        { waitFor: 'checkout' },
        { pause: 300 },
        { say: 'I split the work into three tasks.' },
        {
          call: 'vscode_open_progress',
          arguments: {
            title: 'Checkout',
            tasks: [
              { id: '1', title: 'Read the code', status: 'running' },
              { id: '2', title: 'Add the payment step' },
              { id: '3', title: 'Run the tests' },
            ],
          },
        },
        {
          call: 'vscode_update_progress',
          arguments: {
            id: '$id',
            tasks: [
              { id: '1', status: 'done' },
              { id: '2', status: 'running' },
            ],
          },
        },
        {
          call: 'vscode_update_progress',
          arguments: {
            id: '$id',
            tasks: [{ id: '2', status: 'waiting', note: 'Card only, or also PayPal?' }],
          },
        },
        { say: 'Do you want card only, or also PayPal?' },
        // The answer comes from the phone.
        { waitFor: 'PayPal' },
        { pause: 300 },
        { say: 'OK, I add card and PayPal.' },
        {
          call: 'vscode_update_progress',
          arguments: { id: '$id', tasks: [{ id: '2', status: 'running' }] },
        },
      ],
    },
  },
  async setup(workDir) {
    if (!isInContainer()) {
      throw new Error(
        'The GIF shows the user name and the network address of this computer. Record it in a container.',
      );
    }
    const shop = await writeDemoShop(workDir, ['claude']);
    const docs = path.join(shop, 'workspace', 'docs');
    await mkdir(docs);
    await writeFile(path.join(docs, 'checkout.md'), CHECKOUT);
    await copyFixture('blog', path.join(workDir, 'blog'));
  },
  async prepare(stage) {
    await openBlog(stage);
    await openFile(stage, 'checkout.md');
    await openAgent(stage, 'Claude Code');
    await stage.page.keyboard.press('Control+b');
    await stage.type('Build the new checkout');
    await stage.press('Enter');
    await stage.page.locator('.xterm-rows', { hasText: 'or also PayPal?' }).first().waitFor();
  },

  async play(stage) {
    const { page } = stage;
    const input = page.locator('.quick-input-widget input').first();
    await stage.command('AI Tools: Open remote control');
    const off = await stage.cut(() => stage.webview('text=Start Server'));
    await stage.hold(200);
    await stage.click(off.getByText('Start Server', { exact: true }));
    const network = page.locator('.quick-input-list .monaco-list-row', {
      hasText: 'Local Network',
    });
    await network.waitFor();
    await stage.hold(400);
    await stage.click(network);
    await page.locator('.quick-input-title', { hasText: 'Password for' }).waitFor();
    await stage.hold(200);
    await stage.type(PASSWORD);
    await stage.press('Enter');
    const view = await stage.cut(async () => {
      await page.locator('.quick-input-title', { hasText: 'Repeat the Password' }).waitFor();
      await input.fill(PASSWORD);
      await stage.press('Enter');
      const on = await stage.webview('.qr svg');
      await stage.hold(700);
      // The window is small: the whole code must be visible.
      await page.mouse.wheel(0, 130);
      await stage.hold(300);
      return on;
    });
    await stage.hold(1000);

    // Off at first: the user must allow that devices type into terminals.
    const allow = view.getByText('Allow Input', { exact: true });
    await stage.cut(async () => {
      await allow.scrollIntoViewIfNeeded();
      await stage.hold(500);
    });
    await stage.click(allow);
    const dialog = page.locator('.monaco-dialog-box');
    await dialog.waitFor();
    await stage.hold(800);
    await stage.click(dialog.getByRole('button', { name: 'Allow Input' }));
    await view.getByText('Turn Off', { exact: true }).waitFor();
    await stage.hold(300);

    const phone = await stage.cut(async () => {
      const address = await view.locator('.address').innerText();
      await page.locator('.tab', { hasText: 'Claude' }).first().click();
      const opened = await Phone.open(stage, address);
      await opened.page.getByLabel('User Name').fill(userInfo().username);
      await opened.page.getByLabel('Password').fill(PASSWORD);
      return opened;
    });
    await stage.hold(400);
    await phone.tap(phone.page.getByRole('button', { name: 'Sign In' }));
    const file = phone.page.locator('.row-main', { hasText: 'checkout.md' });
    await file.waitFor();
    await stage.hold(500);
    await phone.tap(file);
    const preview = phone.page.getByRole('button', { name: 'Show Preview' });
    await stage.cut(async () => {
      await preview.tap();
      await phone.page.getByRole('img', { name: 'Diagram' }).waitFor();
      await stage.hold(300);
    });
    await stage.hold(1300);
    await phone.tap(phone.page.getByRole('button', { name: 'Back' }));

    const area = (name: string) => phone.page.locator('.nav button', { hasText: name });
    await phone.tap(area('Agents'));
    await phone.page.getByText('Card only, or also PayPal?').first().waitFor();
    await stage.hold(1000);
    await phone.tap(area('Terminals'));
    await phone.tap(phone.page.locator('.row-main', { hasText: 'Claude Code' }));
    const output = phone.page.locator('.reader');
    await output.getByText('Do you want card only').waitFor();
    await stage.hold(600);
    await phone.tap(phone.page.getByRole('textbox'));
    await phone.type('Also PayPal, please');
    await phone.tap(phone.page.getByRole('button', { name: 'Send', exact: true }));
    // The same terminal in VS Code and on the phone.
    await output.getByText('OK, I add card and PayPal.').waitFor();
    await stage.hold(2400);
  },
};
