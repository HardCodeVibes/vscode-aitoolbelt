// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** A phone on top of the recorded window. It shows a real page of a second browser, live. */

import type { Locator, Page } from 'playwright-core';

import type { Stage } from './stage.ts';

/** Size of the page in CSS pixels, like a small phone. */
const SIZE = { width: 330, height: 640 };
/** The browser draws the page in this size, so the picture is sharp. */
const SCALE = 0.78;
const SCREEN = '#demo-phone img';

/** Runs in the recorded window. */
function drawPhone({ width, height }: { width: number; height: number }): void {
  const phone = document.createElement('div');
  phone.id = 'demo-phone';
  phone.style.cssText =
    'position:fixed;right:14px;top:14px;z-index:2147483646;padding:5px;border-radius:26px;' +
    'background:#111;border:1px solid #555;box-shadow:0 10px 40px rgba(0,0,0,.65)';
  const screen = document.createElement('img');
  screen.style.cssText = `display:block;width:${width}px;height:${height}px;border-radius:20px`;
  // A click on the phone must not take the focus of the window.
  phone.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  phone.append(screen);
  document.body.append(phone);
}

export class Phone {
  readonly page: Page;
  private readonly stage: Stage;

  private constructor(stage: Stage, page: Page) {
    this.stage = stage;
    this.page = page;
  }

  static async open(stage: Stage, url: string): Promise<Phone> {
    const browser = stage.page.context().browser();
    if (!browser) {
      throw new Error('The recorded window has no browser.');
    }
    const context = await browser.newContext({
      viewport: SIZE,
      deviceScaleFactor: SCALE,
      isMobile: true,
      hasTouch: true,
      colorScheme: 'light',
      // Stands for the user who accepts the self-signed certificate.
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(url);

    await stage.page.evaluate(drawPhone, {
      width: Math.round(SIZE.width * SCALE),
      height: Math.round(SIZE.height * SCALE),
    });
    const phone = new Phone(stage, page);
    await phone.mirror();
    return phone;
  }

  private async mirror(): Promise<void> {
    const show = (data: string): Promise<void> =>
      this.stage.page.locator(SCREEN).evaluate((screen, source) => {
        (screen as HTMLImageElement).src = source;
      }, `data:image/png;base64,${data}`);
    await show((await this.page.screenshot({ scale: 'device' })).toString('base64'));

    const session = await this.page.context().newCDPSession(this.page);
    session.on('Page.screencastFrame', ({ data, sessionId }) => {
      show(data)
        .then(() => session.send('Page.screencastFrameAck', { sessionId }))
        .catch(() => {
          // The window is closed.
        });
    });
    await session.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  }

  /** The visible pointer clicks on the phone, and the page gets a real tap. */
  async tap(target: Locator): Promise<void> {
    await target.waitFor({ state: 'visible' });
    const box = await target.boundingBox();
    if (!box) {
      throw new Error('The target of the tap is not visible.');
    }
    await this.stage.click(this.stage.page.locator(SCREEN), {
      at: { x: (box.x + box.width / 2) * SCALE, y: (box.y + box.height / 2) * SCALE },
    });
    await target.tap();
  }

  async type(text: string): Promise<void> {
    await this.page.keyboard.type(text, { delay: 55 });
  }
}
