// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as path from 'node:path';

import * as vscode from 'vscode';

import { entryNameProblem } from '../archives/safePaths';
import { hasHiddenCharacters } from '../bridge/checks';
import { BOARDS_FOLDER, exists, findBoards, isBoardFile } from '../boards/boardFiles';
import type { BoardService } from '../boards/boardService';
import { readBoard } from '../boards/format';
import { BOARD_EXTENSION, BOARD_VIEW_TYPE, LIMITS } from '../boards/types';
import { userText } from '../boards/userText';
import { findEnvironmentFolders, pickEnvironmentFolder } from '../environment/detection';
import { activeFileUri } from './promptCommands';

export const CREATE_BOARD_COMMAND_ID = 'aitoolbelt.createBoard';
export const OPEN_BOARD_COMMAND_ID = 'aitoolbelt.openBoard';
export const OPEN_BOARD_AS_JSON_COMMAND_ID = 'aitoolbelt.openBoardAsJson';

const MAX_NAME_LENGTH = 60;
const MAX_ATTEMPTS = 100;
/** Letters that are no letter with an accent in Unicode. */
const PLAIN: Readonly<Record<string, string>> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ł: 'l',
  đ: 'd',
};

const trimDashes = (name: string): string => name.replace(/^-+|-+$/g, '');

/** The name of the file of a new board, without the ending: from the title. */
export function boardFileName(title: string): string {
  const plain = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[ßæœøłđ]/g, (letter) => PLAIN[letter] ?? letter)
    .replace(/[^a-z0-9]+/g, '-');
  const name = trimDashes(trimDashes(plain).slice(0, MAX_NAME_LENGTH)) || 'board';
  // Windows reserves names like "con".
  return entryNameProblem(name, 'win32') === undefined ? name : `${name}-board`;
}

function titleProblem(title: string): string | undefined {
  return title.trim() === '' || title.length > LIMITS.title || hasHiddenCharacters(title)
    ? vscode.l10n.t('Enter a title with 1 to {0} characters.', LIMITS.title)
    : undefined;
}

/** Where a new board goes. Without a coding environment, the user picks the folder. */
async function pickBoardFolder(): Promise<vscode.Uri | undefined> {
  if ((await findEnvironmentFolders()).length > 0) {
    const environment = await pickEnvironmentFolder();
    return environment && vscode.Uri.joinPath(environment.uri, ...BOARDS_FOLDER);
  }
  const defaultUri = vscode.workspace.workspaceFolders?.[0]?.uri;
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    title: vscode.l10n.t('Create Board'),
    openLabel: vscode.l10n.t('Create Board Here'),
    ...(defaultUri ? { defaultUri } : {}),
  });
  return picked?.[0];
}

/** Writes a new board with a free name. An existing file is never replaced. */
async function writeBoardFile(
  service: BoardService,
  folder: vscode.Uri,
  title: string,
): Promise<vscode.Uri> {
  const base = boardFileName(title);
  for (let number = 1; number <= MAX_ATTEMPTS; number++) {
    const ending = number === 1 ? '' : `-${number}`;
    const name = trimDashes(base.slice(0, MAX_NAME_LENGTH - ending.length)) + ending;
    const uri = vscode.Uri.joinPath(folder, name + BOARD_EXTENSION);
    if (await exists(uri)) {
      continue;
    }
    // No operations, so no card gets the name of the actor.
    const result = await service.create(uri, title, [], {
      kind: 'user',
      name: 'User',
    });
    if (result.ok) {
      return uri;
    }
    if (!(await exists(uri))) {
      throw new Error(userText(result));
    }
  }
  throw new Error(vscode.l10n.t('There are too many boards with this name. Use another title.'));
}

export async function createBoard(service: BoardService): Promise<void> {
  const folder = await pickBoardFolder();
  if (!folder) {
    return;
  }
  const title = await vscode.window.showInputBox({
    title: vscode.l10n.t('Create Board'),
    prompt: vscode.l10n.t('Title of the new board'),
    validateInput: titleProblem,
  });
  if (title === undefined || titleProblem(title) !== undefined) {
    return;
  }
  const uri = await writeBoardFile(service, folder, title.trim());
  await vscode.commands.executeCommand('vscode.openWith', uri, BOARD_VIEW_TYPE);
}

/** The title of a board for the list, or the file name when it cannot be read. */
async function titleOf(uri: vscode.Uri): Promise<string> {
  try {
    if ((await vscode.workspace.fs.stat(uri)).size <= LIMITS.fileBytes) {
      const read = readBoard(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));
      if (read.ok && read.board.title) {
        return read.board.title;
      }
    }
  } catch {
    // Deleted in the meantime, or no rights.
  }
  return path.posix.basename(uri.path);
}

type BoardItem = vscode.QuickPickItem & { uri: vscode.Uri };

async function boardItems(): Promise<BoardItem[]> {
  const items: BoardItem[] = [];
  for (const environment of await findEnvironmentFolders()) {
    // One after the other: a board can be 5 MB.
    for (const { uri, containerPath } of await findBoards(environment.uri)) {
      items.push({
        label: await titleOf(uri),
        description: path.posix.dirname(containerPath),
        detail: environment.name,
        uri,
      });
    }
  }
  return items;
}

/** The editor title menu gives the file as argument. Else the user picks a board. */
export async function openBoard(service: BoardService, argument?: unknown): Promise<void> {
  if (argument instanceof vscode.Uri && isBoardFile(argument.path)) {
    await openAs(argument, BOARD_VIEW_TYPE);
    return;
  }
  const items = await boardItems();
  if (items.length === 0) {
    const create = vscode.l10n.t('Create Board');
    const answer = await vscode.window.showInformationMessage(
      vscode.l10n.t('No board found in the ".aitools" folder of a coding environment.'),
      create,
    );
    if (answer === create) {
      await createBoard(service);
    }
    return;
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Open Board'),
    placeHolder: vscode.l10n.t('Pick a board'),
    matchOnDescription: true,
  });
  if (picked) {
    await vscode.commands.executeCommand('vscode.openWith', picked.uri, BOARD_VIEW_TYPE);
  }
}

async function openAs(uri: vscode.Uri, viewType: string): Promise<void> {
  await vscode.commands.executeCommand(
    'vscode.openWith',
    uri,
    viewType,
    vscode.window.tabGroups.activeTabGroup.viewColumn,
  );
}

/** The editor title menu gives the file as argument. Else the active tab is used. */
export async function openBoardAsJson(argument?: unknown): Promise<void> {
  const uri = argument instanceof vscode.Uri ? argument : activeFileUri();
  if (!uri || !isBoardFile(uri.path)) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Open an .ai-board file first, then run the command again.'),
    );
    return;
  }
  await openAs(uri, 'default');
}
