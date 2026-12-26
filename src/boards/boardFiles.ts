// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds boards and the files that they link to, and checks where they really are. The containers of
// the agents can write below "workspace", so each path there can become a symbolic link at any time.
//
// node:fs only for realpath (CLAUDE.md, section 9). Errors never have a path of the host: agents
// read them.

import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

import { entryNameProblem } from '../archives/safePaths';
import { type Parsed, hasHiddenCharacters } from '../bridge/checks';
import { BRIDGE_FOLDER } from '../bridge/protocol';
import { CONTAINER_WORKSPACE, isInsideFolder, toWorkspaceParts } from '../bridge/tools';
import { findEnvironmentFolders } from '../environment/detection';
import { ensureEnvironmentFolder } from '../utils/folders';
import { linkKind } from './linkKind';
import { cleanFileName, freeName, relativeLink } from './links';
import { AITOOLS_CONTAINER_FOLDER, BOARD_EXTENSION, LIMITS, MAX_PATH_LENGTH } from './types';

export const BOARDS_FOLDER = ['workspace', '.aitools', 'boards'] as const;
const [WORKSPACE, AITOOLS, BOARDS] = BOARDS_FOLDER;

/** Limits of the search for boards: a huge folder must not block. .aitools has the depth 0. */
export const MAX_DEPTH = 8;
export const MAX_FOLDERS = 1000;

/** Directly below .aitools. It holds the token of the bridge. */
const BRIDGE = BRIDGE_FOLDER[2];
/** On every level. */
const SKIPPED_FOLDERS: readonly string[] = ['node_modules', '.git'];

/** Real files, see openFile.ts. realpath can check only them. */
export function isOnDisk(uri: vscode.Uri): boolean {
  return ['file', 'vscode-remote'].includes(uri.scheme);
}

export function isBoardFile(name: string): boolean {
  return name.toLowerCase().endsWith(BOARD_EXTENSION);
}

async function typeOf(uri: vscode.Uri): Promise<vscode.FileType | undefined> {
  try {
    return (await vscode.workspace.fs.stat(uri)).type;
  } catch {
    return undefined;
  }
}

/** Also true for a link without a target. */
export async function exists(uri: vscode.Uri): Promise<boolean> {
  return (await typeOf(uri)) !== undefined;
}

/** Is a path below .aitools in a folder that never holds boards? Some systems ignore the case. */
function isInSkippedFolder(parts: readonly string[]): boolean {
  const names = parts.map((part) => part.toLowerCase());
  return names[0] === BRIDGE || names.some((name) => SKIPPED_FOLDERS.includes(name));
}

/** The real path of the file, or of the nearest folder above it that exists. */
async function nearestRealPath(file: string): Promise<string> {
  for (let current = file; ; current = path.dirname(current)) {
    try {
      return await realpath(current);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || current === path.dirname(current)) {
        throw error;
      }
    }
  }
}

/** Is the file really inside the folder? If it is missing, the nearest folder above it counts. */
export async function isReallyInside(folder: vscode.Uri, uri: vscode.Uri): Promise<boolean> {
  try {
    const [root, target] = await Promise.all([
      realpath(folder.fsPath),
      nearestRealPath(uri.fsPath),
    ]);
    return isInsideFolder(root, target);
  } catch {
    return false;
  }
}

/** The same text for the same file, no matter how its path is written. */
export async function fileKey(uri: vscode.Uri): Promise<string> {
  if (!isOnDisk(uri)) {
    return uri.toString();
  }
  try {
    return await realpath(uri.fsPath);
  } catch {
    const folder = path.dirname(uri.fsPath);
    const real = await realpath(folder).catch(() => folder);
    return path.join(real, path.basename(uri.fsPath));
  }
}

/** The parts of the container path of a board below /workspace, or why it cannot be a board. */
function boardParts(containerPath: string): Parsed<string[]> {
  // First, because the other errors repeat the path.
  if (containerPath.length > MAX_PATH_LENGTH || hasHiddenCharacters(containerPath)) {
    return {
      ok: false,
      error: `The path has more than ${MAX_PATH_LENGTH} characters or an invisible character.`,
    };
  }
  const mapped = toWorkspaceParts(containerPath);
  if (!mapped.ok) {
    return mapped;
  }
  const { parts } = mapped;
  const [first, ...below] = parts;
  if (
    first !== AITOOLS ||
    below.length === 0 ||
    !isBoardFile(containerPath) ||
    entryNameProblem(parts.join('/'), process.platform) !== undefined
  ) {
    return {
      ok: false,
      error: `"${containerPath}" is not a ${BOARD_EXTENSION} file below ${AITOOLS_CONTAINER_FOLDER}.`,
    };
  }
  return isInSkippedFolder(below)
    ? { ok: false, error: `"${containerPath}" is in a folder that never holds boards.` }
    : { ok: true, value: parts };
}

/** All boards that agents can have, at most LIMITS.boards. Follows no links. */
export async function findBoards(
  environment: vscode.Uri,
): Promise<{ uri: vscode.Uri; containerPath: string }[]> {
  const root = vscode.Uri.joinPath(environment, WORKSPACE, AITOOLS);
  const boards: { uri: vscode.Uri; containerPath: string }[] = [];
  // Links have one more bit, so they are never equal to these types.
  if ((await typeOf(root)) !== vscode.FileType.Directory) {
    return boards;
  }
  const folders: string[][] = [[]];
  for (const parts of folders) {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, ...parts));
    } catch {
      continue; // No rights, or deleted in the meantime.
    }
    // New boards are in "boards". It comes first, so the limits do not hide them.
    const rank = (name: string): string => (parts.length === 0 && name === BOARDS ? '' : name);
    for (const [name, type] of entries.sort(([a], [b]) => (rank(a) < rank(b) ? -1 : 1))) {
      const below = [...parts, name];
      if (type === vscode.FileType.Directory) {
        const isUseful = below.length <= MAX_DEPTH && !isInSkippedFolder(below);
        if (isUseful && folders.length < MAX_FOLDERS) {
          folders.push(below);
        }
      } else if (type === vscode.FileType.File && isBoardFile(name)) {
        const containerPath = [AITOOLS_CONTAINER_FOLDER, ...below].join('/');
        if (boardParts(containerPath).ok) {
          boards.push({ uri: vscode.Uri.joinPath(root, ...below), containerPath });
        }
        if (boards.length >= LIMITS.boards) {
          return boards;
        }
      }
    }
  }
  return boards;
}

/**
 * The file of a board that an agent names. No part of the path may be a symbolic link, and the real
 * path must be below .aitools. With "mayBeNew" the file and its folders can be missing.
 */
export async function resolveBoard(
  environment: vscode.Uri,
  containerPath: string,
  mayBeNew: boolean,
): Promise<Parsed<vscode.Uri>> {
  const checked = boardParts(containerPath);
  if (!checked.ok) {
    return checked;
  }
  const fail = (text: string): Parsed<vscode.Uri> => ({
    ok: false,
    error: `${containerPath} ${text}`,
  });
  const parts = checked.value;
  const outside = `points to a place outside ${AITOOLS_CONTAINER_FOLDER}.`;
  if (!isOnDisk(environment)) {
    return fail('is not on a disk that this window can check.');
  }
  let current = vscode.Uri.joinPath(environment, WORKSPACE);
  for (const [index, part] of parts.entries()) {
    current = vscode.Uri.joinPath(current, part);
    const type = await typeOf(current);
    if (type === undefined) {
      if (!mayBeNew || index === 0) {
        return fail('does not exist.');
      }
      break;
    }
    if ((type & vscode.FileType.SymbolicLink) !== 0) {
      return fail('is a symbolic link or is behind one. Boards cannot use links.');
    }
    const isLast = index === parts.length - 1;
    if (type !== (isLast ? vscode.FileType.File : vscode.FileType.Directory)) {
      return fail(isLast ? 'is not a file.' : 'does not exist.');
    }
  }
  const uri = vscode.Uri.joinPath(environment, WORKSPACE, ...parts);
  try {
    const [root, target] = await Promise.all([
      realpath(vscode.Uri.joinPath(environment, WORKSPACE, AITOOLS).fsPath),
      nearestRealPath(uri.fsPath),
    ]);
    // The real name of a folder can be another one, for example with short names of Windows.
    const real = path.relative(root, target).split(path.sep);
    return isInsideFolder(root, target) && !isInSkippedFolder(real)
      ? { ok: true, value: uri }
      : fail(outside);
  } catch {
    return fail(outside);
  }
}

/** Where a board is, and how far its links may lead: they stay inside of "root". */
export interface BoardPlace {
  root: vscode.Uri;
  /** Only for boards in the workspace folder of a coding environment. */
  environment?: vscode.WorkspaceFolder;
  /** Only for boards that agents can use. */
  containerPath?: string;
}

/** Undefined: the board is in no folder of this window. */
export async function placeOfBoard(uri: vscode.Uri): Promise<BoardPlace | undefined> {
  if (!isOnDisk(uri)) {
    return undefined;
  }
  // First the environment: a folder inside of it can be a folder of the window too. One environment
  // can be in the workspace of another one: the innermost one has the board.
  const [environment] = (await findEnvironmentFolders())
    .filter((folder) =>
      isInsideFolder(vscode.Uri.joinPath(folder.uri, WORKSPACE).fsPath, uri.fsPath),
    )
    .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length);
  if (!environment) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder && { root: folder.uri };
  }
  const root = vscode.Uri.joinPath(environment.uri, WORKSPACE);
  const below = path.relative(root.fsPath, uri.fsPath).split(path.sep).join('/');
  const containerPath = `${CONTAINER_WORKSPACE}/${below}`;
  const board = await resolveBoard(environment.uri, containerPath, true);
  return { root, environment, ...(board.ok ? { containerPath } : {}) };
}

/** The file of a link in a board, with "folders" also a folder. The errors are for the user. */
export async function resolveLink(
  board: vscode.Uri,
  href: string,
  folders = false,
): Promise<Parsed<vscode.Uri>> {
  const link = linkKind(href);
  if (link.kind !== 'file') {
    return { ok: false, error: vscode.l10n.t('The link does not lead to a file.') };
  }
  const outside = {
    ok: false,
    error: vscode.l10n.t('The link leads out of the folder that this board can use.'),
  } as const;
  const missing = {
    ok: false,
    error: vscode.l10n.t('The file of the link does not exist.'),
  } as const;
  const names = link.path.split('/').filter((name) => !['', '.', '..'].includes(name));
  const place = await placeOfBoard(board);
  const uri = vscode.Uri.joinPath(board, '..', ...link.path.split('/'));
  // This check comes first: the answer must not tell if a file outside exists.
  if (
    !place ||
    !isInsideFolder(place.root.fsPath, uri.fsPath) ||
    (names.length > 0 && entryNameProblem(names.join('/'), process.platform) !== undefined) ||
    !(await isReallyInside(place.root, uri))
  ) {
    return outside;
  }
  const type = (await typeOf(uri)) ?? vscode.FileType.Unknown;
  const wanted = vscode.FileType.File | (folders ? vscode.FileType.Directory : 0);
  return (type & wanted) === 0 ? missing : { ok: true, value: uri };
}

/** From the first bytes: the ending can lie. No SVG, because it can hold scripts and addresses. */
export function imageType(bytes: Uint8Array): string | undefined {
  const start = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (start.startsWith('\x89PNG\r\n\x1a\n')) {
    return 'image/png';
  }
  if (start.startsWith('\xff\xd8\xff')) {
    return 'image/jpeg';
  }
  if (/^GIF8[79]a/.test(start)) {
    return 'image/gif';
  }
  return /^RIFF[^]{4}WEBP$/.test(start) ? 'image/webp' : undefined;
}

/**
 * Writes a new file. False: a file with this name is there, and it stays as it is. First the
 * content gets another name, so nobody sees half a file. VS Code looks for the target first and
 * renames then, so the caller must not run two of these for one target at the same time.
 */
export async function writeNewFile(
  folder: vscode.Uri,
  name: string,
  content: Uint8Array,
): Promise<boolean> {
  const target = vscode.Uri.joinPath(folder, name);
  if (await exists(target)) {
    return false;
  }
  const temporary = vscode.Uri.joinPath(folder, `.${randomUUID()}.tmp`);
  try {
    await vscode.workspace.fs.writeFile(temporary, content);
    await vscode.workspace.fs.rename(temporary, target, { overwrite: false });
    return true;
  } catch (error) {
    await vscode.workspace.fs.delete(temporary).then(undefined, () => undefined);
    if (await exists(target)) {
      return false;
    }
    throw error;
  }
}

const MAX_ATTEMPTS = 100;
let lastCopy: Promise<unknown> = Promise.resolve();

/**
 * Writes a file into "<board name>.files" next to the board and returns the link to it. The errors
 * are for the user. The copies run one after the other, so two of them never get the same name.
 */
export function copyNextToBoard(
  board: vscode.Uri,
  name: string,
  content: Uint8Array,
): Promise<string> {
  const copy = lastCopy.then(() => copyFile(board, name, content));
  lastCopy = copy.catch(() => undefined);
  return copy;
}

async function copyFile(board: vscode.Uri, name: string, content: Uint8Array): Promise<string> {
  const failed = new Error(vscode.l10n.t('The file could not be copied next to the board.'));
  const parent = vscode.Uri.joinPath(board, '..');
  const filesName = path.basename(board.fsPath).slice(0, -BOARD_EXTENSION.length) + '.files';
  const place = await placeOfBoard(board);
  if (
    !vscode.workspace.isTrusted ||
    !isOnDisk(board) ||
    // Without a place, the board could not use the link to the copy.
    !place ||
    !(await isReallyInside(place.root, parent))
  ) {
    throw failed;
  }
  try {
    // Refuses a link: it could lead anywhere.
    const folder = await ensureEnvironmentFolder(parent, [filesName]);
    const taken = new Set(
      (await vscode.workspace.fs.readDirectory(folder)).map(([other]) => other.toLowerCase()),
    );
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const free = freeName(cleanFileName(name), (other) => taken.has(other.toLowerCase()));
      if (await writeNewFile(folder, free, content)) {
        return relativeLink(board.fsPath, vscode.Uri.joinPath(folder, free).fsPath);
      }
      taken.add(free.toLowerCase());
    }
  } catch {
    // The text of the error has a path of the host.
  }
  throw failed;
}
