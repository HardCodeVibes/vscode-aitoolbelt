// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// How dist/follower.js is built. Used by esbuild.mjs and by the tests that need the program.
import * as path from 'node:path';

import type { BuildOptions } from 'esbuild';

/** The options of esbuild, without the place of the output. */
export function followerOptions(root: string): BuildOptions {
  return {
    entryPoints: [path.join(root, 'src/terminals/followerMain.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    // It is one argument of `docker`, and Windows allows only short command lines.
    minify: true,
    sourcemap: false,
    // Else esbuild writes "\n" as a real new line.
    supported: { 'template-literal': false },
  };
}
