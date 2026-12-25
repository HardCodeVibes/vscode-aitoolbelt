// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string): string => readFileSync(path.join(__dirname, '..', name), 'utf8');

describe('packaging of the archive engine', () => {
  it('puts the Worker and 7-Zip into the .vsix file', () => {
    const ignore = read('.vscodeignore').split('\n');
    expect(ignore).toContain('!dist/archiveWorker.js');
    expect(ignore).toContain('!dist/sevenzip/**');
  });

  it('builds the Worker and copies 7-Zip with its license', () => {
    const build = read('esbuild.mjs');
    expect(build).toContain('dist/archiveWorker.js');
    for (const file of ['sevenzip-wasm.js', 'sevenzip-wasm.wasm', 'LICENSE']) {
      expect(build).toContain(`'${file}'`);
    }
  });

  it('pins sevenzip-wasm exactly', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['sevenzip-wasm']).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
