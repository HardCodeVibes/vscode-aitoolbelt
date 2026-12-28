// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Argument checks of the board tools. Pure. Errors name the field, so the agent can correct it. */

import { type Parsed, hasHiddenCharacters } from '../bridge/checks';
import { AITOOLS_CONTAINER_FOLDER, MAX_PATH_LENGTH } from '../environment/agentPaths';
import { parseTabAddress, toTabAddress } from '../openTabs/address';
import {
  ArgumentError,
  choice,
  flag,
  line,
  list,
  parsed,
  parseOperation,
  readObject,
  wholeNumber,
} from './operationArgs';
import {
  BOARD_EXTENSION,
  CARD_PRIORITIES,
  CARD_STATUSES,
  CARD_TYPES,
  LIMITS,
  type BoardOperation,
  type CardPriority,
  type CardStatus,
  type CardType,
} from './types';

export const MAX_CARD_IDS = 10;
export const MAX_FILTER_TEXT = 200;
/** Agents can use the boards below this folder without an open tab. New boards are only here. */
export const BOARD_ROOT = `${AITOOLS_CONTAINER_FOLDER}/`;
const WORKSPACE_ROOT = '/workspace/';

export interface GetBoardArgs {
  path: string;
  status?: CardStatus[];
  type?: CardType[];
  priority?: CardPriority[];
  parent?: number;
  text?: string;
  ready?: boolean;
  cursor?: string;
  descriptionOffset?: number;
}

export interface GetCardsArgs {
  path: string;
  ids: number[];
  descriptionOffset?: number;
  allComments?: boolean;
  commentsBefore?: number;
}

export interface UpdateBoardArgs {
  path: string;
  create?: boolean;
  operations: BoardOperation[];
}

/** Only the form of the path. The file is checked on the disk later. */
function readPath(value: unknown, isNew = false): string {
  const isPlace = (path: string): boolean =>
    isNew
      ? path.startsWith(BOARD_ROOT)
      : path.startsWith(WORKSPACE_ROOT) || parseTabAddress(path) !== undefined;
  if (
    typeof value !== 'string' ||
    value.length > MAX_PATH_LENGTH ||
    !isPlace(value) ||
    !value.toLowerCase().endsWith(BOARD_EXTENSION) ||
    hasHiddenCharacters(value)
  ) {
    const example = `"${BOARD_ROOT}boards/web-shop.ai-board"`;
    throw new ArgumentError(
      isNew
        ? `path must be the absolute path of a ${BOARD_EXTENSION} file below ${BOARD_ROOT}, for example ${example}.`
        : `path must be the path of a ${BOARD_EXTENSION} file as vscode_list_boards shows it, for example ${example} or "${toTabAddress('a1b2c3d4', 'web-shop.ai-board')}".`,
    );
  }
  return value;
}

/** The field as an object to spread, or nothing if it is missing. */
export function optional<K extends string, T>(
  a: Record<string, unknown>,
  key: K,
  check: (value: unknown, where: string) => T,
): Partial<Record<K, T>> {
  return a[key] === undefined ? {} : ({ [key]: check(a[key], key) } as Record<K, T>);
}

export function parseListBoardsArgs(args: unknown): Parsed<Record<string, never>> {
  return parsed(() => {
    readObject(args, 'The arguments', []);
    return {};
  });
}

function readCursor(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9]\d{0,15}$/.test(value)) {
    throw new ArgumentError(
      'cursor must be the text of the line "More cards" of the last answer, for example "57".',
    );
  }
  return value;
}

export function parseGetBoardArgs(args: unknown): Parsed<GetBoardArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', [
      'path',
      'status',
      'type',
      'priority',
      'parent',
      'text',
      'ready',
      'cursor',
      'descriptionOffset',
    ]);
    if (a['descriptionOffset'] !== undefined && a['cursor'] !== undefined) {
      throw new ArgumentError('Use descriptionOffset without cursor: it is for the first page.');
    }
    return {
      path: readPath(a['path']),
      ...optional(a, 'status', list(1, CARD_STATUSES.length, choice(CARD_STATUSES))),
      ...optional(a, 'type', list(1, CARD_TYPES.length, choice(CARD_TYPES))),
      ...optional(a, 'priority', list(1, CARD_PRIORITIES.length, choice(CARD_PRIORITIES))),
      ...optional(a, 'parent', wholeNumber(1)),
      ...optional(a, 'text', line(1, MAX_FILTER_TEXT)),
      ...optional(a, 'ready', flag),
      ...optional(a, 'cursor', readCursor),
      ...optional(a, 'descriptionOffset', wholeNumber(0)),
    };
  });
}

export function parseGetCardsArgs(args: unknown): Parsed<GetCardsArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', [
      'path',
      'ids',
      'descriptionOffset',
      'allComments',
      'commentsBefore',
    ]);
    const path = readPath(a['path']);
    const ids = [...new Set(list(1, MAX_CARD_IDS, wholeNumber(1))(a['ids'], 'ids'))];
    if (a['descriptionOffset'] !== undefined && ids.length !== 1) {
      throw new ArgumentError('With descriptionOffset, ids must have exactly one id.');
    }
    const value: GetCardsArgs = {
      path,
      ids,
      ...optional(a, 'descriptionOffset', wholeNumber(0)),
      ...optional(a, 'allComments', flag),
      ...optional(a, 'commentsBefore', wholeNumber(1)),
    };
    if (value.commentsBefore !== undefined) {
      if (ids.length !== 1) {
        throw new ArgumentError('With commentsBefore, ids must have exactly one id.');
      }
      if (value.allComments === true || value.descriptionOffset !== undefined) {
        throw new ArgumentError('Use commentsBefore without allComments and descriptionOffset.');
      }
    }
    return value;
  });
}

export function parseUpdateBoardArgs(args: unknown): Parsed<UpdateBoardArgs> {
  return parsed(() => {
    const a = readObject(args, 'The arguments', ['path', 'create', 'operations']);
    const path = readPath(a['path'], a['create'] === true);
    const create = optional(a, 'create', flag);
    const operations = list(1, LIMITS.operations, (value, where) => {
      // A new board has no revision yet: its "board" operation is checked without one.
      const isNewHead =
        create.create === true && (value as { op?: unknown } | null)?.op === 'board';
      const operation = parseOperation(value, where, isNewHead ? 'user' : 'agent');
      if (!operation.ok) {
        throw new ArgumentError(operation.error);
      }
      return operation.value;
    })(a['operations'], 'operations');
    return { path, ...create, operations };
  });
}
