// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** What a scene uses to show something: a visible pointer, typing, waiting and cuts. */

import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import type { CDPSession, FrameLocator, Locator, Page } from 'playwright-core';

import type { FakeDocker } from '../fake/docker.ts';
import type { Cut, RecordedFrame, Scale } from './encode.ts';

export interface Scene {
  /** Size of the window in pixels. The GIF has this size times `scale`. */
  window: { width: number; height: number };
  scale: Scale;
  /** Folder that the window opens, relative to the work folder. */
  openFolder: string;
  /** Scenes with an agent: state of the fake docker and the dialogs. */
  docker?: FakeDocker;
  /** Prepares the sample files. */
  setup(workDir: string): Promise<void>;
  /** Not in the GIF: opens files and closes what is in the way. */
  prepare?(stage: Stage): Promise<void>;
  play(stage: Stage): Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Draws the pointer. It runs in the page, on top of everything, also of WebViews. */
function drawPointer(): void {
  if (document.getElementById('demo-pointer')) {
    return;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.id = 'demo-pointer';
  svg.setAttribute('width', '40');
  svg.setAttribute('height', '40');
  svg.setAttribute('viewBox', '-20 -20 40 40');
  svg.style.cssText =
    'position:fixed;left:-20px;top:-20px;z-index:2147483647;pointer-events:none;overflow:visible';
  const ring = document.createElementNS(ns, 'circle');
  ring.setAttribute('r', '13');
  ring.setAttribute('fill', '#ffffff');
  ring.setAttribute('opacity', '0');
  const arrow = document.createElementNS(ns, 'path');
  arrow.setAttribute('d', 'M0 0 L0 16.5 L4 12.8 L6.6 18.8 L9.2 17.7 L6.6 11.8 L12 11.8 Z');
  arrow.setAttribute('fill', '#000000');
  arrow.setAttribute('stroke', '#ffffff');
  arrow.setAttribute('stroke-width', '1.2');
  svg.append(ring, arrow);
  document.body.append(svg);
}

export class Stage {
  page: Page;
  readonly workDir: string;
  private readonly folder: string;
  /** Set at the first start: the preparation is not in the GIF. */
  private started = 0;
  private readonly frames: RecordedFrame[] = [];
  private readonly cuts: Cut[] = [];
  private readonly writes: Promise<void>[] = [];
  private session: CDPSession | undefined;
  private position = { x: 0, y: 0 };
  private ended = 0;

  constructor(page: Page, workDir: string, folder: string) {
    this.page = page;
    this.workDir = workDir;
    this.folder = folder;
  }

  private now(): number {
    return Date.now() - this.started;
  }

  /** Records every change of the page as a PNG file. */
  async start(): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    const size = this.page.viewportSize() ?? { width: 0, height: 0 };
    if (this.position.x === 0) {
      this.position = { x: Math.round(size.width * 0.6), y: Math.round(size.height * 0.6) };
    }
    await this.showPointer();
    // No tooltip of the place where the real mouse was before.
    await this.page.mouse.move(this.position.x, this.position.y);
    this.started ||= Date.now();
    const session = await this.page.context().newCDPSession(this.page);
    this.session = session;
    session.on('Page.screencastFrame', (event) => {
      const file = path.join(this.folder, `${String(this.frames.length).padStart(5, '0')}.png`);
      this.frames.push({ file, at: this.now() });
      this.writes.push(writeFile(file, Buffer.from(event.data, 'base64')));
      void session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {
        // The window is closed.
      });
    });
    await session.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  }

  private async pause(): Promise<void> {
    await this.session?.send('Page.stopScreencast').catch(() => undefined);
    this.session = undefined;
  }

  async stop(): Promise<{ frames: RecordedFrame[]; cuts: Cut[]; end: number }> {
    this.ended ||= this.now();
    await this.pause();
    await Promise.all(this.writes);
    return { frames: this.frames, cuts: this.cuts, end: this.ended };
  }

  /** Goes on in another window. */
  async switchTo(page: Page): Promise<void> {
    await this.pause();
    this.page = page;
    await page.bringToFront();
    await this.start();
  }

  private async showPointer(): Promise<void> {
    await this.page.evaluate(drawPointer);
    await this.page.evaluate(({ x, y }) => {
      const pointer = document.getElementById('demo-pointer');
      if (pointer) {
        // A finished move still holds its last place.
        pointer.getAnimations().forEach((animation) => {
          animation.cancel();
        });
        pointer.style.transform = `translate(${x}px, ${y}px)`;
      }
    }, this.position);
  }

  /** Moves the pointer like a hand: fast in the middle, slow at the end. */
  async moveTo(x: number, y: number): Promise<void> {
    const from = this.position;
    const ms = Math.min(900, 250 + Math.hypot(x - from.x, y - from.y) * 0.9);
    this.position = { x, y };
    await this.page.evaluate(
      async ([a, b, c, d, time]) => {
        await document
          .getElementById('demo-pointer')
          ?.animate(
            [
              { transform: `translate(${a}px, ${b}px)` },
              { transform: `translate(${c}px, ${d}px)` },
            ],
            { duration: time, easing: 'cubic-bezier(.45,.05,.25,1)', fill: 'forwards' },
          ).finished;
      },
      [from.x, from.y, x, y, ms] as const,
    );
    await this.page.mouse.move(x, y, { steps: 3 });
  }

  async click(
    target: Locator,
    options: { button?: 'left' | 'right'; count?: number; at?: { x: number; y: number } } = {},
  ): Promise<void> {
    await target.waitFor({ state: 'visible' });
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) {
      throw new Error('The target of the click is not visible.');
    }
    const at = options.at ?? { x: box.width / 2, y: box.height / 2 };
    const [x, y] = [box.x + at.x, box.y + at.y];
    await this.moveTo(x, y);
    await wait(150);
    await this.page.evaluate(() => {
      document.querySelector('#demo-pointer circle')?.animate(
        [
          { opacity: 0.45, transform: 'scale(.4)' },
          { opacity: 0, transform: 'scale(1.3)' },
        ],
        { duration: 420 },
      );
    });
    await this.page.mouse.click(x, y, {
      button: options.button ?? 'left',
      clickCount: options.count ?? 1,
    });
    await wait(250);
  }

  /** Drags with the pointer: the mouse moves in small steps, so the page sees the drag. */
  async drag(source: Locator, target: Locator): Promise<void> {
    const [from, to] = await Promise.all([source.boundingBox(), target.boundingBox()]);
    if (!from || !to) {
      throw new Error('The source or the target of the drag is not visible.');
    }
    const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
    await this.moveTo(start.x, start.y);
    await wait(200);
    await this.page.mouse.down();
    const steps = 18;
    for (let step = 1; step <= steps; step++) {
      const x = start.x + ((end.x - start.x) * step) / steps;
      const y = start.y + ((end.y - start.y) * step) / steps;
      this.position = { x, y };
      await this.page.mouse.move(x, y, { steps: 2 });
      await this.showPointer();
      await wait(40);
    }
    await wait(350);
    await this.page.mouse.up();
    await wait(250);
  }

  /** Types like a person: about 15 keys per second, not always the same speed. */
  async type(text: string): Promise<void> {
    for (const [i, key] of Array.from(text).entries()) {
      await this.page.keyboard.type(key);
      await wait(45 + ((i * 37) % 50));
    }
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
    await wait(200);
  }

  /** Runs a command with the Command Palette. */
  async command(title: string): Promise<void> {
    await this.press('F1');
    await this.page.locator('.quick-input-widget input').first().waitFor({ state: 'visible' });
    await this.type(title);
    await this.page
      .locator('.quick-input-list .monaco-list-row', { hasText: title })
      .first()
      .waitFor();
    await wait(500);
    await this.press('Enter');
  }

  /** The content of the visible WebView that has the text or the element. */
  async webview(selector: string): Promise<FrameLocator> {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      const outer = this.page.locator('iframe.webview.ready');
      for (let i = 0; i < (await outer.count()); i++) {
        const inner = outer.nth(i).contentFrame().locator('iframe#active-frame').contentFrame();
        if (
          await inner
            .locator(selector)
            .first()
            .isVisible()
            .catch(() => false)
        ) {
          return inner;
        }
      }
      await wait(100);
    }
    throw new Error(`No WebView shows ${selector}`);
  }

  /** Time for the viewer to read. */
  async hold(ms: number): Promise<void> {
    await wait(ms);
  }

  /** Does something that is not in the GIF, for example waiting for a build. */
  async cut<T>(work: () => Promise<T>): Promise<T> {
    const from = this.now();
    try {
      return await work();
    } finally {
      this.cuts.push({ from, to: this.now() });
    }
  }
}
