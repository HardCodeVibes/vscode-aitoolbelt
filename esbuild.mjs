// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Builds all bundles into dist/:
// - extension.js     the extension (Node.js, CommonJS)
// - collector.js     the session collector that runs inside the container (Node.js)
// - bridge.js        the MCP bridge script that runs inside the container (Node.js)
// - appBundler.js    the Worker that bundles view.tsx of AI apps (Node.js, esbuild-wasm)
// - esbuild.wasm     the WebAssembly file of esbuild-wasm (copied)
// - archiveWorker.js the Worker that runs 7-Zip for archives (Node.js)
// - sevenzip/*       7-Zip (WebAssembly) and its license (copied, not bundled)
// - tableWorker.js   the Worker that reads table files (Node.js)
// - webview/*        the React WebViews (browser)
// - codicons/*       the codicon font for the WebViews
import { cpSync, mkdirSync } from 'node:fs';
import process from 'node:process';

import * as esbuild from 'esbuild';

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
];

mkdirSync('dist', { recursive: true });
cpSync('node_modules/esbuild-wasm/esbuild.wasm', 'dist/esbuild.wasm');

// Not bundled, so users can replace these files (LGPL).
mkdirSync('dist/sevenzip', { recursive: true });
for (const file of ['sevenzip-wasm.js', 'sevenzip-wasm.wasm', 'LICENSE']) {
  cpSync(`node_modules/sevenzip-wasm/${file}`, `dist/sevenzip/${file}`);
}

mkdirSync('dist/codicons', { recursive: true });
for (const file of ['codicon.css', 'codicon.ttf']) {
  cpSync(`node_modules/@vscode/codicons/dist/${file}`, `dist/codicons/${file}`);
}

if (watch) {
  for (const options of builds) {
    const context = await esbuild.context(options);
    await context.watch();
  }
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)));
}
