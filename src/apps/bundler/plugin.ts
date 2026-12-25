// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The esbuild plugin of the bundler. The esbuild-wasm browser build has no file system:
// this plugin resolves and loads every file. Pure: fs and path functions are given in.
//
// Namespaces:
// - virtual: the entry module (imports view.tsx and mounts it)
// - shared:  modules of the shared runtime (React, the virtual modules)
// - app:     real files; the esbuild path is the real OS path

import type * as path from 'node:path';
import type { Loader, OnLoadResult, OnResolveResult, Plugin } from 'esbuild-wasm';

import { type BundleFs, type BundleRoots, realBundleRoots, resolveInFence } from './resolve';

/** Modules that always come from the shared runtime, never from node_modules. */
export const SHARED_MODULES = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  '@vscode-aitoolbelt/react',
] as const;

/** The panel always adds this style sheet with a <link>; the import is an empty CSS module. */
export const BASE_CSS_MODULE = '@vscode-aitoolbelt/base.css';

/** The esbuild entry point. It is not a file. */
export const ENTRY_ID = 'aitoolbelt:entry';

export const NAMESPACE_APP = 'app';
export const NAMESPACE_SHARED = 'shared';
export const NAMESPACE_VIRTUAL = 'virtual';

const LOADERS: Readonly<Record<string, Loader>> = {
  '.tsx': 'tsx',
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.jsx': 'jsx',
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.json': 'json',
  '.css': 'css',
  '.png': 'dataurl',
  '.jpg': 'dataurl',
  '.jpeg': 'dataurl',
  '.gif': 'dataurl',
  '.webp': 'dataurl',
  '.svg': 'dataurl',
};

/** The loader for a file, or undefined if the file type is not supported. */
export function loaderFor(file: string, pathApi: typeof path): Loader | undefined {
  return LOADERS[pathApi.extname(file).toLowerCase()];
}

/** True for every id that must come from the shared runtime (also unknown React subpaths). */
function isSharedFamily(spec: string): boolean {
  return (
    spec === 'react' ||
    spec === 'react-dom' ||
    spec.startsWith('react/') ||
    spec.startsWith('react-dom/') ||
    spec.startsWith('@vscode-aitoolbelt/')
  );
}

function isSharedModule(spec: string): spec is (typeof SHARED_MODULES)[number] {
  return (SHARED_MODULES as readonly string[]).includes(spec);
}

/** The code of the entry module. */
export function entryCode(appRoot: string, pathApi: typeof path): string {
  const view = JSON.stringify(pathApi.join(appRoot, 'view.tsx'));
  return `import * as m from ${view};\nglobalThis.__aitoolbelt.mount(m);\n`;
}

/** The code of a shared module: it reads the module from the runtime. */
export function sharedModuleCode(id: string): string {
  return `module.exports = globalThis.__aitoolbelt.modules[${JSON.stringify(id)}];\n`;
}

export function createAppPlugin(roots: BundleRoots, fs: BundleFs, pathApi: typeof path): Plugin {
  return {
    name: 'aitoolbelt-app',
    setup(build) {
      // Real paths of the roots, once per build (macOS: /var is /private/var).
      let realRoots: Promise<BundleRoots> | undefined;
      const getRealRoots = (): Promise<BundleRoots> =>
        (realRoots ??= realBundleRoots(roots, fs, pathApi));

      build.onResolve({ filter: /.*/ }, async (args): Promise<OnResolveResult> => {
        if (args.kind === 'entry-point') {
          return { path: ENTRY_ID, namespace: NAMESPACE_VIRTUAL };
        }
        const spec = args.path;
        if (spec === BASE_CSS_MODULE || isSharedModule(spec)) {
          return { path: spec, namespace: NAMESPACE_SHARED };
        }
        if (isSharedFamily(spec)) {
          return {
            errors: [
              {
                text: `"${spec}" is not available. Use one of: ${[...SHARED_MODULES, BASE_CSS_MODULE].join(', ')}.`,
              },
            ],
          };
        }
        if (spec.startsWith('data:')) {
          // A data URL in CSS (url(data:...)) stays as it is.
          return { path: spec, external: true };
        }
        const real = await getRealRoots();
        // The entry module imports view.tsx by its absolute path: it counts as an app file.
        const importer =
          args.namespace === NAMESPACE_APP ? args.importer : pathApi.join(real.appRoot, 'view.tsx');
        const result = await resolveInFence(spec, importer, real, fs, pathApi);
        if ('error' in result) {
          return { errors: [{ text: result.error }] };
        }
        return { path: result.path, namespace: NAMESPACE_APP };
      });

      build.onLoad({ filter: /.*/, namespace: NAMESPACE_VIRTUAL }, (): OnLoadResult => ({
        contents: entryCode(roots.appRoot, pathApi),
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: NAMESPACE_SHARED }, (args): OnLoadResult => {
        if (args.path === BASE_CSS_MODULE) {
          return { contents: '', loader: 'css' };
        }
        return { contents: sharedModuleCode(args.path), loader: 'js' };
      });

      build.onLoad(
        { filter: /.*/, namespace: NAMESPACE_APP },
        async (args): Promise<OnLoadResult> => {
          const loader = loaderFor(args.path, pathApi);
          if (loader === undefined) {
            return {
              errors: [{ text: `The file type of "${args.path}" is not supported.` }],
            };
          }
          const contents = await fs.readFile(args.path);
          if (contents === undefined) {
            return { errors: [{ text: `Could not read "${args.path}".` }] };
          }
          return { contents, loader };
        },
      );
    },
  };
}
