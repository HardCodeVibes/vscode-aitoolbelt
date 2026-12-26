// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Command line of the demos: "npm run demos [-- id...]" and "npm run demos:setup". */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { parseCatalog } from './lib/catalog.ts';
import { recordGif } from './lib/record.ts';
import type { Scene } from './lib/stage.ts';
import { installTools } from './lib/tools.ts';

const FOLDER = path.join(process.cwd(), 'scripts', 'demos');

const log = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

async function main(args: string[]): Promise<void> {
  const tools = await installTools(log);
  if (args[0] === 'setup') {
    return;
  }
  const { demos } = parseCatalog(readFileSync(path.join(FOLDER, 'demos.json'), 'utf8'));
  const posters = new Map(demos.map((demo) => [demo.id, demo.poster]));
  const known = [...posters.keys()];
  const wrong = args.filter((id) => !known.includes(id));
  if (wrong.length > 0) {
    throw new Error(`Unknown demo: ${wrong.join(', ')}. Known: ${known.join(', ')}`);
  }
  log('Building the extension');
  execFileSync(process.execPath, ['esbuild.mjs'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (const id of args.length > 0 ? args : known) {
    log(`Recording ${id}`);
    const { scene } = (await import(path.join(FOLDER, 'scenes', `${id}.ts`))) as { scene: Scene };
    const { file, bytes } = await recordGif(id, scene, posters.get(id) ?? 0, tools);
    log(`  ${path.relative(process.cwd(), file)}: ${Math.round(bytes / 1024)} KB`);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    process.stderr.write(`${e.message}\n`);
  }
  process.exitCode = 1;
});
