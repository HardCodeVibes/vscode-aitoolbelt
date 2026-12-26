// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Records one scene from an empty work folder to the finished GIF. */

import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type { BrowserType } from 'playwright-core';

import { withCleanup } from './cleanup.ts';
import { writeFakeDocker } from './environment.ts';
import { encodeGif, planFrames, withPoster, type GifFrame } from './encode.ts';
import { failureText, readProblems } from './problems.ts';
import { Stage, type Scene } from './stage.ts';
import { CACHE, load, type DemoTools } from './tools.ts';
import { startServer } from './vscodeServer.ts';

const REPOSITORY = process.cwd();
/** VS Code shows this short path instead of the long one of the cache. So record one demo at a time. */
const SHORT_FOLDER = path.join(tmpdir(), 'aitoolbelt-demo');
const FONTS = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>${CACHE}/system/usr/share/fonts</dir>
  <dir>/usr/share/fonts</dir>
  <cachedir>${CACHE}/fontconfig</cachedir>
  <alias binding="same"><family>system-ui</family><prefer><family>Inter</family></prefer></alias>
  <alias binding="same"><family>sans-serif</family><prefer><family>Inter</family></prefer></alias>
  <alias binding="same"><family>Ubuntu</family><prefer><family>Inter</family></prefer></alias>
  <alias binding="same"><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>
</fontconfig>
`;

/** Runs the scene. Returns the pictures of the GIF. */
export async function record(id: string, scene: Scene, tools: DemoTools): Promise<GifFrame[]> {
  const root = path.join(CACHE, 'work', id);
  const workDir = SHORT_FOLDER;
  await rm(root, { recursive: true, force: true });
  await mkdir(path.join(root, 'files', 'home'), { recursive: true });
  await rm(workDir, { force: true });
  await symlink(path.join(root, 'files'), workDir, 'dir');
  const fonts = path.join(root, 'fonts.conf');
  await writeFile(fonts, FONTS);

  return withCleanup(async (later) => {
    later(() => rm(workDir, { force: true }));
    await scene.setup(workDir);
    if (scene.docker) {
      await writeFakeDocker(root, scene.docker);
    }
    const server = await startServer({
      repository: REPOSITORY,
      dataFolder: path.join(root, 'data'),
      home: path.join(workDir, 'home'),
      binFolders: [path.join(root, 'bin')],
      tools,
    });
    later(server.stop);
    const { chromium } = load('playwright-core') as { chromium: BrowserType };
    const browser = await chromium.launch({
      executablePath: tools.chromium,
      // Playwright would end this program at Ctrl+C before the server stops.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      env: { LD_LIBRARY_PATH: tools.libraryPath, FONTCONFIG_FILE: fonts, HOME: root },
      args: ['--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text'],
    });
    later(() => browser.close());
    const context = await browser.newContext({ viewport: scene.window });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);

    await page.goto(server.urlOf(path.join(workDir, scene.openFolder)));
    const stage = new Stage(page, workDir, path.join(root, 'frames'));
    try {
      await page.locator('.tab', { hasText: 'Welcome' }).waitFor();
      await page.locator('.tab .tab-actions .action-label').first().click();
      // The window starts with the default theme. The settings of the server come a moment later.
      await page.locator('.monaco-workbench.vs-dark').waitFor();
      await page
        .locator('.agent-status-container, .chat-status')
        .first()
        .waitFor({ state: 'hidden' });
      await scene.prepare?.(stage);
      await stage.hold(1000);
      await stage.start();
      await scene.play(stage);
      const { frames, cuts, end } = await stage.stop();
      if (readProblems(root) !== '') {
        throw new Error('The fake docker or the agent had a problem.');
      }
      return planFrames(frames, cuts, end);
    } catch (error) {
      await stage.page.screenshot({ path: path.join(root, 'error.png') }).catch(() => undefined);
      throw new Error(failureText(id, root), { cause: error });
    }
  });
}

export async function recordGif(
  id: string,
  scene: Scene,
  poster: number,
  tools: DemoTools,
): Promise<{ file: string; bytes: number }> {
  const frames = withPoster(await record(id, scene, tools), poster);
  await writeFile(path.join(CACHE, 'work', id, 'frames.json'), JSON.stringify(frames));
  const folder = path.join(REPOSITORY, 'media', 'demos');
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.gif`);
  await encodeGif(frames, file, { scale: scene.scale }, tools);
  return { file, bytes: (await readFile(file)).length };
}
