// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Saves an approved app as a folder or as an .ai-app file. The extension runs where the files
// are (extension kind "workspace"), so node:fs works also in remote windows.
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { writeAiApp } from './aiAppZip';
import type { AppFile } from './contentHash';
import { PACKAGE_JSON } from './dependencies';
import { FILE_TYPE, planLocalFolder } from './discovery';
import { AI_APP_EXT } from './manifest';
import { toContainerPath } from '../prompts/paths';

export type SaveForm = 'folder' | 'aiApp';

export interface SaveTarget {
  form: SaveForm;
  /** The folder that gets the app (for example a base folder of apps). */
  dir: string;
  /**
   * The folder where the link check starts: the environment folder, home or the workspace
   * folder of a base folder (see safeFolderParts), or the picked folder itself. No folder from
   * here down to `dir` may be a symbolic link.
   */
  root: string;
  /** The app name: the folder name, or the file name without ".ai-app". */
  name: string;
}

export type SaveErrorCode =
  'badName' | 'link' | 'notFolder' | 'outsideRoot' | 'badPath' | 'exists' | 'restoreFailed';

/** A save that was refused. Callers translate the code; the message is plain English for logs. */
export class SaveAppError extends Error {
  constructor(
    readonly code: SaveErrorCode,
    /** The path (or name) that the problem is about. */
    readonly target: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'SaveAppError';
  }
}

/** The target exists already. Ask the user, then call saveApp again with replace: true. */
export class AppExistsError extends SaveAppError {
  constructor(target: string) {
    super('exists', target, `${target} exists already.`);
    this.name = 'AppExistsError';
  }
}

/** Test hooks of saveApp: they run at the risky moments (to simulate a swap or a failure). */
export interface SaveAppHooks {
  /** Runs after the new files are written, before the last checks. */
  beforeCommit?(): Promise<void>;
  /** Runs after the old app was moved away, before the new one is moved in. */
  afterMoveOld?(): Promise<void>;
}

/** The full path that saveApp writes for this target. */
export function saveTargetPath(target: SaveTarget): string {
  const name = target.form === 'aiApp' ? `${target.name}${AI_APP_EXT}` : target.name;
  return path.join(target.dir, name);
}

function checkName(name: string): void {
  if (name === '' || name === '.' || name === '..' || /[/\\]/.test(name)) {
    throw new SaveAppError(
      'badName',
      name,
      `The app name ${JSON.stringify(name)} is not a valid folder name.`,
    );
  }
}

function isNodeModules(file: AppFile): boolean {
  return file.path.split('/').includes('node_modules');
}

/** A package name that npm accepts: lower case, no spaces, at most 214 characters. */
export function npmSafeName(name: string): string {
  const safe = name
    .toLowerCase()
    .replace(/[^a-z0-9._~-]+/g, '-')
    .replace(/^[._-]+/, '')
    .slice(0, 214);
  return safe === '' ? 'ai-app' : safe;
}

/**
 * The files that saveApp writes: never node_modules. An .ai-app file must have a package.json
 * (readAiApp refuses it otherwise): a minimal one is added when the app has none.
 */
export function filesToSave(
  files: readonly AppFile[],
  form: SaveForm,
  name: string,
): { files: AppFile[]; addedPackageJson: boolean } {
  const kept = files.filter((file) => !isNodeModules(file));
  if (form !== 'aiApp' || kept.some((file) => file.path === PACKAGE_JSON)) {
    return { files: kept, addedPackageJson: false };
  }
  const text = `${JSON.stringify({ name: npmSafeName(name), private: true }, null, 2)}\n`;
  return {
    files: [...kept, { path: PACKAGE_JSON, bytes: new TextEncoder().encode(text) }],
    addedPackageJson: true,
  };
}

/**
 * Where the agent can find the saved app: the container path when it is below
 * `<environment>/workspace`, else undefined (saved on the host, outside the container).
 */
export function agentSaveLocation(
  savedPath: string,
  environmentPath: string,
  pathApi: typeof path = path,
): string | undefined {
  return toContainerPath(savedPath, pathApi.join(environmentPath, 'workspace'), pathApi);
}

async function isLink(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isSymbolicLink();
  } catch {
    return false;
  }
}

async function typeOf(file: string): Promise<number | undefined> {
  try {
    const stat = await fs.lstat(file);
    return (
      (stat.isSymbolicLink() ? FILE_TYPE.symbolicLink : 0) |
      (stat.isDirectory() ? FILE_TYPE.directory : 0) |
      (stat.isFile() ? FILE_TYPE.file : 0)
    );
  } catch {
    return undefined;
  }
}

/**
 * Every folder from `root` (not included) down to `dir` must exist, be a real folder and not a
 * symbolic link (like ensureSafeFolder). An agent can change folders below `workspace` at any
 * time, so this runs right before each write.
 */
async function checkChain(root: string, dir: string): Promise<void> {
  const relative = path.relative(root, dir);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new SaveAppError('outsideRoot', dir, `${dir} is not inside ${root}.`);
  }
  const rootType = await fs.stat(root).catch(() => undefined);
  if (rootType?.isDirectory() !== true) {
    throw new SaveAppError('notFolder', root, `${root} is not a folder.`);
  }
  const names = relative === '' ? [] : relative.split(path.sep);
  const parts: { name: string; type: number | undefined }[] = [];
  let current = root;
  for (const name of names) {
    current = path.join(current, name);
    parts.push({ name: current, type: await typeOf(current) });
  }
  const plan = planLocalFolder(parts);
  if ('error' in plan) {
    throw new SaveAppError(plan.reason, plan.name, plan.error);
  }
  const missing = plan.create[0];
  if (missing !== undefined) {
    throw new SaveAppError('notFolder', missing, `${missing} does not exist.`);
  }
}

/** A symbolic link at the target is never replaced or followed. */
async function checkTarget(saved: string): Promise<void> {
  if (await isLink(saved)) {
    throw new SaveAppError('link', saved, `${saved} is a symbolic link. Nothing was saved.`);
  }
}

function tempName(dir: string, name: string, kind: string): string {
  return path.join(dir, `.${name}.aitoolbelt-${kind}-${randomBytes(6).toString('hex')}`);
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.lstat(file);
    return true;
  } catch {
    return false;
  }
}

/** Writes the files below a new folder. Every path is checked before anything is written. */
async function writeFiles(folder: string, files: readonly AppFile[]): Promise<void> {
  const targets = files.map((file) => {
    const target = path.resolve(folder, ...file.path.split('/'));
    if (!target.startsWith(folder + path.sep)) {
      throw new SaveAppError(
        'badPath',
        file.path,
        `The app has a path outside of its folder: ${JSON.stringify(file.path)}`,
      );
    }
    return target;
  });
  await fs.mkdir(folder);
  for (const [index, file] of files.entries()) {
    const target = targets[index] ?? folder;
    await fs.mkdir(path.dirname(target), { recursive: true });
    // "wx": never write through a file that is there already.
    await fs.writeFile(target, file.bytes, { flag: 'wx' });
  }
}

export interface SavedApp {
  /** The saved folder or .ai-app file. */
  path: string;
  /** The files that were really written (approve these). */
  files: AppFile[];
  /** True when a minimal package.json was added to an .ai-app file. */
  addedPackageJson: boolean;
}

/**
 * Saves the app. node_modules is never written. An existing target is replaced only with
 * `replace: true` (after the user chose Replace); else AppExistsError. No folder from
 * `target.root` down to `target.dir` and not the target itself may be a symbolic link: this is
 * checked before the write and again right before the old app is moved away. The app is written
 * to a temp name first. A replace moves the old app to a temp name, moves the new one in, and
 * removes the old one only then: on a failure the old app is moved back.
 * `hooks` are for tests.
 */
export async function saveApp(
  files: readonly AppFile[],
  target: SaveTarget,
  options: { replace?: boolean } = {},
  hooks: SaveAppHooks = {},
): Promise<SavedApp> {
  checkName(target.name);
  const dir = path.resolve(target.dir);
  const root = path.resolve(target.root);
  const saved = saveTargetPath({ ...target, dir });
  await checkChain(root, dir);
  await checkTarget(saved);
  if (options.replace !== true && (await exists(saved))) {
    throw new AppExistsError(saved);
  }
  const toSave = filesToSave(files, target.form, target.name);
  const temp = tempName(dir, target.name, 'new');
  try {
    if (target.form === 'aiApp') {
      await fs.writeFile(temp, writeAiApp(toSave.files), { flag: 'wx' });
    } else {
      await writeFiles(temp, toSave.files);
    }
    await hooks.beforeCommit?.();
    // The folders can change while the files are written: check again right before the commit.
    await checkChain(root, dir);
    await checkTarget(saved);
    if (await exists(saved)) {
      if (options.replace !== true) {
        throw new AppExistsError(saved);
      }
      await replaceWith(saved, temp, tempName(dir, target.name, 'old'), hooks);
    } else {
      await fs.rename(temp, saved);
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
  return { path: saved, files: toSave.files, addedPackageJson: toSave.addedPackageJson };
}

/** Old app away, new app in, old app removed. On a failure the old app comes back. */
async function replaceWith(
  saved: string,
  temp: string,
  old: string,
  hooks: SaveAppHooks,
): Promise<void> {
  await fs.rename(saved, old);
  try {
    await hooks.afterMoveOld?.();
    await fs.rename(temp, saved);
  } catch (error) {
    const restored = await fs.rename(old, saved).then(
      () => true,
      () => false,
    );
    if (!restored) {
      // The old app is still there, under a hidden name: the user must be able to find it.
      throw new SaveAppError(
        'restoreFailed',
        old,
        `The app could not be replaced, and the old app could not be moved back. The old app is at ${old}.`,
        { cause: error },
      );
    }
    throw error;
  }
  await fs.rm(old, { recursive: true, force: true }).catch(() => undefined);
}
