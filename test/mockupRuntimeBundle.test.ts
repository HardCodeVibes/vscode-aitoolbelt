// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('the built runtime is small and fits into an inline script', async () => {
  const result = await build({
    entryPoints: [path.join(__dirname, '..', 'src', 'webview', 'mockups', 'runtimeMain.ts')],
    bundle: true,
    format: 'iife',
    minify: true,
    platform: 'browser',
    write: false,
  });
  const code = result.outputFiles[0]?.text ?? '';
  expect(code).toContain('aitoolbelt-mockup');
  // prepareMockup escapes these, but that is only correct inside of strings.
  expect(code).not.toMatch(/<\/script|<!--/i);
  expect(code.length).toBeLessThan(20 * 1024);
});
