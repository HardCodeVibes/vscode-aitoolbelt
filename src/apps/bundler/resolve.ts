// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds the file of an import in view.tsx, like Node.js does, but for the browser.
// Pure: the file system and the path functions are given in, so tests can use
// an in-memory file system and Windows paths (path.win32).

import type * as path from 'node:path';

/** File access for the bundler. The Worker uses node:fs, tests use a map. */
export interface BundleFs {
  /** The bytes of a file, or undefined if it does not exist or cannot be read. */
  readFile(p: string): Promise<Uint8Array | undefined>;
  /** True if the path is a file (after symbolic links). */
  isFile(p: string): Promise<boolean>;
  /** The real path (symbolic links resolved). Returns the input if that fails. */
  realpath(p: string): Promise<string>;
}

export interface BundleRoots {
  /** Absolute path of the app folder. */
  appRoot: string;
  /** Absolute paths of the node_modules folders that the app may use, in search order. */
  nodeModules: readonly string[];
}

/** Extensions that are tried for imports without an extension, in this order. */
export const RESOLVE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json', '.css'];

/** Conditions of package.json "exports" that we accept (a browser bundle). */
export const EXPORT_CONDITIONS: ReadonlySet<string> = new Set(['browser', 'import', 'default']);

type PathApi = typeof path;

function isRelative(spec: string): boolean {
  return (
    spec === '.' ||
    spec === '..' ||
    spec.startsWith('./') ||
    spec.startsWith('../') ||
    spec.startsWith('.\\') ||
    spec.startsWith('..\\')
  );
}

/** True if child is the folder itself or below it. A name like "..b" is inside. */
export function isInside(parent: string, child: string, pathApi: PathApi): boolean {
  const rel = pathApi.relative(parent, child);
  return !(rel === '..' || rel.startsWith('..' + pathApi.sep) || pathApi.isAbsolute(rel));
}

async function tryFile(file: string, fs: BundleFs): Promise<string | undefined> {
  return (await fs.isFile(file)) ? fs.realpath(file) : undefined;
}

/** The file itself, then with each extension. */
async function tryWithExtensions(base: string, fs: BundleFs): Promise<string | undefined> {
  const exact = await tryFile(base, fs);
  if (exact !== undefined) {
    return exact;
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    const found = await tryFile(base + ext, fs);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

async function tryIndex(dir: string, fs: BundleFs, pathApi: PathApi): Promise<string | undefined> {
  return tryWithExtensions(pathApi.join(dir, 'index'), fs);
}

/** A file or a folder (with index.*), like require() does for a path. */
async function tryPath(base: string, fs: BundleFs, pathApi: PathApi): Promise<string | undefined> {
  return (await tryWithExtensions(base, fs)) ?? tryIndex(base, fs, pathApi);
}

/** Splits "@scope/name/sub/path" into the package name and "./sub/path" (or "."). */
export function splitPackageSpec(spec: string): { name: string; subpath: string } | undefined {
  const parts = spec.split('/');
  const count = spec.startsWith('@') ? 2 : 1;
  if (parts.length < count || parts.slice(0, count).some((part) => part === '')) {
    return undefined;
  }
  const name = parts.slice(0, count).join('/');
  const rest = parts.slice(count);
  return { name, subpath: rest.length === 0 ? '.' : './' + rest.join('/') };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Picks the target of a conditional "exports" value. Object order decides, like Node.js. */
function pickTarget(value: unknown, star: string | undefined): string | undefined {
  if (typeof value === 'string') {
    return star === undefined ? value : value.split('*').join(star);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = pickTarget(item, star);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
  if (isRecord(value)) {
    for (const [key, inner] of Object.entries(value)) {
      if (EXPORT_CONDITIONS.has(key)) {
        const found = pickTarget(inner, star);
        if (found !== undefined) {
          return found;
        }
      }
    }
  }
  return undefined;
}

/**
 * Resolves a subpath ("." or "./x") with the "exports" field of package.json.
 * Returns undefined if the package does not export it.
 */
export function resolveExports(exportsField: unknown, subpath: string): string | undefined {
  const isSubpathMap =
    isRecord(exportsField) && Object.keys(exportsField).some((key) => key.startsWith('.'));
  if (!isSubpathMap) {
    // "exports": "./index.js" or a conditions object: only the main entry exists.
    return subpath === '.' ? pickTarget(exportsField, undefined) : undefined;
  }
  const exact = exportsField[subpath];
  if (exact !== undefined) {
    return pickTarget(exact, undefined);
  }
  // Patterns like "./features/*": the longest prefix wins.
  let best: { key: string; star: string } | undefined;
  for (const key of Object.keys(exportsField)) {
    const starAt = key.indexOf('*');
    if (starAt < 0) {
      continue;
    }
    const prefix = key.slice(0, starAt);
    const suffix = key.slice(starAt + 1);
    if (
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix) &&
      subpath.length >= prefix.length + suffix.length &&
      (best === undefined || prefix.length > best.key.indexOf('*'))
    ) {
      best = { key, star: subpath.slice(prefix.length, subpath.length - suffix.length) };
    }
  }
  return best === undefined ? undefined : pickTarget(exportsField[best.key], best.star);
}

async function readPackageJson(
  dir: string,
  fs: BundleFs,
  pathApi: PathApi,
): Promise<Record<string, unknown> | undefined> {
  const bytes = await fs.readFile(pathApi.join(dir, 'package.json'));
  if (bytes === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Joins a target like "./dist/index.js" to the package folder. */
function joinTarget(pkgDir: string, target: string, pathApi: PathApi): string | undefined {
  const file = pathApi.join(pkgDir, target);
  // A target must stay inside its package.
  return isInside(pkgDir, file, pathApi) ? file : undefined;
}

async function resolveInPackage(
  pkgDir: string,
  subpath: string,
  fs: BundleFs,
  pathApi: PathApi,
): Promise<string | undefined> {
  const pkg = await readPackageJson(pkgDir, fs, pathApi);
  if (pkg?.['exports'] !== undefined && pkg['exports'] !== null) {
    const target = resolveExports(pkg['exports'], subpath);
    const file = target === undefined ? undefined : joinTarget(pkgDir, target, pathApi);
    return file === undefined ? undefined : tryFile(file, fs);
  }
  if (subpath !== '.') {
    const file = joinTarget(pkgDir, subpath, pathApi);
    return file === undefined ? undefined : tryPath(file, fs, pathApi);
  }
  for (const field of ['browser', 'module', 'main']) {
    const value = pkg?.[field];
    if (typeof value !== 'string' || value === '') {
      continue;
    }
    const file = joinTarget(pkgDir, value, pathApi);
    const found = file === undefined ? undefined : await tryPath(file, fs, pathApi);
    if (found !== undefined) {
      return found;
    }
  }
  return tryIndex(pkgDir, fs, pathApi);
}

/**
 * The node_modules folders to search for a package, in order.
 * Nested node_modules folders are used only inside the given node_modules folders
 * (for example pnpm's .pnpm store). The app folder's own node_modules is used only
 * when the caller lists it: for apps from agents the extension uses its own copy.
 */
export function packageSearchDirs(
  importer: string,
  roots: BundleRoots,
  pathApi: PathApi,
): string[] {
  const dirs: string[] = [];
  for (const nodeModules of roots.nodeModules) {
    if (!isInside(nodeModules, importer, pathApi)) {
      continue;
    }
    let dir = pathApi.dirname(importer);
    while (isInside(nodeModules, dir, pathApi) && pathApi.relative(nodeModules, dir) !== '') {
      if (pathApi.basename(dir) !== 'node_modules') {
        dirs.push(pathApi.join(dir, 'node_modules'));
      }
      const parent = pathApi.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }
  for (const nodeModules of roots.nodeModules) {
    if (!dirs.includes(nodeModules)) {
      dirs.push(nodeModules);
    }
  }
  return dirs;
}

/**
 * Finds the file of an import. Returns the real path, or undefined if there is none.
 * - relative ("./x", "../x"): the file, then with RESOLVE_EXTENSIONS, then index.*
 * - absolute: the same, without a base folder
 * - packages: "exports" (conditions browser, import, default), else "browser" (string),
 *   "module", "main", else index.*
 */
export async function resolveImport(
  spec: string,
  importer: string,
  roots: BundleRoots,
  fs: BundleFs,
  pathApi: PathApi,
): Promise<string | undefined> {
  if (isRelative(spec)) {
    return tryPath(pathApi.join(pathApi.dirname(importer), spec), fs, pathApi);
  }
  if (pathApi.isAbsolute(spec)) {
    return tryPath(pathApi.normalize(spec), fs, pathApi);
  }
  const parts = splitPackageSpec(spec);
  if (parts === undefined) {
    return undefined;
  }
  for (const dir of packageSearchDirs(importer, roots, pathApi)) {
    const pkgDir = pathApi.join(dir, parts.name);
    const found = await resolveInPackage(pkgDir, parts.subpath, fs, pathApi);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** The roots with symbolic links resolved. Call it once per build. */
export async function realBundleRoots(
  roots: BundleRoots,
  fs: BundleFs,
  pathApi: PathApi,
): Promise<BundleRoots> {
  const [appRoot, ...nodeModules] = await Promise.all(
    [roots.appRoot, ...roots.nodeModules].map(async (dir) =>
      pathApi.normalize(await fs.realpath(dir)),
    ),
  );
  return { appRoot: appRoot ?? roots.appRoot, nodeModules };
}

export type FencedResult = { path: string } | { error: string };

/**
 * Resolves an import and checks that it stays inside the allowed folders (the fence).
 * Files outside the app folder are not part of the approved content hash, so:
 * - imports of app files (relative or absolute) must be inside the real app folder, and
 *   not in a node_modules folder below it (unless that folder is a node_modules root);
 * - packages, and every import of a file inside node_modules, must be inside one of the
 *   real node_modules folders.
 * realRoots and importer must be real paths (see realBundleRoots); the result is one, too.
 */
export async function resolveInFence(
  spec: string,
  importer: string,
  realRoots: BundleRoots,
  fs: BundleFs,
  pathApi: PathApi,
): Promise<FencedResult> {
  const found = await resolveImport(spec, importer, realRoots, fs, pathApi);
  if (found === undefined) {
    return { error: `Could not resolve "${spec}".` };
  }
  const file = pathApi.normalize(found);
  const inPackages = (p: string): boolean =>
    realRoots.nodeModules.some((dir) => isInside(dir, p, pathApi));
  const isPackage = !isRelative(spec) && !pathApi.isAbsolute(spec);
  if (isPackage || inPackages(importer)) {
    return inPackages(file)
      ? { path: file }
      : { error: `"${spec}" is outside the node_modules folders.` };
  }
  if (!isInside(realRoots.appRoot, file, pathApi)) {
    return { error: `"${spec}" is outside the app folder.` };
  }
  // node_modules of the app folder is not part of the approved content hash. It is used
  // only when the caller lists it as a node_modules root (user apps).
  const segments = pathApi.relative(realRoots.appRoot, file).split(pathApi.sep);
  const inAppNodeModules = segments.some((part) => part.toLowerCase() === 'node_modules');
  if (inAppNodeModules && !inPackages(file)) {
    return { error: `"${spec}" points into node_modules. Import packages by their name.` };
  }
  return { path: file };
}
