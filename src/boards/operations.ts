// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * All changes of a board and their rules. The editor and the tools for AI agents use it, so it
 * decides what an agent may change. Error texts are read by agents and users. Pure: no vscode
 * import.
 */

import { boardFinding, cutName } from './format';
import { boardRevision, cardContent, cardRevision } from './revision';
import {
  AGENT_OPERATIONS,
  type Actor,
  type AddOperation,
  type Board,
  type BoardComment,
  type BoardOperation,
  type Card,
  type CardRef,
  type ChecklistItem,
  type EditOperation,
  type MoveOperation,
  type OperationResult,
  type ProblemCode,
} from './types';

export type {
  AddOperation,
  BoardOperation,
  CardRef,
  EditOperation,
  MoveOperation,
  OperationResult,
};

/** "stale" is for the tools: they show the current card or head of the board. */
class Refusal extends Error {
  constructor(
    message: string,
    readonly code: ProblemCode,
    readonly values: { id?: number; limit?: number; stale?: number | 'board' } = {},
  ) {
    super(message);
  }
}

interface Entry {
  comment: BoardComment;
  /** The list that holds the comment. */
  list: BoardComment[];
  parent?: Entry;
}

/** All comments of a card with all replies. No recursion. */
function commentsOf(card: Card): Entry[] {
  const top = card.comments ?? [];
  const entries: Entry[] = top.map((comment) => ({ comment, list: top }));
  for (const entry of entries) {
    const list = entry.comment.replies;
    for (const comment of list) {
      entries.push({ comment, list, parent: entry });
    }
  }
  return entries;
}

export function commentCount(card: Card): number {
  return commentsOf(card).length;
}

interface Call {
  /** The board before the call: revisions and numbers of comments are compared with it. */
  before: ReadonlyMap<number, Card>;
  boardRev: string;
  board: Board;
  actor: Actor;
  now: string;
  refs: Map<string, number>;
  added: { ref?: string; id: number }[];
  /** The number of the "add" operation of each new card. */
  numbers: Map<number, number>;
  changed: Set<number>;
}

function cardWith(call: Call, id: number): Card {
  const card = call.board.cards.find((other) => other.id === id);
  if (!card) {
    throw new Refusal(`Card #${id} does not exist.`, 'notFound', { id });
  }
  return card;
}

/**
 * The card of an operation that needs a revision. A card that this call added has none yet. The
 * user can leave the revision out.
 */
function currentCard(call: Call, id: number, rev: string | undefined): Card {
  const card = cardWith(call, id);
  const old = call.before.get(id);
  if (!old) {
    return card;
  }
  if (rev === undefined) {
    if (call.actor.kind === 'agent') {
      throw new Refusal(`Card #${id}: rev is missing. Read the card first.`, 'revMissing', { id });
    }
  } else if (rev !== cardRevision(old)) {
    throw new Refusal(`Card #${id} has changed. The rev is old.`, 'stale', { id, stale: id });
  }
  return card;
}

function resolve(call: Call, ref: CardRef, field: string): number {
  if (typeof ref === 'number') {
    return ref;
  }
  const id = call.refs.get(ref);
  if (id === undefined) {
    throw new Refusal(`${field} has a ref that no earlier "add" of this call has.`, 'ref');
  }
  return id;
}

/** Sets an optional field. An empty value removes it. */
function setOptional<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | '' | null | readonly never[],
): void {
  if (value === '' || value === null || (Array.isArray(value) && value.length === 0)) {
    Reflect.deleteProperty(target, key);
  } else {
    target[key] = value as T[K];
  }
}

function blockers(call: Call, refs: readonly CardRef[]): number[] {
  return [...new Set(refs.map((ref) => resolve(call, ref, 'blockedBy')))];
}

/**
 * The new items of a checklist. An item with the same text as an old one keeps its unknown fields,
 * and its value of "done" if the new item has none.
 */
function checklistOf(
  items: readonly { text: string; done?: boolean }[],
  old: readonly ChecklistItem[] = [],
): ChecklistItem[] {
  const rest = [...old];
  return items.map(({ text, done }) => {
    const index = rest.findIndex((item) => item.text === text);
    const same = index < 0 ? undefined : rest.splice(index, 1)[0];
    return { ...same, text, done: done ?? same?.done ?? false };
  });
}

function touch(call: Call, card: Card): void {
  card.updatedAt = call.now;
  card.updatedBy = { ...call.actor };
  call.changed.add(card.id);
}

/** Runs a change of the content of a card. Sets the stamps only if something is different. */
function change(call: Call, card: Card, apply: () => void): void {
  const before = cardContent(card);
  apply();
  if (cardContent(card) !== before) {
    touch(call, card);
  }
}

/** A card that enters Done without a position is shown first. Epics keep their order of rows. */
function moveToTop(call: Call, card: Card): void {
  if (card.type !== 'epic') {
    call.board.cards.splice(call.board.cards.indexOf(card), 1);
    call.board.cards.unshift(card);
  }
}

function add(call: Call, operation: AddOperation, number: number): void {
  const { ref, type, title, status = 'todo', priority = 'medium' } = operation;
  const { parent, storyPoints, blockedBy = [], description = '', checklist = [] } = operation;
  if (ref !== undefined && call.refs.has(ref)) {
    throw new Refusal('Two "add" operations have the same ref.', 'ref');
  }
  const card: Card = {
    id: call.board.nextId,
    type,
    title,
    status,
    priority,
    createdAt: call.now,
    createdBy: { ...call.actor },
  };
  if (parent !== undefined) {
    card.parent = resolve(call, parent, 'parent');
  }
  if (storyPoints !== undefined) {
    card.storyPoints = storyPoints;
  }
  setOptional(card, 'blockedBy', blockers(call, blockedBy));
  setOptional(card, 'description', description);
  setOptional(card, 'checklist', checklistOf(checklist));
  call.numbers.set(card.id, number);
  call.board.nextId += 1;
  call.board.cards.push(card);
  if (status === 'done') {
    moveToTop(call, card);
  }
  if (ref !== undefined) {
    call.refs.set(ref, card.id);
  }
  call.added.push(ref === undefined ? { id: card.id } : { ref, id: card.id });
}

function edit(call: Call, operation: EditOperation): void {
  const card = currentCard(call, operation.id, operation.rev);
  const { title, description, type, priority, storyPoints, blockedBy, checklist } = operation;
  change(call, card, () => {
    if (type !== undefined && type !== card.type) {
      card.type = type;
      if (type !== 'story') {
        delete card.storyPoints;
      }
    }
    if (title !== undefined) {
      card.title = title;
    }
    if (priority !== undefined) {
      card.priority = priority;
    }
    if (description !== undefined) {
      setOptional(card, 'description', description);
    }
    if (storyPoints !== undefined) {
      setOptional(card, 'storyPoints', storyPoints);
    }
    if (blockedBy !== undefined) {
      setOptional(card, 'blockedBy', blockers(call, blockedBy));
    }
    if (checklist !== undefined) {
      setOptional(card, 'checklist', checklistOf(checklist, card.checklist));
    }
  });
}

/** Puts the card before or after another card in the file. True if the order is different. */
function place(call: Call, card: Card, { before, after }: MoveOperation): boolean {
  const other = before ?? after;
  if (other === card.id) {
    throw new Refusal(`Card #${card.id}: before and after must name another card.`, 'position');
  }
  const { cards } = call.board;
  const target = cardWith(call, other as number);
  const from = cards.indexOf(card);
  cards.splice(from, 1);
  const to = cards.indexOf(target) + (before === undefined ? 1 : 0);
  cards.splice(to, 0, card);
  return to !== from;
}

function move(call: Call, operation: MoveOperation): void {
  const card = currentCard(call, operation.id, operation.rev);
  const { status, parent, before, after } = operation;
  if (before !== undefined && after !== undefined) {
    throw new Refusal(`Card #${card.id}: use before or after, not both.`, 'position');
  }
  const entersDone = status === 'done' && card.status !== 'done';
  change(call, card, () => {
    if (status !== undefined) {
      card.status = status;
    }
    if (parent !== undefined) {
      setOptional(card, 'parent', parent === null ? null : resolve(call, parent, 'parent'));
    }
  });
  if (before !== undefined || after !== undefined) {
    if (place(call, card, operation)) {
      call.changed.add(card.id);
    }
  } else if (entersDone) {
    moveToTop(call, card);
  }
}

function check(call: Call, id: number, rev: string | undefined, item: number, done: boolean) {
  const card = currentCard(call, id, rev);
  const entry = card.checklist?.[item - 1];
  if (!entry) {
    throw new Refusal(`Card #${id}: there is no checklist item with this number.`, 'checklist');
  }
  change(call, card, () => {
    entry.done = done;
  });
}

function commentWith(card: Card, id: number): Entry {
  const entry = commentsOf(card).find((other) => other.comment.id === id);
  if (!entry) {
    throw new Refusal(`Card #${card.id}: there is no comment with this id.`, 'comment');
  }
  return entry;
}

/** A comment that is not deleted: only it can be changed or get a reply. */
function writtenComment(card: Card, id: number): BoardComment {
  const { comment } = commentWith(card, id);
  if (comment.deleted) {
    throw new Refusal(`Card #${card.id}: this comment is deleted.`, 'comment');
  }
  return comment;
}

function addComment(call: Call, id: number, text: string, replyTo: number | undefined): void {
  const card = cardWith(call, id);
  const answered = replyTo === undefined ? undefined : writtenComment(card, replyTo);
  const list = answered ? answered.replies : (card.comments ??= []);
  const highest = commentsOf(card).reduce((max, { comment }) => Math.max(max, comment.id), 0);
  list.push({
    id: highest + 1,
    text,
    createdAt: call.now,
    createdBy: { ...call.actor },
    replies: [],
  });
  touch(call, card);
}

function editComment(call: Call, id: number, commentId: number, text: string): void {
  const card = cardWith(call, id);
  const comment = writtenComment(card, commentId);
  if (comment.text !== text) {
    comment.text = text;
    comment.updatedAt = call.now;
    comment.updatedBy = { ...call.actor };
    touch(call, card);
  }
}

/** A comment with replies stays as a deleted one. Without replies it goes away. */
function deleteComment(call: Call, id: number, commentId: number): void {
  const card = cardWith(call, id);
  let entry: Entry | undefined = commentWith(card, commentId);
  const { comment } = entry;
  if (comment.deleted) {
    return;
  }
  if (comment.replies.length > 0) {
    comment.text = '';
    comment.deleted = true;
    comment.updatedAt = call.now;
    comment.updatedBy = { ...call.actor };
  } else {
    // Also the deleted comments above it that have no other reply.
    do {
      entry.list.splice(entry.list.indexOf(entry.comment), 1);
      entry = entry.parent;
    } while (entry?.comment.deleted && entry.comment.replies.length === 0);
    if (card.comments?.length === 0) {
      delete card.comments;
    }
  }
  touch(call, card);
}

/** The user wrote the comment, or changed or deleted it: then its last words are from the user. */
function isFromUser({ createdBy, updatedBy }: BoardComment): boolean {
  return createdBy.kind === 'user' || updatedBy?.kind === 'user';
}

/** An agent deletes only cards of agents that no user has commented on. */
function checkAgentDelete(call: Call, card: Card, comments: number | undefined): void {
  const userCan = 'Only the user can delete it.';
  if (card.createdBy.kind !== 'agent') {
    throw new Refusal(`Card #${card.id} was not created by an agent. ${userCan}`, 'permission');
  }
  if (commentsOf(card).some(({ comment }) => isFromUser(comment))) {
    throw new Refusal(`Card #${card.id} has a comment of the user. ${userCan}`, 'permission');
  }
  if (comments === undefined) {
    throw new Refusal(
      `Card #${card.id}: comments (the number of comments) is missing.`,
      'revMissing',
    );
  }
  if (comments !== commentCount(call.before.get(card.id) ?? card)) {
    throw new Refusal(`Card #${card.id} has another number of comments now.`, 'stale', {
      id: card.id,
      stale: card.id,
    });
  }
}

function remove(call: Call, id: number, rev: string | undefined, comments: number | undefined) {
  const card = currentCard(call, id, rev);
  const { cards } = call.board;
  if (cards.some((other) => other.parent === id)) {
    throw new Refusal(`Card #${id} has children. Move or delete them first.`, 'children', { id });
  }
  if (call.actor.kind === 'agent') {
    checkAgentDelete(call, card, comments);
  }
  cards.splice(cards.indexOf(card), 1);
  call.changed.delete(id);
  call.added = call.added.filter((added) => added.id !== id);
  for (const other of cards) {
    if (other.blockedBy?.includes(id)) {
      setOptional(
        other,
        'blockedBy',
        other.blockedBy.filter((blocker) => blocker !== id),
      );
      call.changed.add(other.id);
    }
  }
}

function editBoard(call: Call, rev: string | undefined, title?: string, description?: string) {
  if (rev === undefined) {
    if (call.actor.kind === 'agent') {
      throw new Refusal('The rev of the board is missing. Read the board first.', 'revMissing');
    }
  } else if (rev !== call.boardRev) {
    throw new Refusal(
      'The title or description of the board has changed. The rev is old.',
      'stale',
      {
        stale: 'board',
      },
    );
  }
  if (title !== undefined) {
    setOptional(call.board, 'title', title);
  }
  if (description !== undefined) {
    setOptional(call.board, 'description', description);
  }
}

function applyOne(call: Call, operation: BoardOperation, number: number): void {
  if (call.actor.kind !== 'user' && !AGENT_OPERATIONS.some((op) => op === operation.op)) {
    throw new Refusal('Only the user can do this.', 'permission');
  }
  switch (operation.op) {
    case 'add':
      add(call, operation, number);
      break;
    case 'edit':
      edit(call, operation);
      break;
    case 'move':
      move(call, operation);
      break;
    case 'check':
      check(call, operation.id, operation.rev, operation.item, operation.done);
      break;
    case 'comment':
      addComment(call, operation.id, operation.text, operation.replyTo);
      break;
    case 'delete':
      remove(call, operation.id, operation.rev, operation.comments);
      break;
    case 'board':
      editBoard(call, operation.rev, operation.title, operation.description);
      break;
    case 'editComment':
      editComment(call, operation.id, operation.comment, operation.text);
      break;
    case 'deleteComment':
      deleteComment(call, operation.id, operation.comment);
      break;
    case 'access':
      call.board.agentAccess = operation.value;
      break;
    default:
      throw new Refusal('Unknown operation.', 'invalid');
  }
}

/** A new card of a refused call does not exist: the text names its operation, not its id. */
function nameNewCard(problem: string, numbers: ReadonlyMap<number, number>): string {
  return problem.replace(/^Card #(\d+):/, (found, id: string) => {
    const number = numbers.get(Number(id));
    return number === undefined ? found : `New card (operation ${number}):`;
  });
}

/**
 * Applies all operations or none. The given board is never changed. The result is checked with the
 * rules of the file, so no operation can write a broken board. The size of the file is not checked.
 */
export function applyOperations(
  board: Board,
  operations: readonly BoardOperation[],
  context: { actor: Actor; now: string },
): OperationResult {
  const call: Call = {
    before: new Map(board.cards.map((card) => [card.id, card])),
    boardRev: boardRevision(board),
    board: structuredClone(board),
    actor: { ...context.actor, name: cutName(context.actor.name) },
    now: context.now,
    refs: new Map(),
    added: [],
    numbers: new Map(),
    changed: new Set(),
  };
  try {
    for (const [index, operation] of operations.entries()) {
      applyOne(call, operation, index + 1);
    }
  } catch (error) {
    if (!(error instanceof Refusal)) {
      throw error;
    }
    const { message, code, values } = error;
    return { ok: false, error: message, code, ...values };
  }
  const finding = boardFinding(call.board);
  if (finding !== undefined) {
    const { detail, ...problem } = finding;
    return { ok: false, error: nameNewCard(detail, call.numbers), ...problem };
  }
  const added = new Set(call.added.map(({ id }) => id));
  const changed = [...call.changed].filter((id) => !added.has(id));
  return { ok: true, board: call.board, added: call.added, changed };
}
