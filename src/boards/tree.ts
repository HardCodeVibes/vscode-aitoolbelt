// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The cards of a board as a tree: parents, children, the rows of the board and the result of a
 * drop. The WebView uses it in the browser: no node modules and no vscode import.
 */

import {
  CARD_STATUSES,
  type Board,
  type Card,
  type CardPriority,
  type CardStatus,
  type CardType,
  type MoveOperation,
} from './types';

export interface BoardFilter {
  text: string;
  types: CardType[];
  priorities: CardPriority[];
  blocked: boolean;
}

export interface BoardRow {
  epic?: Card;
  /** Only the cards that match the filter. */
  cells: Record<CardStatus, Card[]>;
  /** All cards of the row, also the ones that the filter hides. */
  progress: { done: number; total: number };
  /** The epic itself matches the filter. It is in no cell. */
  isEpicFound: boolean;
}

export type CardsById = ReadonlyMap<number, Card>;

export function cardsById(board: Board): CardsById {
  return new Map(board.cards.map((card) => [card.id, card]));
}

export function childrenOf(board: Board, id: number): Card[] {
  return board.cards.filter((card) => card.parent === id);
}

/** The epic above a card: its parent, or the parent of its story. */
function findEpic(cards: CardsById, card: Card): Card | undefined {
  // An epic has no parent, so there are at most two steps.
  const parent = card.parent === undefined ? undefined : cards.get(card.parent);
  if (parent === undefined || parent.type === 'epic') {
    return parent;
  }
  const above = parent.parent === undefined ? undefined : cards.get(parent.parent);
  return above?.type === 'epic' ? above : undefined;
}

export function epicOf(board: Board, card: Card): Card | undefined {
  return findEpic(cardsById(board), card);
}

/** All cards below an epic. */
export function progressOf(board: Board, epicId: number): { done: number; total: number } {
  const cards = cardsById(board);
  const below = board.cards.filter((card) => findEpic(cards, card)?.id === epicId);
  return { done: below.filter((card) => card.status === 'done').length, total: below.length };
}

/** The same as "openBlockers", for many cards of one board. */
export function blockersIn(cards: CardsById, card: Card): number[] {
  return (card.blockedBy ?? []).filter((id) => cards.get(id)?.status !== 'done');
}

/** The cards in blockedBy that are not done. */
export function openBlockers(board: Board, card: Card): number[] {
  return blockersIn(cardsById(board), card);
}

/** Comments and replies that are not deleted. */
export function writtenComments(card: Card): number {
  const comments = [...(card.comments ?? [])];
  // The list grows while it runs. No recursion.
  for (const comment of comments) {
    comments.push(...comment.replies);
  }
  return comments.filter((comment) => comment.deleted !== true).length;
}

function matches(cards: CardsById, card: Card, filter: BoardFilter): boolean {
  const text = filter.text.trim().toLowerCase();
  return (
    (text === '' ||
      text === `#${card.id}` ||
      card.title.toLowerCase().includes(text) ||
      (card.description ?? '').toLowerCase().includes(text)) &&
    (filter.types.length === 0 || filter.types.includes(card.type)) &&
    (filter.priorities.length === 0 || filter.priorities.includes(card.priority)) &&
    (!filter.blocked || blockersIn(cards, card).length > 0)
  );
}

function emptyRow(epic?: Card): BoardRow {
  const cells = Object.fromEntries(
    CARD_STATUSES.map((status) => [status, []]),
  ) as unknown as Record<CardStatus, Card[]>;
  const row = { cells, progress: { done: 0, total: 0 }, isEpicFound: false };
  return epic ? { epic, ...row } : row;
}

/** One row per epic in the order of the file, then the row of the cards without an epic. */
export function boardRows(board: Board, filter: BoardFilter): BoardRow[] {
  const cards = cardsById(board);
  const rows = new Map(
    board.cards.filter((card) => card.type === 'epic').map((epic) => [epic.id, emptyRow(epic)]),
  );
  const rest = emptyRow();
  for (const card of board.cards) {
    const epic = card.type === 'epic' ? card : findEpic(cards, card);
    const row = (epic && rows.get(epic.id)) ?? rest;
    const isMatch = matches(cards, card, filter);
    if (card === epic) {
      row.isEpicFound = isMatch;
    } else {
      row.progress.total += 1;
      row.progress.done += card.status === 'done' ? 1 : 0;
      if (isMatch) {
        row.cells[card.status].push(card);
      }
    }
  }
  return [...rows.values(), rest];
}

/**
 * The move for a card that is dropped on a cell, maybe before or after another card. For an epic
 * only the order and the status count: epics are in no row.
 */
export function dropOperation(
  board: Board,
  id: number,
  target: { epic: number | null; status: CardStatus; before?: number; after?: number },
): MoveOperation | undefined {
  const cards = cardsById(board);
  const card = cards.get(id);
  if (!card) {
    return undefined;
  }
  const isEpic = card.type === 'epic';
  const row = findEpic(cards, card)?.id ?? null;
  const sameRow = isEpic || target.epic === row;
  const sameStatus = target.status === card.status;
  const operation: MoveOperation = { op: 'move', id };
  if (!sameStatus) {
    operation.status = target.status;
  }
  if (!sameRow) {
    operation.parent = target.epic;
  }
  // The cards among which this card has a place now.
  const cell = board.cards.filter((other) =>
    isEpic
      ? other.type === 'epic'
      : other.type !== 'epic' &&
        other.status === card.status &&
        (findEpic(cards, other)?.id ?? null) === row,
  );
  const index = cell.indexOf(card);
  const stays = sameRow && (isEpic || sameStatus);
  const { before, after } = target;
  if (before !== undefined && before !== id && !(stays && cell[index + 1]?.id === before)) {
    operation.before = before;
  }
  // A move takes only one of the two: "before" wins.
  if (
    before === undefined &&
    after !== undefined &&
    after !== id &&
    !(stays && cell[index - 1]?.id === after)
  ) {
    operation.after = after;
  }
  return Object.keys(operation).length > 2 ? operation : undefined;
}

/**
 * The board after a move, with the order and the values of "applyOperations". The view shows it
 * until the real board comes. No checks: the extension refuses a wrong move. A second run of one
 * move on its result changes nothing. That is not true for two moves: see "replayMoves".
 */
export function moveCard(board: Board, operation: MoveOperation): Board {
  const { id, status, parent, before, after } = operation;
  const old = board.cards.find((card) => card.id === id);
  if (!old) {
    return board;
  }
  const card: Card = { ...old, status: status ?? old.status };
  if (parent === null) {
    delete card.parent;
  } else if (typeof parent === 'number') {
    card.parent = parent;
  }
  const cards = board.cards.map((other) => (other === old ? card : other));
  const next = before ?? after;
  const entersDone = status === 'done' && old.status !== 'done' && card.type !== 'epic';
  if (next !== undefined) {
    const rest = cards.filter((other) => other !== card);
    const index = rest.findIndex((other) => other.id === next);
    if (index >= 0) {
      rest.splice(index + (before === undefined ? 1 : 0), 0, card);
      return { ...board, cards: rest };
    }
  } else if (entersDone) {
    return { ...board, cards: [card, ...cards.filter((other) => other !== card)] };
  }
  return { ...board, cards };
}

/** The order of the cards and the values that a move changes. */
export function orderOf(board: Board): string {
  return board.cards.map(({ id, status, parent }) => `${id} ${status} ${parent ?? ''}`).join(',');
}

/** A move that has no answer yet, and the order of the board that the view showed after it. */
export interface PendingMove {
  operation: MoveOperation;
  result: string;
}

/**
 * The board of the extension with the pending moves. A new board can have the first of them
 * already, and these must not run again: together they could give another order.
 */
export function replayMoves(board: Board, pending: readonly PendingMove[]): Board {
  if (pending.length === 0) {
    return board;
  }
  const order = orderOf(board);
  const done = pending.findLastIndex(({ result }) => result === order) + 1;
  return pending.slice(done).reduce((next, { operation }) => moveCard(next, operation), board);
}
