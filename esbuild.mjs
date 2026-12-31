// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Builds all bundles into dist/:
// - extension.js     the extension (Node.js, CommonJS)
// - collector.js     the session collector that runs inside the container (Node.js)
// - follower.js      sends the recording of a terminal, runs inside the container (Node.js)
// - bridge.js        the MCP bridge script that runs inside the container (Node.js)
// - appBundler.js    the Worker that bundles view.tsx of AI apps (Node.js, esbuild-wasm)
// - esbuild.wasm     the WebAssembly file of esbuild-wasm (copied)
// - archiveWorker.js the Worker that runs 7-Zip for archives (Node.js)
// - sevenzip/*       7-Zip (WebAssembly) and its license (copied, not bundled)
// - tableWorker.js   the Worker that reads table files (Node.js)
// - scriptWorker.mjs the Worker that runs one script of a workflow (Node.js, ES module)
// - quickjs.wasm, micropython.wasm  the engines of the scripts (WebAssembly, copied)
// - webview/*        the React WebViews (browser)
// - remote/*         the page of the remote control for phones (browser), with its fonts
// - codicons/*       the codicon font for the WebViews
// - THIRD-PARTY-NOTICES.txt  the licenses of all npm packages in these files (not with --watch)
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';

import * as esbuild from 'esbuild';

import { followerOptions } from './scripts/build/follower.ts';
import { bundledPackages, thirdPartyNotices } from './scripts/build/notices.ts';
import { copyFontLicenses, remotePageOptions } from './scripts/build/remotePage.ts';
import { copyEngines, ENGINE_PACKAGES, scriptWorkerOptions } from './scripts/build/scriptWorker.ts';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions[]} */
const builds = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    // appDocumentation.md is the text that the MCP tool returns.
    loader: { '.md': 'text' },
  },
  {
    ...common,
    // Sent to "node -" in the container: one file, no source map.
    entryPoints: ['src/sessions/collectorMain.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    outfile: 'dist/collector.js',
    sourcemap: false,
  },
  {
    ...common,
    // An argument of "node -e" in the container: always small, no source map.
    ...followerOptions('.'),
    outfile: 'dist/follower.js',
  },
  {
    ...common,
    // The MCP bridge script in the container (copied to workspace/.aitools/bridge/mcp.js).
    entryPoints: ['src/bridge/bridgeMain.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    outfile: 'dist/bridge.js',
    sourcemap: false,
    minify: true,
  },
  {
    ...common,
    // Runs in a worker_threads Worker. esbuild-wasm (lib/browser.js is plain JS) is bundled in.
    entryPoints: ['src/apps/bundler/worker.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outfile: 'dist/appBundler.js',
  },
  {
    ...common,
    // Runs in a worker_threads Worker. It loads 7-Zip from dist/sevenzip/ at run time.
    entryPoints: ['src/archives/engine/worker.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outfile: 'dist/archiveWorker.js',
  },
  {
    ...common,
    // Runs in a worker_threads Worker. The table libraries are bundled in.
    entryPoints: ['src/tables/read/worker.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outfile: 'dist/tableWorker.js',
    // Only the S3 function of unzipper (part of ExcelJS) loads this package. We never call it.
    external: ['@aws-sdk/client-s3'],
  },
  {
    ...common,
    // Runs in a worker_threads Worker. It loads its engine from dist/ at run time.
    ...scriptWorkerOptions('.'),
    outfile: 'dist/scriptWorker.mjs',
  },
  {
    ...common,
    entryPoints: {
      sessions: 'src/webview/sessions/main.tsx',
      'sessions-style': 'src/webview/sessions/sessions.css',
      changelog: 'src/webview/changelog/main.tsx',
      'changelog-style': 'src/webview/changelog/changelog.css',
      prompt: 'src/webview/prompt/main.tsx',
      'prompt-style': 'src/webview/prompt/prompt.css',
      'app-runtime': 'src/webview/apps/runtime.tsx',
      'app-base': 'src/webview/apps/base.css',
      review: 'src/webview/review/main.tsx',
      'review-style': 'src/webview/review/review.css',
      mockups: 'src/webview/mockups/main.tsx',
      'mockups-style': 'src/webview/mockups/mockups.css',
      archive: 'src/webview/archive/main.tsx',
      'archive-style': 'src/webview/archive/archive.css',
      table: 'src/webview/table/main.tsx',
      'table-style': 'src/webview/table/table.css',
      progress: 'src/webview/progress/main.tsx',
      'progress-style': 'src/webview/progress/progress.css',
      handover: 'src/webview/handover/main.tsx',
      'handover-style': 'src/webview/handover/handover.css',
      api: 'src/webview/api/main.tsx',
      'api-style': 'src/webview/api/api.css',
      'workflow-review': 'src/webview/workflowReview/main.tsx',
      'workflow-review-style': 'src/webview/workflowReview/workflowReview.css',
      board: 'src/webview/board/main.tsx',
      'board-style': 'src/webview/board/board.css',
      remote: 'src/webview/remote/main.tsx',
      'remote-style': 'src/webview/remote/remote.css',
    },
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    jsx: 'automatic',
    outdir: 'dist/webview',
    entryNames: '[name]',
    define: { 'process.env.NODE_ENV': production ? '"production"' : '"development"' },
  },
  {
    ...common,
    // Run inside the sandboxed frame of a design mockup, as inline scripts: no source map.
    entryPoints: {
      'mockup-runtime': 'src/webview/mockups/runtimeMain.ts',
      'mockup-export': 'src/webview/mockups/exportMain.ts',
    },
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    outdir: 'dist/webview',
    sourcemap: false,
    minify: true,
  },
  {
    ...common,
    ...remotePageOptions('.'),
    outdir: 'dist/remote',
    define: { 'process.env.NODE_ENV': production ? '"production"' : '"development"' },
  },
];

mkdirSync('dist', { recursive: true });
cpSync('node_modules/esbuild-wasm/esbuild.wasm', 'dist/esbuild.wasm');
copyEngines('.', 'dist');

// Not bundled, so users can replace these files (LGPL).
mkdirSync('dist/sevenzip', { recursive: true });
for (const file of ['sevenzip-wasm.js', 'sevenzip-wasm.wasm', 'LICENSE']) {
  cpSync(`node_modules/sevenzip-wasm/${file}`, `dist/sevenzip/${file}`);
}

// The names of some parts have a hash, so files of older builds would stay.
rmSync('dist/remote', { recursive: true, force: true });
copyFontLicenses('.', 'dist/remote');

mkdirSync('dist/codicons', { recursive: true });
for (const file of ['codicon.css', 'codicon.ttf']) {
  cpSync(`node_modules/@vscode/codicons/dist/${file}`, `dist/codicons/${file}`);
}

// License texts that the npm packages do not have in their folders.
const extraTexts = {
  missing: {
    '@micropython/micropython-webassembly-pyscript@1.29.0-6': 'licenses/micropython-1.29.0-6.txt',
    '@xterm/headless@6.0.0': 'licenses/xterm-headless-6.0.0.txt',
    'isarray@1.0.0': 'licenses/isarray-1.0.0.txt',
    'saxes@5.0.1': 'licenses/saxes-5.0.1.txt',
  },
  additional: {
    // Apache-2.0 asks for a copy of the whole license. These packages have only a short notice.
    '@atlaskit/pragmatic-drag-and-drop': 'licenses/Apache-2.0.txt',
    '@atlaskit/pragmatic-drag-and-drop-hitbox': 'licenses/Apache-2.0.txt',
    '@atlaskit/pragmatic-drag-and-drop-live-region': 'licenses/Apache-2.0.txt',
    // esbuild.wasm contains the Go runtime and golang.org/x/sys.
    'esbuild-wasm': 'licenses/Go.txt',
  },
};
// These files are copied, so esbuild does not know them. 7-Zip has its own license file.
const copiedPackages = [
  'node_modules/esbuild-wasm',
  'node_modules/@vscode/codicons',
  ...ENGINE_PACKAGES,
];

if (watch) {
  for (const options of builds) {
    const context = await esbuild.context(options);
    await context.watch();
  }
} else {
  const results = await Promise.all(
    builds.map((options) => esbuild.build({ ...options, metafile: true })),
  );
  const packages = bundledPackages(results.map((result) => result.metafile));
  writeFileSync(
    'dist/THIRD-PARTY-NOTICES.txt',
    thirdPartyNotices('.', [...new Set([...packages, ...copiedPackages])], extraTexts),
  );
}
