// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { readAiApp } from './aiAppZip';
import { contentHash, type AppFile } from './contentHash';

const READY_MARKER = '.aitoolbelt-ready';
const DEFAULT_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/** The folders below the cache root that are pruned: extracts and snapshots, installs, bundles. */
export const CACHE_FOLDERS = ['apps', 'deps', 'bundles'] as const;

// Two calls for the same zip in one process must not delete each other's files.
const running = new Map<string, Promise<string>>();

/** True (and the last use is updated) when the folder has the ready marker. */
async function isReady(folder: string): Promise<boolean> {
  const marker = path.join(folder, READY_MARKER);
  try {
    await fs.stat(marker);
    const now = new Date();
    await fs.utimes(marker, now, now);
    return true;
  } catch {
    // No marker: the folder is new or an earlier write did not finish.
    return false;
  }
}

/** Writes the files into a new, empty folder, and nothing else. */
export async function writeFolder(folder: string, files: readonly AppFile[]): Promise<void> {
  // Check all paths before anything is written.
  const targets = files.map((file) => {
    const target = path.resolve(folder, ...file.path.split('/'));
    // readAiApp and readAppFiles already refuse unsafe paths. This is a second line of defence.
    if (!target.startsWith(folder + path.sep)) {
      throw new Error(`The app has a path outside of its folder: ${JSON.stringify(file.path)}`);
    }
    return target;
  });
  await fs.rm(folder, { recursive: true, force: true });
  await fs.mkdir(folder, { recursive: true });
  for (const [index, file] of files.entries()) {
    const target = targets[index] ?? folder;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.bytes);
  }
}

/** Writes a folder of the cache. The marker file comes last: without it, the folder is not complete. */
async function writeCacheFolder(folder: string, files: readonly AppFile[]): Promise<void> {
  await writeFolder(folder, files);
  await fs.writeFile(path.join(folder, READY_MARKER), '');
}

async function extract(folder: string, zip: Uint8Array): Promise<string> {
  if (await isReady(folder)) {
    return folder;
  }
  const result = readAiApp(zip);
  if (!result.ok) {
    throw new Error(result.error);
  }
  await writeCacheFolder(folder, result.files);
  return folder;
}

/** Runs one job per folder at a time. */
function once(folder: string, job: () => Promise<string>): Promise<string> {
  const active = running.get(folder);
  if (active) {
    return active;
  }
  const started = job().finally(() => running.delete(folder));
  running.set(folder, started);
  return started;
}

/** The snapshot folder of app files: `<cacheRoot>/apps/<content hash>`. */
export function snapshotFolder(
  cacheRoot: string,
  files: readonly AppFile[],
  pathApi: typeof path = path,
): string {
  return pathApi.resolve(cacheRoot, 'apps', contentHash(files));
}

/**
 * Writes the approved files (the exact bytes that were hashed) to a snapshot folder and returns
 * it. An agent can change the original folder at any time; the snapshot cannot change.
 */
export function ensureSnapshot(cacheRoot: string, files: readonly AppFile[]): Promise<string> {
  const folder = snapshotFolder(cacheRoot, files);
  return once(folder, async () => {
    if (!(await isReady(folder))) {
      await writeCacheFolder(folder, files);
    }
    return folder;
  });
}

/** The file name of a built bundle: the SHA-256 of its content plus the extension. */
export function bundleFileName(content: string, extension: '.js' | '.css'): string {
  return createHash('sha256').update(content, 'utf8').digest('hex') + extension;
}

async function ensureFile(file: string, content: string): Promise<void> {
  try {
    await fs.stat(file);
    const now = new Date();
    await fs.utimes(file, now, now);
    return;
  } catch {
    // Not there yet.
  }
  // Write to a temporary name first, so a half-written file never has the final name.
  const temporary = `${file}.${String(process.pid)}.${String(Date.now())}.tmp`;
  await fs.writeFile(temporary, content, 'utf8');
  await fs.rename(temporary, file);
}

/**
 * Writes the built JS and CSS to `<cacheRoot>/bundles/<sha256>.js|.css` (skipped when there).
 * The WebView loads them as files, so the code is never put into the HTML. No CSS: no file.
 */
export async function ensureBundleFiles(
  cacheRoot: string,
  js: string,
  css: string,
): Promise<{ js: string; css?: string }> {
  const folder = path.resolve(cacheRoot, 'bundles');
  await fs.mkdir(folder, { recursive: true });
  const jsFile = path.join(folder, bundleFileName(js, '.js'));
  await ensureFile(jsFile, js);
  if (css === '') {
    return { js: jsFile };
  }
  const cssFile = path.join(folder, bundleFileName(css, '.css'));
  await ensureFile(cssFile, css);
  return { js: jsFile, css: cssFile };
}

/**
 * Extracts an .ai-app file to `<cacheRoot>/apps/<sha256 of the zip>` and returns the folder.
 * The marker file is written last, so a folder without it is a broken extract and is made again.
 */
export function ensureExtracted(cacheRoot: string, zip: Uint8Array): Promise<string> {
  const sha = createHash('sha256').update(zip).digest('hex');
  const folder = path.resolve(cacheRoot, 'apps', sha);
  return once(folder, () => extract(folder, zip));
}

/**
 * Removes entries of the cache folders (CACHE_FOLDERS) that were not used for `maxAgeMs`.
 * The last use is the time of the ready marker of a folder, else the time of the entry itself.
 */
export async function pruneCache(
  cacheRoot: string,
  now: number,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
): Promise<void> {
  for (const name of CACHE_FOLDERS) {
    await pruneFolder(path.join(cacheRoot, name), now, maxAgeMs);
  }
}

async function pruneFolder(root: string, now: number, maxAgeMs: number): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(root);
  } catch {
    return;
  }
  for (const name of names) {
    const entry = path.join(root, name);
    try {
      const stat = await fs.lstat(entry);
      const used = stat.isDirectory()
        ? await fs.stat(path.join(entry, READY_MARKER)).catch(() => stat)
        : stat;
      if (now - used.mtimeMs > maxAgeMs) {
        await fs.rm(entry, { recursive: true, force: true });
      }
    } catch {
      // Gone already, or not readable: the next run tries again.
    }
  }
}
