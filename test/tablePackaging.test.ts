// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string): string => readFileSync(path.join(__dirname, '..', name), 'utf8');

describe('packaging of the table reader', () => {
  it('puts the Worker into the .vsix file', () => {
    expect(read('.vscodeignore').split('\n')).toContain('!dist/tableWorker.js');
  });

  it('builds the Worker', () => {
    const build = read('esbuild.mjs');
    expect(build).toContain("entryPoints: ['src/tables/read/worker.ts']");
    expect(build).toContain("outfile: 'dist/tableWorker.js'");
  });

  it('pins the table libraries exactly', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
    for (const name of ['hucre', 'hyparquet', 'hyparquet-compressors']) {
      expect(pkg.dependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
    }
    // An alias: the code imports "exceljs", npm installs our fork.
    expect(pkg.dependencies['exceljs']).toMatch(
      /^npm:@hardcodevibes\/exceljs@\d+\.\d+\.\d+(-[\w.]+)?$/,
    );
  });
});
