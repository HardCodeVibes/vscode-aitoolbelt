// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// How dist/remote/ is built: the page of the remote control for phones. Used by esbuild.mjs and by its test.
import { cpSync, mkdirSync } from 'node:fs';
import * as path from 'node:path';

import type { BuildOptions } from 'esbuild';

const FONTS = 'website/fonts';

/** The options of esbuild, without the place of the output. The server gives only files of one folder. */
export function remotePageOptions(root: string): BuildOptions {
  const page = path.join(root, 'src/webview/phone');
  return {
    entryPoints: [
      { in: path.join(page, 'main.tsx'), out: 'index' },
      { in: path.join(page, 'phone.css'), out: 'index' },
    ],
    bundle: true,
    format: 'esm',
    splitting: true,
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    loader: { '.woff2': 'file', '.ttf': 'file' },
    assetNames: '[name]',
  };
}

/** The OFL asks for its text beside each font. */
export function copyFontLicenses(root: string, folder: string): void {
  mkdirSync(folder, { recursive: true });
  for (const font of ['archivo', 'geist-mono', 'inter']) {
    const file = `${font}-LICENSE.txt`;
    cpSync(path.join(root, FONTS, file), path.join(folder, file));
  }
}
