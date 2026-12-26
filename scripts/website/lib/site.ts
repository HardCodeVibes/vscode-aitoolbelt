// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Decides what the website consists of: its pages and the files to copy. Does not write. */

import * as path from 'node:path';

import { parseCatalog } from '../../demos/lib/catalog.ts';
import { addressesOf } from './addresses.ts';
import { fillTemplate, renderAgentTools, renderDemo, renderMoreTools } from './render.ts';
import { pageTools, parseTools, type PageTool, type Section } from './tools.ts';

const SITE = 'website';

export interface SitePlan {
  pages: { 'index.html': string; '404.html': string };
  /** `from` is relative to the repository, `to` to the result. */
  files: { from: string; to: string }[];
  tools: PageTool[];
  warnings: string[];
}

/** Throws when a template, an entry or a file is wrong or missing. */
export function planSite(
  read: (...parts: string[]) => string,
  exists: (file: string) => boolean,
): SitePlan {
  const { tools, warnings } = pageTools(
    parseTools(read(SITE, 'tools.json')),
    parseCatalog(read('scripts', 'demos', 'demos.json')),
  );
  const addresses = addressesOf(read('package.json'));
  const { repository, base, wiki } = addresses;
  const inSection = (section: Section) => tools.filter((tool) => tool.section === section);

  const pages = {
    'index.html': fillTemplate(
      read(SITE, 'template.html'),
      { ...addresses },
      {
        'demo:start': inSection('start')
          .map((tool) => renderDemo(tool, '45rem'))
          .join('\n'),
        'tools:agents': renderAgentTools(inSection('agents'), wiki),
        'tools:more': renderMoreTools(inSection('more'), wiki),
        'tools:files': renderMoreTools(inSection('files'), wiki),
      },
    ),
    '404.html': fillTemplate(read(SITE, '404.html'), { repository, base, wiki }, {}),
  };
  const files = [
    { from: path.join(SITE, 'styles.css'), to: 'styles.css' },
    { from: path.join(SITE, 'preview.png'), to: 'preview.png' },
    { from: path.join(SITE, 'fonts'), to: 'fonts' },
    { from: path.join('images', 'icon-256.png'), to: 'icon.png' },
    ...tools.flatMap(({ id }) => [
      { from: path.join('media', 'demos', `${id}.gif`), to: path.join('demos', `${id}.gif`) },
      ...[`${id}.png`, `${id}-crop.png`].map((name) => ({
        from: path.join(SITE, 'stills', name),
        to: path.join('stills', name),
      })),
    ]),
  ];
  const missing = files.map(({ from }) => from).filter((from) => !exists(from));
  if (missing.length > 0) {
    const hint = missing.some((from) => from.includes('stills'))
      ? ' Run: npm run website:stills'
      : '';
    throw new Error(`Missing: ${missing.join(', ')}.${hint}`);
  }
  return { pages, files, tools, warnings };
}
