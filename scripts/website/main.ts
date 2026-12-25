// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Builds the website into dist/website/: "npm run website". Needs no npm packages. */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import { planSite } from './lib/site.ts';

const TARGET = path.join('dist', 'website');

function main(): void {
  const { pages, files, tools, warnings } = planSite(
    (...parts) => readFileSync(path.join(...parts), 'utf8'),
    existsSync,
  );
  // Only now: an error above keeps the last good result.
  rmSync(TARGET, { recursive: true, force: true });
  mkdirSync(TARGET, { recursive: true });
  for (const [name, html] of Object.entries(pages)) {
    writeFileSync(path.join(TARGET, name), html);
  }
  for (const { from, to } of files) {
    cpSync(from, path.join(TARGET, to), { recursive: true });
  }
  for (const warning of warnings) {
    process.stdout.write(`Warning: ${warning}\n`);
  }
  process.stdout.write(`Built ${TARGET.replaceAll(path.sep, '/')}/ with ${tools.length} tools\n`);
}

main();
