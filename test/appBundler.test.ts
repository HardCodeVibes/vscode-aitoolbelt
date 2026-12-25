// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import type * as esbuild from 'esbuild-wasm';
import { beforeAll, describe, expect, it } from 'vitest';

import { compileWasm, runBundle } from '../src/apps/bundler/core';
import { SHARED_MODULES, entryCode, sharedModuleCode } from '../src/apps/bundler/plugin';
import {
  type BundleFs,
  isInside,
  packageSearchDirs,
  realBundleRoots,
  resolveInFence,
  resolveExports,
  resolveImport,
  splitPackageSpec,
} from '../src/apps/bundler/resolve';

/**
 * An in-memory file system. Keys are full paths of the given path API.
 * links maps a path (file or folder) to its real path, like a symbolic link.
 * Files are stored under their real path, like on a real disk.
 */
function memoryFs(
  files: Record<string, string>,
  pathApi: typeof path = path.posix,
  links: Record<string, string> = {},
): BundleFs {
  const real = (p: string): string => {
    const normal = pathApi.normalize(p);
    for (const [from, to] of Object.entries(links)) {
      const source = pathApi.normalize(from);
      if (normal === source) {
        return pathApi.normalize(to);
      }
      if (normal.startsWith(source + pathApi.sep)) {
        return pathApi.join(to, normal.slice(source.length + 1));
      }
    }
    return normal;
  };
  const map = new Map<string, Uint8Array>();
  for (const [file, text] of Object.entries(files)) {
    map.set(real(file), new TextEncoder().encode(text));
  }
  return {
    readFile: (p) => Promise.resolve(map.get(real(p))),
    isFile: (p) => Promise.resolve(map.has(real(p))),
    realpath: (p) => Promise.resolve(real(p)),
  };
}

const ROOT = '/apps/demo';
const NM = '/apps/demo/node_modules';
const roots = { appRoot: ROOT, nodeModules: [NM] };
const VIEW = path.posix.join(ROOT, 'view.tsx');

describe('resolveImport', () => {
  it('resolves ./x to x.tsx', async () => {
    const fs = memoryFs({ [VIEW]: '', '/apps/demo/x.tsx': '' });
    expect(await resolveImport('./x', VIEW, roots, fs, path.posix)).toBe('/apps/demo/x.tsx');
  });

  it('resolves a folder to its index file', async () => {
    const fs = memoryFs({ '/apps/demo/lib/index.ts': '' });
    expect(await resolveImport('./lib', VIEW, roots, fs, path.posix)).toBe(
      '/apps/demo/lib/index.ts',
    );
  });

  it('returns undefined for a missing file', async () => {
    const fs = memoryFs({});
    expect(await resolveImport('./nothing', VIEW, roots, fs, path.posix)).toBeUndefined();
  });

  it('resolves a package with exports', async () => {
    const fs = memoryFs({
      [NM + '/pkg/package.json']: JSON.stringify({
        main: './main.cjs',
        exports: {
          '.': { node: './node.js', browser: './browser.js', default: './default.js' },
          './feature': { import: './feature.mjs', require: './feature.cjs' },
          './icons/*': './dist/icons/*.js',
        },
      }),
      [NM + '/pkg/browser.js']: '',
      [NM + '/pkg/feature.mjs']: '',
      [NM + '/pkg/dist/icons/star.js']: '',
      [NM + '/pkg/main.cjs']: '',
    });
    expect(await resolveImport('pkg', VIEW, roots, fs, path.posix)).toBe(NM + '/pkg/browser.js');
    expect(await resolveImport('pkg/feature', VIEW, roots, fs, path.posix)).toBe(
      NM + '/pkg/feature.mjs',
    );
    expect(await resolveImport('pkg/icons/star', VIEW, roots, fs, path.posix)).toBe(
      NM + '/pkg/dist/icons/star.js',
    );
    // Not exported: Node.js refuses it, so do we.
    expect(await resolveImport('pkg/main.cjs', VIEW, roots, fs, path.posix)).toBeUndefined();
  });

  it('uses main without exports', async () => {
    const fs = memoryFs({
      [NM + '/@scope/lib/package.json']: JSON.stringify({ main: 'lib/index' }),
      [NM + '/@scope/lib/lib/index.js']: '',
      [NM + '/@scope/lib/extra.js']: '',
    });
    expect(await resolveImport('@scope/lib', VIEW, roots, fs, path.posix)).toBe(
      NM + '/@scope/lib/lib/index.js',
    );
    expect(await resolveImport('@scope/lib/extra', VIEW, roots, fs, path.posix)).toBe(
      NM + '/@scope/lib/extra.js',
    );
  });

  it('prefers browser and module over main', async () => {
    const fs = memoryFs({
      [NM + '/a/package.json']: JSON.stringify({ main: 'main.js', module: 'module.js' }),
      [NM + '/a/main.js']: '',
      [NM + '/a/module.js']: '',
      [NM + '/b/package.json']: JSON.stringify({
        main: 'main.js',
        module: 'module.js',
        browser: 'browser.js',
      }),
      [NM + '/b/browser.js']: '',
      [NM + '/b/module.js']: '',
    });
    expect(await resolveImport('a', VIEW, roots, fs, path.posix)).toBe(NM + '/a/module.js');
    expect(await resolveImport('b', VIEW, roots, fs, path.posix)).toBe(NM + '/b/browser.js');
  });

  it('finds nested node_modules only inside the given node_modules folders', () => {
    const importer = NM + '/.pnpm/a@1/node_modules/a/index.js';
    expect(packageSearchDirs(importer, roots, path.posix)).toEqual([
      NM + '/.pnpm/a@1/node_modules/a/node_modules',
      NM + '/.pnpm/a@1/node_modules',
      NM + '/.pnpm/node_modules',
      NM,
    ]);
    // The app folder and its parents are not searched on their own.
    expect(
      packageSearchDirs(VIEW, { appRoot: ROOT, nodeModules: ['/cache/nm'] }, path.posix),
    ).toEqual(['/cache/nm']);
  });

  it('does not leave the package folder with a target', async () => {
    const fs = memoryFs({
      [NM + '/evil/package.json']: JSON.stringify({ exports: '../../secret.js' }),
      '/apps/secret.js': '',
    });
    expect(await resolveImport('evil', VIEW, roots, fs, path.posix)).toBeUndefined();
  });

  it('resolves files below a Windows-style root', async () => {
    const win = path.win32;
    const root = 'C:\\Users\\Ana Maria\\my app';
    const nm = win.join(root, 'node_modules');
    const view = win.join(root, 'view.tsx');
    const fs = memoryFs(
      {
        [view]: '',
        [win.join(root, 'components', 'Button.tsx')]: '',
        [win.join(nm, 'left-pad', 'package.json')]: JSON.stringify({ main: 'index.js' }),
        [win.join(nm, 'left-pad', 'index.js')]: '',
      },
      win,
    );
    const winRoots = { appRoot: root, nodeModules: [nm] };
    expect(await resolveImport('./components/Button', view, winRoots, fs, win)).toBe(
      'C:\\Users\\Ana Maria\\my app\\components\\Button.tsx',
    );
    expect(await resolveImport('left-pad', view, winRoots, fs, win)).toBe(
      'C:\\Users\\Ana Maria\\my app\\node_modules\\left-pad\\index.js',
    );
  });
});

describe('import fence', () => {
  async function fenced(
    spec: string,
    importer: string,
    fs: BundleFs,
    r: { appRoot: string; nodeModules: readonly string[] } = roots,
    pathApi: typeof path = path.posix,
  ) {
    return resolveInFence(spec, importer, await realBundleRoots(r, fs, pathApi), fs, pathApi);
  }

  it('accepts files inside the app folder and packages inside node_modules', async () => {
    const fs = memoryFs({
      '/apps/demo/x.ts': '',
      [NM + '/pkg/package.json']: JSON.stringify({ main: 'index.js' }),
      [NM + '/pkg/index.js']: '',
      [NM + '/pkg/util.js']: '',
    });
    expect(await fenced('./x', VIEW, fs)).toEqual({ path: '/apps/demo/x.ts' });
    expect(await fenced('pkg', VIEW, fs)).toEqual({ path: NM + '/pkg/index.js' });
    expect(await fenced('./util', NM + '/pkg/index.js', fs)).toEqual({ path: NM + '/pkg/util.js' });
  });

  it('refuses ../outside.ts', async () => {
    const fs = memoryFs({ '/apps/outside.ts': '' });
    expect(await fenced('../outside', VIEW, fs)).toEqual({
      error: '"../outside" is outside the app folder.',
    });
  });

  it('refuses an absolute path outside the app folder', async () => {
    const fs = memoryFs({ '/etc/data.json': '{}' });
    expect(await fenced('/etc/data.json', VIEW, fs)).toEqual({
      error: '"/etc/data.json" is outside the app folder.',
    });
  });

  it('refuses a symbolic link in the app folder that points outside', async () => {
    const fs = memoryFs({ '/apps/demo/link.ts': '' }, path.posix, {
      '/apps/demo/link.ts': '/secret/real.ts',
    });
    expect(await fenced('./link', VIEW, fs)).toEqual({
      error: '"./link" is outside the app folder.',
    });
  });

  it('refuses a package whose real path is outside the node_modules folders', async () => {
    const fs = memoryFs(
      {
        [NM + '/linked/package.json']: JSON.stringify({ exports: './index.js' }),
        [NM + '/linked/index.js']: '',
        [NM + '/main-only/package.json']: JSON.stringify({ main: 'index.js' }),
        [NM + '/main-only/index.js']: '',
      },
      path.posix,
      {
        [NM + '/linked/index.js']: '/elsewhere/linked.js',
        [NM + '/main-only']: '/elsewhere/main-only',
      },
    );
    expect(await fenced('linked', VIEW, fs)).toEqual({
      error: '"linked" is outside the node_modules folders.',
    });
    expect(await fenced('main-only', VIEW, fs)).toEqual({
      error: '"main-only" is outside the node_modules folders.',
    });
  });

  it('refuses a relative import from a package file that leaves the node_modules folders', async () => {
    const fs = memoryFs({ '/apps/demo/x.ts': '', '/apps/secret.js': '' });
    const importer = NM + '/pkg/index.js';
    expect(await fenced('../../x', importer, fs)).toEqual({
      error: '"../../x" is outside the node_modules folders.',
    });
    expect(await fenced('../../../secret', importer, fs)).toEqual({
      error: '"../../../secret" is outside the node_modules folders.',
    });
  });

  it('compares real paths with real paths (/var and /private/var)', async () => {
    const r = { appRoot: '/var/app', nodeModules: ['/var/app/node_modules'] };
    const fs = memoryFs(
      {
        '/var/app/view.tsx': '',
        '/var/app/x.ts': '',
        '/var/app/node_modules/pkg/index.js': '',
      },
      path.posix,
      { '/var': '/private/var' },
    );
    const realRoots = await realBundleRoots(r, fs, path.posix);
    expect(realRoots).toEqual({
      appRoot: '/private/var/app',
      nodeModules: ['/private/var/app/node_modules'],
    });
    expect(await fenced('./x', '/private/var/app/view.tsx', fs, r)).toEqual({
      path: '/private/var/app/x.ts',
    });
    expect(await fenced('pkg', '/private/var/app/view.tsx', fs, r)).toEqual({
      path: '/private/var/app/node_modules/pkg/index.js',
    });
  });

  it('refuses ..\\outside below a Windows-style root', async () => {
    const win = path.win32;
    const root = 'C:\\Users\\Ana Maria\\my app';
    const nm = win.join(root, 'node_modules');
    const view = win.join(root, 'view.tsx');
    const fs = memoryFs(
      {
        [view]: '',
        [win.join(root, 'ok.ts')]: '',
        'C:\\Users\\Ana Maria\\outside.ts': '',
        'D:\\other\\x.ts': '',
      },
      win,
    );
    const r = { appRoot: root, nodeModules: [nm] };
    expect(await fenced('./ok', view, fs, r, win)).toEqual({ path: win.join(root, 'ok.ts') });
    expect(await fenced('../outside', view, fs, r, win)).toEqual({
      error: '"../outside" is outside the app folder.',
    });
    expect(await fenced('D:\\other\\x.ts', view, fs, r, win)).toEqual({
      error: '"D:\\other\\x.ts" is outside the app folder.',
    });
  });

  it('refuses a relative import into node_modules of the app folder', async () => {
    const fs = memoryFs({
      '/apps/demo/node_modules/evil/index.js': '',
      // A case-insensitive file system (Windows, macOS) finds the same folder.
      '/apps/demo/Node_Modules/evil/index.js': '',
    });
    const cacheRoots = { appRoot: ROOT, nodeModules: ['/cache/nm'] };
    expect(await fenced('./node_modules/evil/index', VIEW, fs, cacheRoots)).toEqual({
      error: '"./node_modules/evil/index" points into node_modules. Import packages by their name.',
    });
    expect(await fenced('./Node_Modules/evil/index', VIEW, fs, cacheRoots)).toMatchObject({
      error: expect.stringContaining('points into node_modules') as unknown,
    });
  });

  it('allows the same file when the app lists its own node_modules', async () => {
    const fs = memoryFs({ '/apps/demo/node_modules/evil/index.js': '' });
    expect(await fenced('./node_modules/evil/index', VIEW, fs, roots)).toEqual({
      path: '/apps/demo/node_modules/evil/index.js',
    });
  });

  it('refuses a symbolic link in the app folder that points into its node_modules', async () => {
    const fs = memoryFs({ '/apps/demo/node_modules/evil/index.js': '' }, path.posix, {
      '/apps/demo/link.js': '/apps/demo/node_modules/evil/index.js',
    });
    const cacheRoots = { appRoot: ROOT, nodeModules: ['/cache/nm'] };
    expect(await fenced('./link.js', VIEW, fs, cacheRoots)).toEqual({
      error: '"./link.js" points into node_modules. Import packages by their name.',
    });
  });

  it('returns an error for an import that does not exist', async () => {
    expect(await fenced('./missing', VIEW, memoryFs({}))).toEqual({
      error: 'Could not resolve "./missing".',
    });
  });

  it('checks inside with the path separator', () => {
    expect(isInside('/a', '/a/..b', path.posix)).toBe(true);
    expect(isInside('/a', '/a', path.posix)).toBe(true);
    expect(isInside('/a', '/ab', path.posix)).toBe(false);
    expect(isInside('/a', '/a/../b', path.posix)).toBe(false);
    expect(isInside('C:\\a', 'D:\\a', path.win32)).toBe(false);
  });

  it('uses the real node_modules roots for nested folders', async () => {
    const r = { appRoot: '/var/app', nodeModules: ['/var/app/node_modules'] };
    const fs = memoryFs({}, path.posix, { '/var': '/private/var' });
    const importer = '/private/var/app/node_modules/.pnpm/a@1/node_modules/a/index.js';
    expect(
      packageSearchDirs(importer, await realBundleRoots(r, fs, path.posix), path.posix)[0],
    ).toBe('/private/var/app/node_modules/.pnpm/a@1/node_modules/a/node_modules');
  });
});

describe('resolve helpers', () => {
  it('splits package names', () => {
    expect(splitPackageSpec('react')).toEqual({ name: 'react', subpath: '.' });
    expect(splitPackageSpec('@a/b/c/d')).toEqual({ name: '@a/b', subpath: './c/d' });
    expect(splitPackageSpec('@a')).toBeUndefined();
  });

  it('reads exports as a string or a condition object', () => {
    expect(resolveExports('./x.js', '.')).toBe('./x.js');
    expect(resolveExports('./x.js', './y')).toBeUndefined();
    expect(resolveExports({ require: './r.js', import: './i.js' }, '.')).toBe('./i.js');
    expect(resolveExports({ '.': [{ worker: './w.js' }, './d.js'] }, '.')).toBe('./d.js');
  });

  it('builds the entry and shared module code', () => {
    expect(entryCode('C:\\a b', path.win32)).toBe(
      'import * as m from "C:\\\\a b\\\\view.tsx";\nglobalThis.__aitoolbelt.mount(m);\n',
    );
    expect(sharedModuleCode('react')).toBe(
      'module.exports = globalThis.__aitoolbelt.modules["react"];\n',
    );
    expect(SHARED_MODULES).toContain('@vscode-aitoolbelt/react');
  });
});

describe('runBundle (esbuild-wasm browser build)', () => {
  let api: Pick<typeof esbuild, 'build'>;

  beforeAll(async () => {
    // The browser build needs a global self. Only in this test process, never in the extension.
    (globalThis as { self?: unknown }).self = globalThis;
    const browser = (await import('esbuild-wasm/lib/browser.js')) as unknown as typeof esbuild;
    const wasm = await readFile(path.join('node_modules', 'esbuild-wasm', 'esbuild.wasm'));
    await browser.initialize({ wasmModule: compileWasm(wasm), worker: false });
    api = browser;
  }, 30_000);

  it('bundles view.tsx into an IIFE that mounts the module', async () => {
    const fs = memoryFs({
      [VIEW]:
        "import { useState } from 'react';\nexport default function View() { const [n] = useState(1); return <b>{n}</b>; }\n",
    });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.js).toContain('globalThis.__aitoolbelt.mount(');
    expect(result.js).toContain('__aitoolbelt.modules["react/jsx-runtime"]');
    expect(result.js.trimStart().startsWith('(() => {')).toBe(true);
  });

  it('always maps react to the shared runtime', async () => {
    const fs = memoryFs({
      [VIEW]:
        "import * as React from 'react';\nimport { createRoot } from 'react-dom/client';\nexport const x = [React, createRoot];\n",
      [NM + '/react/package.json']: JSON.stringify({ main: 'index.js' }),
      [NM + '/react/index.js']: 'module.exports = "OWN_REACT_SOURCE";',
    });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.js).toContain('__aitoolbelt.modules["react"]');
    expect(result.js).toContain('__aitoolbelt.modules["react-dom/client"]');
    expect(result.js).not.toContain('OWN_REACT_SOURCE');
  });

  it('refuses other React subpaths', async () => {
    const fs = memoryFs({ [VIEW]: "import 'react-dom/server';\n" });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors[0]?.text).toContain('react-dom/server');
    expect(result.errors[0]?.file).toBe(VIEW);
  });

  it('returns errors with file and line for a syntax error', async () => {
    const fs = memoryFs({
      [VIEW]: "import { a } from './broken';\nexport default a;\n",
      '/apps/demo/broken.ts': 'export const a = 1;\nconst = ;\n',
    });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors[0]).toMatchObject({ file: '/apps/demo/broken.ts', line: 2, column: 7 });
  });

  it('reports an import that cannot be resolved', async () => {
    const fs = memoryFs({ [VIEW]: "import x from 'not-installed';\nexport default x;\n" });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors[0]).toMatchObject({ file: VIEW, line: 1 });
    expect(result.errors[0]?.text).toContain('not-installed');
  });

  it('bundles CSS imports into css', async () => {
    const fs = memoryFs({
      [VIEW]:
        "import './style.css';\nimport '@vscode-aitoolbelt/base.css';\nimport logo from './logo.svg';\nimport data from './data.json';\nexport const x = [logo, data];\n",
      '/apps/demo/style.css': '.title { color: red; }\n',
      '/apps/demo/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      '/apps/demo/data.json': '{ "answer": 42 }',
    });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.css).toContain('.title');
    expect(result.css).toContain('red');
    expect(result.js).not.toContain('.title');
    expect(result.js).toContain('data:image/svg+xml');
    expect(result.js).toContain('42');
  });

  it('bundles an app below a Windows-style root', async () => {
    const win = path.win32;
    const root = 'C:\\Users\\Ana Maria\\my app';
    const nm = win.join(root, 'node_modules');
    const fs = memoryFs(
      {
        [win.join(root, 'view.tsx')]:
          "import { label } from './parts/label';\nimport pad from 'left-pad';\nexport default () => <i>{pad(label)}</i>;\n",
        [win.join(root, 'parts', 'label.ts')]: "export const label = 'WIN_LABEL';\n",
        [win.join(nm, 'left-pad', 'package.json')]: JSON.stringify({ main: 'index.js' }),
        [win.join(nm, 'left-pad', 'index.js')]: 'module.exports = (s) => "PAD_" + s;\n',
      },
      win,
    );
    const result = await runBundle(api, { appRoot: root, nodeModules: [nm] }, fs, win);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) {
      return;
    }
    expect(result.js).toContain('WIN_LABEL');
    expect(result.js).toContain('PAD_');
  });

  it('refuses an import outside the app folder in a build', async () => {
    const fs = memoryFs({
      [VIEW]: "import { s } from '../secret';\nexport default s;\n",
      '/apps/secret.ts': 'export const s = "SECRET";\n',
    });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors[0]).toMatchObject({
      file: VIEW,
      line: 1,
      text: '"../secret" is outside the app folder.',
    });
  });

  it('refuses a view.tsx that is a symbolic link to outside', async () => {
    const fs = memoryFs({ [VIEW]: 'export default 1;\n' }, path.posix, {
      [VIEW]: '/outside/view.tsx',
    });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors[0]?.text).toContain('is outside the app folder.');
  });

  it('does not pull files from outside the app folder with a dynamic import', async () => {
    const fs = memoryFs({
      [VIEW]: "export const load = (name: string) => import('../' + name);\n",
      '/apps/secret.ts': 'export const s = "OUTSIDE_SECRET";\n',
    });
    const result = await runBundle(api, roots, fs, path.posix);
    if (result.ok) {
      expect(result.js).not.toContain('OUTSIDE_SECRET');
    } else {
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  it('defines process.env.NODE_ENV as production', async () => {
    const fs = memoryFs({ [VIEW]: 'export const mode = process.env.NODE_ENV;\n' });
    const result = await runBundle(api, roots, fs, path.posix);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.js).toContain('"production"');
    expect(result.js).not.toContain('process.env');
  });
});
