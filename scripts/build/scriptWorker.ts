// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// How dist/scriptWorker.mjs is built. Used by esbuild.mjs and by the tests that need the Worker.
import { cpSync } from 'node:fs';
import * as path from 'node:path';

import type { BuildOptions, Plugin } from 'esbuild';

/** Package folders for the licenses. The WebAssembly files are copied, so esbuild does not know them. */
export const ENGINE_PACKAGES = [
  'node_modules/@jitl/quickjs-wasmfile-release-sync',
  'node_modules/@micropython/micropython-webassembly-pyscript',
  // Inside of the Worker as text, so esbuild does not know it too.
  'node_modules/sucrase',
];

/** Gives the import of './removeTypes.bundle' the text of removeTypes.ts and its packages. */
const removeTypesText: Plugin = {
  name: 'remove-types-text',
  setup(build) {
    build.onResolve({ filter: /^\.\/removeTypes\.bundle$/ }, ({ resolveDir }) => ({
      path: path.join(resolveDir, 'removeTypes.ts'),
      namespace: 'remove-types',
    }));
    build.onLoad({ filter: /.*/, namespace: 'remove-types' }, async ({ path: file }) => {
      const { outputFiles, metafile } = await build.esbuild.build({
        entryPoints: [file],
        bundle: true,
        minify: true,
        write: false,
        metafile: true,
        format: 'iife',
        platform: 'neutral',
        mainFields: ['module', 'main'],
        // QuickJS knows this version.
        target: 'es2023',
        logLevel: 'error',
      });
      return {
        contents: outputFiles[0]?.text ?? '',
        loader: 'text',
        // For "npm run watch".
        watchFiles: Object.keys(metafile.inputs).map((name) => path.resolve(name)),
      };
    });
  },
};

/** The options of esbuild, without the place of the output. */
export function scriptWorkerOptions(root: string): BuildOptions {
  return {
    entryPoints: [path.join(root, 'src/workflows/engine/worker.ts')],
    bundle: true,
    // MicroPython has a top-level "await", so this must be an ES module.
    format: 'esm',
    platform: 'node',
    target: 'node22',
    mainFields: ['module', 'main'],
    plugins: [removeTypesText],
  };
}

/** Puts the WebAssembly files of both engines next to the Worker. */
export function copyEngines(root: string, folder: string): void {
  const [quickjs = '', micropython = ''] = ENGINE_PACKAGES;
  cpSync(
    path.join(root, quickjs, 'dist/emscripten-module.wasm'),
    path.join(folder, 'quickjs.wasm'),
  );
  cpSync(path.join(root, micropython, 'micropython.wasm'), path.join(folder, 'micropython.wasm'));
}
