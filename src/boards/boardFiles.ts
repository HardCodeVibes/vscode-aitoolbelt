// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Finds boards and the files that they link to, and checks where they really are (see agentFiles.ts).
// Errors never have a path of the host: agents read them.

import * as path from 'node:path';

import * as vscode from 'vscode';

import { entryNameProblem } from '../archives/safePaths';
import type { Parsed } from '../bridge/checks';
import { CONTAINER_WORKSPACE, isInsideFolder } from '../bridge/tools';
import {
  type AgentFileKind,
  findAgentFiles,
  isReallyInside,
  resolveAgentFile,
} from '../environment/agentFiles';
import { findEnvironmentFolders } from '../environment/detection';
import { sharedFiles } from '../openTabs/sharedFiles';
import {
  ensureEnvironmentFolder,
  fileKey,
  isOnDisk,
  statType,
  writeNewFile,
} from '../utils/folders';
import { linkKind } from './linkKind';
import { cleanFileName, freeName, relativeLink } from './links';
import { BOARD_EXTENSION, LIMITS } from './types';

export { isReallyInside, MAX_DEPTH, MAX_FOLDERS } from '../environment/agentFiles';
export { exists, fileKey, writeNewFile } from '../utils/folders';

export const BOARDS_FOLDER = ['workspace', '.aitools', 'boards'] as const;
const [WORKSPACE, , BOARDS] = BOARDS_FOLDER;

/** The boards below .aitools. */
export const BOARD_FILES: AgentFileKind = {
  extension: BOARD_EXTENSION,
  firstFolder: BOARDS,
  maxFiles: LIMITS.boards,
  noun: 'Boards',
};

export function isBoardFile(name: string): boolean {
  return name.toLowerCase().endsWith(BOARD_EXTENSION);
}

/** All boards below .aitools, at most LIMITS.boards. Follows no links. */
export function findBoards(
  environment: vscode.Uri,
): Promise<{ uri: vscode.Uri; containerPath: string }[]> {
  return findAgentFiles(environment, BOARD_FILES);
}

/** Boards of .aitools, then the shared ones. "isTab": only there because of its tab. */
export async function findAgentBoards(
  environment: vscode.Uri,
): Promise<{ uri: vscode.Uri; containerPath: string; isTab: boolean }[]> {
  const boards = (await findBoards(environment)).map((board) => ({ ...board, isTab: false }));
  const shared = sharedFiles();
  // Not the text of the URI: one file can have more than one.
  const known = new Set(await Promise.all(boards.map(({ uri }) => fileKey(uri))));
  for (const { uri } of (await shared?.files('board')) ?? []) {
    const key = await fileKey(uri);
    const containerPath = known.has(key) ? undefined : await shared?.addressOf(environment, uri);
    if (containerPath !== undefined) {
      known.add(key);
      boards.push({ uri, containerPath, isTab: true });
    }
  }
  return boards;
}

/**
 * The file of a board that an agent names: below .aitools (see resolveAgentFile), or open as a tab.
 * A new board can only be below .aitools.
 */
export async function resolveBoard(
  environment: vscode.Uri,
  containerPath: string,
  mayBeNew: boolean,
): Promise<Parsed<vscode.Uri>> {
  const file = await resolveAgentFile(environment, containerPath, BOARD_FILES, mayBeNew);
  if (file.ok || mayBeNew) {
    return file;
  }
  return (await sharedFiles()?.resolve(environment, containerPath, 'board', true)) ?? file;
}

/** Where a board is, and how far its links may lead: they stay inside of "root". */
export interface BoardPlace {
  root: vscode.Uri;
  /** Only for boards in the workspace folder of a coding environment. */
  environment?: vscode.WorkspaceFolder;
  /** Only for boards below .aitools, which agents can use without a tab. */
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

/** The environments of the window whose agents can use the board, with the path that they use. */
export async function agentPlacesOfBoard(
  uri: vscode.Uri,
): Promise<{ folder: vscode.WorkspaceFolder; path: string }[]> {
  const place = await placeOfBoard(uri);
  if (place?.environment && place.containerPath !== undefined) {
    return [{ folder: place.environment, path: place.containerPath }];
  }
  const places: { folder: vscode.WorkspaceFolder; path: string }[] = [];
  for (const folder of await findEnvironmentFolders()) {
    const address = await sharedFiles()?.addressOf(folder.uri, uri);
    if (address !== undefined) {
      places.push({ folder, path: address });
    }
  }
  return places;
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
  const type = (await statType(uri)) ?? vscode.FileType.Unknown;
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
