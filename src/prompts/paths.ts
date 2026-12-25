// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { CONTAINER_WORKSPACE, isInsideFolder } from '../bridge/tools';

/**
 * Turns the path argument of a placeholder into a host path. "/workspace" means the workspace
 * folder of the environment; other absolute paths stay; relative paths start at the prompt folder.
 */
export function resolveArgumentPath(
  argument: string,
  promptDir: string,
  workspaceDir: string,
  pathApi: typeof path = path,
): string {
  if (argument === CONTAINER_WORKSPACE || argument.startsWith(`${CONTAINER_WORKSPACE}/`)) {
    const rest = argument
      .slice(CONTAINER_WORKSPACE.length)
      .split('/')
      .filter((p) => p !== '');
    return pathApi.normalize(pathApi.join(workspaceDir, ...rest));
  }
  if (pathApi.isAbsolute(argument)) {
    return pathApi.normalize(argument);
  }
  return pathApi.resolve(promptDir, argument);
}

/** Container path ("/workspace/...", always with "/") of a host path, or undefined if outside. */
export function toContainerPath(
  hostPath: string,
  workspaceDir: string,
  pathApi: typeof path = path,
): string | undefined {
  if (!isInsideFolder(workspaceDir, hostPath, pathApi)) {
    return undefined;
  }
  const relative = pathApi.relative(workspaceDir, hostPath);
  if (relative === '') {
    return CONTAINER_WORKSPACE;
  }
  return `${CONTAINER_WORKSPACE}/${relative.split(pathApi.sep).join('/')}`;
}

export type InsideCheck =
  { status: 'inside'; realPath: string } | { status: 'outside' } | { status: 'missing' };

/**
 * Like `checkInside`, but also returns the real path of `target` when it is inside. Read
 * this path (not `target`), so a symbolic link that changes after the check is not followed.
 */
export async function resolveInside(
  root: string,
  target: string,
  realpathFn: (p: string) => Promise<string> = realpath,
  pathApi: typeof path = path,
): Promise<InsideCheck> {
  try {
    const [realRoot, realTarget] = await Promise.all([realpathFn(root), realpathFn(target)]);
    return isInsideFolder(realRoot, realTarget, pathApi)
      ? { status: 'inside', realPath: realTarget }
      : { status: 'outside' };
  } catch {
    return { status: 'missing' };
  }
}

/**
 * Checks after resolving symbolic links if `target` is inside `root`. "missing" when one of
 * them does not exist. The default realpath runs on the machine of the files (see openFile.ts).
 */
export async function checkInside(
  root: string,
  target: string,
  realpathFn: (p: string) => Promise<string> = realpath,
  pathApi: typeof path = path,
): Promise<'inside' | 'outside' | 'missing'> {
  return (await resolveInside(root, target, realpathFn, pathApi)).status;
}

/** A path that was a real path at the check is no longer one (a part became a link). */
export class PathChangedError extends Error {
  constructor(readonly path: string) {
    super(`The path changed while it was read: ${path}`);
    this.name = 'PathChangedError';
  }
}

/**
 * Reads `realPath` (from `resolveInside`) and then checks that it is still a real path. An
 * agent in the container can replace a folder of the path with a symbolic link between the
 * check and the read: then the result is not used.
 */
export async function readRealPath<T>(
  realPath: string,
  read: (p: string) => Promise<T>,
  realpathFn: (p: string) => Promise<string> = realpath,
): Promise<T> {
  const result = await read(realPath);
  let after: string;
  try {
    after = await realpathFn(realPath);
  } catch {
    throw new PathChangedError(realPath);
  }
  if (after !== realPath) {
    throw new PathChangedError(realPath);
  }
  return result;
}
