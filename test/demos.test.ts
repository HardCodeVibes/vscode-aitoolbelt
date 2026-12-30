// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { catalogProblems, extensionItems, parseCatalog } from '../scripts/demos/lib/catalog.ts';
import { readGif } from '../scripts/demos/lib/gifInfo.ts';
import { cutFrames, MAX_OVERVIEW_MS, OVERVIEW } from '../scripts/demos/lib/overview.ts';
import { BRIDGE_TOOLS } from '../src/bridge/tools';

const ROOT = path.join(__dirname, '..');
const GIF_FOLDER = path.join(ROOT, 'media', 'demos');
const WIKI = path.join(ROOT, '.wiki');
const MAX_GIF_BYTES = 3 * 1024 * 1024;
const MAX_ALL_BYTES = 20 * 1024 * 1024;
const REPLAY_NOTICE =
  'The agent dialog in the GIF is replayed and shortened. VS Code and AI ToolBelt are real.';

const DEMO = {
  id: 'one',
  title: 'One',
  alt: 'Shows one.',
  wikiPage: 'One',
  agent: false,
  poster: 1,
  covers: ['command:aitoolbelt.one'],
};
const catalogText = (changes: object = {}): string =>
  JSON.stringify({ demos: [DEMO], exceptions: [], pending: [], ...changes });

/** Markdown can break a sentence into two lines, also in a quote. */
const oneLine = (text: string): string => text.replace(/\s*\n(?:> ?)?\s*/g, ' ');

describe('catalog of the demos', () => {
  it('lists commands, editors, views and tools', () => {
    const pkg = {
      contributes: {
        commands: [{ command: 'aitoolbelt.a' }],
        customEditors: [{ viewType: 'aitoolbelt.b' }],
        views: { bar: [{ id: 'aitoolbelt.c' }] },
      },
    };
    expect(extensionItems(pkg, ['vscode_d'])).toEqual([
      'command:aitoolbelt.a',
      'editor:aitoolbelt.b',
      'view:aitoolbelt.c',
      'tool:vscode_d',
    ]);
  });

  it('finds a new command that nobody covers', () => {
    const problems = catalogProblems(parseCatalog(catalogText()), [
      'command:aitoolbelt.one',
      'command:aitoolbelt.new',
    ]);
    expect(problems).toEqual([
      'command:aitoolbelt.new is not covered. Add it to a demo, to the exceptions or to pending.',
    ]);
  });

  it('accepts a pending item', () => {
    const catalog = parseCatalog(
      catalogText({
        pending: [{ id: 'command:aitoolbelt.new', reason: 'No container.', since: '2026-12-25' }],
      }),
    );
    expect(catalogProblems(catalog, ['command:aitoolbelt.one', 'command:aitoolbelt.new'])).toEqual(
      [],
    );
  });

  it('finds items that do not exist', () => {
    const catalog = parseCatalog(
      catalogText({ exceptions: [{ item: 'command:aitoolbelt.old', reason: 'Small.' }] }),
    );
    expect(catalogProblems(catalog, [])).toEqual([
      'command:aitoolbelt.one does not exist in the extension.',
      'command:aitoolbelt.old does not exist in the extension.',
    ]);
  });

  it('finds an item in two places', () => {
    const catalog = parseCatalog(
      catalogText({ exceptions: [{ item: 'command:aitoolbelt.one', reason: 'Small.' }] }),
    );
    expect(catalogProblems(catalog, ['command:aitoolbelt.one'])).toEqual([
      'command:aitoolbelt.one is there more than once.',
    ]);
  });

  it.each([
    ['an empty reason', { exceptions: [{ item: 'command:aitoolbelt.x', reason: ' ' }] }],
    ['a wrong date', { pending: [{ id: 'one', reason: 'Later.', since: '25.12.2026' }] }],
    ['a date that does not exist', { pending: [{ id: 'one', reason: 'x', since: '2026-13-40' }] }],
    ['an empty alt text', { demos: [{ ...DEMO, alt: '' }] }],
    ['an id with a path', { demos: [{ ...DEMO, id: '../one' }] }],
  ])('refuses %s', (_name, changes) => {
    expect(() => parseCatalog(catalogText(changes))).toThrow();
  });
});

/** A GIF with 1 x 1 pixel and the given number of frames. */
function gifWith(frames: number): Uint8Array {
  const frame = [0x21, 0xf9, 4, 0, 50, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
  return Uint8Array.from([
    ...Buffer.from('GIF89a'),
    ...[1, 0, 1, 0, 0x80, 0, 0],
    ...[0, 0, 0, 255, 255, 255],
    ...Array.from({ length: frames }, () => frame).flat(),
    0x3b,
  ]);
}

describe('readGif', () => {
  it('reads size, frames and duration', () => {
    expect(readGif(gifWith(2))).toEqual({ width: 1, height: 1, frames: 2, durationMs: 1000 });
  });

  it('refuses damaged files', () => {
    const bytes = gifWith(2);
    for (let length = 0; length < bytes.length; length++) {
      expect(() => readGif(bytes.slice(0, length))).toThrow();
    }
    expect(() => readGif(new TextEncoder().encode('not a gif at all'))).toThrow();
  });
});

describe('cutFrames', () => {
  const frames = [
    { file: 'a', ms: 1000 },
    { file: 'b', ms: 2000 },
    { file: 'c', ms: 1000 },
  ];

  it('keeps only the ranges and holds the last picture', () => {
    const ranges = [
      [0.5, 1.5],
      [2.5, 3.5],
    ] as const;
    expect(cutFrames(frames, { id: 'one', ranges, hold: 700 })).toEqual([
      { file: 'a', ms: 500 },
      { file: 'b', ms: 500 },
      { file: 'b', ms: 500 },
      { file: 'c', ms: 1200 },
    ]);
  });

  it('refuses a range after the end of the recording', () => {
    expect(() => cutFrames(frames, { id: 'one', ranges: [[3, 6]] })).toThrow('one has only 4 s');
  });
});

describe('demos of this repository', () => {
  const read = (...parts: string[]): string => readFileSync(path.join(ROOT, ...parts), 'utf8');
  const catalog = parseCatalog(read('scripts', 'demos', 'demos.json'));
  const waiting = new Set(catalog.pending.map((p) => p.id));
  const recorded = catalog.demos.filter((demo) => !waiting.has(demo.id));
  const gifs = existsSync(GIF_FOLDER)
    ? readdirSync(GIF_FOLDER).filter((name) => name.endsWith('.gif'))
    : [];

  it('covers every feature of the extension', () => {
    const items = extensionItems(
      JSON.parse(read('package.json')),
      BRIDGE_TOOLS.map((tool) => tool.name),
    );
    expect(catalogProblems(catalog, items)).toEqual([]);
  });

  it('has a good GIF for each recorded demo, and no other GIFs', () => {
    expect([...gifs].sort()).toEqual(
      ['overview.gif', ...recorded.map((demo) => `${demo.id}.gif`)].sort(),
    );
    let all = 0;
    for (const name of gifs) {
      const bytes = readFileSync(path.join(GIF_FOLDER, name));
      expect(readGif(bytes).frames, name).toBeGreaterThan(1);
      expect(bytes.length, name).toBeLessThanOrEqual(MAX_GIF_BYTES);
      all += bytes.length;
    }
    expect(all).toBeLessThanOrEqual(MAX_ALL_BYTES);
  });

  it('has an overview of at most 2.5 minutes with demos of the catalog', () => {
    const { durationMs } = readGif(readFileSync(path.join(GIF_FOLDER, 'overview.gif')));
    expect(durationMs).toBeLessThanOrEqual(MAX_OVERVIEW_MS);
    const ids = catalog.demos.map((demo) => demo.id);
    expect(ids).toEqual(expect.arrayContaining(OVERVIEW.map((part) => part.id)));
  });

  it('shows each GIF in the README', () => {
    const readme = read('README.md');
    for (const { id, alt } of recorded) {
      expect(readme).toContain(`![${alt}](media/demos/${id}.gif)`);
    }
  });

  // The wiki is a separate repository. The CI does not have it.
  it.skipIf(!existsSync(WIKI))('uses no full addresses of this repository in the wiki', () => {
    // The project can move to another owner. The wiki moves with it, relative links stay right.
    for (const name of readdirSync(WIKI).filter((file) => file.endsWith('.md'))) {
      expect(read('.wiki', name), name).not.toMatch(
        /raw\.githubusercontent\.com|github\.com\/[\w-]+\/vscode-aitoolbelt\/(raw|blob)\//,
      );
    }
  });

  it.skipIf(!existsSync(WIKI))('shows each GIF on its wiki page', () => {
    for (const { id, alt, wikiPage, agent } of recorded) {
      const page = read('.wiki', `${wikiPage}.md`);
      expect(page).toContain(`![${alt}](../raw/main/media/demos/${id}.gif)`);
      if (agent) {
        expect(oneLine(page), wikiPage).toContain(REPLAY_NOTICE);
      }
    }
  });
});
