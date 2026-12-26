// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The JSON of the .ai-board files: read, check and write. Unknown fields stay, because the objects
 * of the file are used as they are. Pure: no vscode import.
 */

import { hasHiddenCharacters } from '../bridge/checks';
import { lossProblem } from './jsonLoss';
import {
  CARD_PRIORITIES,
  CARD_STATUSES,
  CARD_TYPES,
  FILE_MB,
  LIMITS,
  type Board,
  type Card,
  type CardType,
  type Problem,
} from './types';

type ReadReason = 'broken' | 'newer' | 'rules';
export type ReadBoard =
  { ok: true; board: Board } | { ok: false; reason: ReadReason; code: ReadReason; detail: string };

/** A broken rule. "detail" is English. */
export type Finding = Problem & { detail: string };

const failed = (reason: ReadReason, detail: string): ReadBoard => ({
  ok: false,
  reason,
  code: reason,
  detail,
});

type Fields = Record<string, unknown>;

/** Control characters, but not tabs and line breaks. */
export const BAD_IN_LONG_TEXT = /[^\P{Cc}\t\n\r]/u;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function highestId(cards: readonly unknown[]): number {
  return cards.reduce<number>(
    (highest, card) =>
      isObject(card) && isId(card['id']) ? Math.max(highest, card['id']) : highest,
    0,
  );
}

export function isAllowedParent(child: CardType, parent: CardType): boolean {
  if (child === 'story') {
    return parent === 'epic';
  }
  return child !== 'epic' && (parent === 'epic' || parent === 'story');
}

/** The name of a user or an agent, short enough for the file. It never splits an emoji. */
export function cutName(name: string): string {
  return name.slice(0, LIMITS.name).replace(/\p{Cs}/gu, '');
}

/** A title, a checklist text or a name: one line with something to see. */
function lineProblem(value: unknown, what: string, max: number): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') {
    return `${what} is missing or empty.`;
  }
  if (value.length > max) {
    return `${what} has more than ${max} characters.`;
  }
  return hasHiddenCharacters(value)
    ? `${what} has a line break or an invisible character.`
    : undefined;
}

/** A description or a comment: line breaks and tabs are fine. */
function longTextProblem(value: unknown, what: string, max: number): string | undefined {
  if (typeof value !== 'string') {
    return `${what} is not a text.`;
  }
  if (value.length > max) {
    return `${what} has more than ${max} characters.`;
  }
  return BAD_IN_LONG_TEXT.test(value) ? `${what} has a control character.` : undefined;
}

function actorProblem(value: unknown, what: string): string | undefined {
  if (!isObject(value) || (value['kind'] !== 'user' && value['kind'] !== 'agent')) {
    return `${what} is not a user or an agent.`;
  }
  return lineProblem(value['name'], `the name in ${what}`, LIMITS.name);
}

function timeProblem(value: unknown, what: string): string | undefined {
  return typeof value === 'string' && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value))
    ? undefined
    : `${what} is not a time like 2026-12-26T10:00:00Z.`;
}

/** createdAt, createdBy, updatedAt and updatedBy of a card or a comment. */
function stampProblem({ createdAt, createdBy, updatedAt, updatedBy }: Fields): string | undefined {
  return (
    timeProblem(createdAt, 'createdAt') ??
    actorProblem(createdBy, 'createdBy') ??
    (updatedAt === undefined ? undefined : timeProblem(updatedAt, 'updatedAt')) ??
    (updatedBy === undefined ? undefined : actorProblem(updatedBy, 'updatedBy'))
  );
}

function checklistProblem(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length > LIMITS.checklist) {
    return `the checklist is not a list of at most ${LIMITS.checklist} items.`;
  }
  for (const item of value as unknown[]) {
    if (!isObject(item) || typeof item['done'] !== 'boolean') {
      return 'a checklist item needs a text and done (true or false).';
    }
    const problem = lineProblem(item['text'], 'the text of a checklist item', LIMITS.checklistText);
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
}

/** Walks all replies with an own list: a deep file cannot overflow the call stack. */
function commentsProblem(value: unknown): string | Finding | undefined {
  if (!Array.isArray(value)) {
    return 'the comments are not a list.';
  }
  const open: unknown[] = [...(value as unknown[])];
  const ids = new Set<number>();
  for (let index = 0; index < open.length; index++) {
    if (open.length > LIMITS.comments) {
      const detail = `there are more than ${LIMITS.comments} comments.`;
      return { detail, code: 'limit', limit: LIMITS.comments };
    }
    const comment = open[index];
    if (!isObject(comment) || !isId(comment['id'])) {
      return 'a comment has no id (a whole number above 0).';
    }
    const { id, text, deleted, replies } = comment;
    if (ids.has(id)) {
      return `the comment id ${id} is there twice.`;
    }
    ids.add(id);
    if (deleted !== undefined && deleted !== true) {
      return `comment ${id}: deleted can only be true.`;
    }
    const problem =
      longTextProblem(text, 'the text', LIMITS.comment) ??
      (deleted !== true && (text as string).trim() === '' ? 'the text is empty.' : undefined) ??
      stampProblem(comment);
    if (problem !== undefined) {
      return `comment ${id}: ${problem}`;
    }
    if (!Array.isArray(replies)) {
      return `comment ${id}: replies is not a list.`;
    }
    for (const reply of replies as unknown[]) {
      open.push(reply);
    }
  }
  return undefined;
}

function titleFinding(value: unknown, what: string): Finding | undefined {
  const detail = lineProblem(value, what, LIMITS.title);
  return detail === undefined ? undefined : { detail, code: 'title', limit: LIMITS.title };
}

/** All rules of one card that do not need other cards. */
function cardProblem(card: Fields): string | Finding | undefined {
  const { type, title, status, priority, storyPoints, description, checklist, comments } = card;
  if (!CARD_TYPES.some((known) => known === type)) {
    return `the type is not one of ${CARD_TYPES.join(', ')}.`;
  }
  if (!CARD_STATUSES.some((known) => known === status)) {
    return `the status is not one of ${CARD_STATUSES.join(', ')}.`;
  }
  if (!CARD_PRIORITIES.some((known) => known === priority)) {
    return `the priority is not one of ${CARD_PRIORITIES.join(', ')}.`;
  }
  if (storyPoints !== undefined) {
    if (type !== 'story') {
      return { detail: 'only a story can have story points.', code: 'storyPoints' };
    }
    if (
      typeof storyPoints !== 'number' ||
      !(storyPoints >= 0 && storyPoints <= LIMITS.storyPoints)
    ) {
      return `the story points are not a number from 0 to ${LIMITS.storyPoints}.`;
    }
  }
  return (
    titleFinding(title, 'the title') ??
    (description === undefined
      ? undefined
      : longTextProblem(description, 'the description', LIMITS.description)) ??
    (checklist === undefined ? undefined : checklistProblem(checklist)) ??
    (comments === undefined ? undefined : commentsProblem(comments)) ??
    stampProblem(card)
  );
}

/** parent and blockedBy of one card. "cards" holds all cards by their id. */
function linkProblem(card: Card, cards: ReadonlyMap<unknown, Card>): string | Finding | undefined {
  const { parent, blockedBy } = card as { parent?: unknown; blockedBy?: unknown };
  if (parent !== undefined) {
    if (!isId(parent)) {
      return 'the parent is not a card id.';
    }
    const other = cards.get(parent);
    if (other === undefined) {
      return { detail: `the parent #${parent} does not exist.`, code: 'parent' };
    }
    if (!isAllowedParent(card.type, other.type)) {
      const detail = `#${other.id} (${other.type}) cannot be the parent of this ${card.type}.`;
      return { detail, code: 'parent' };
    }
  }
  if (blockedBy === undefined) {
    return undefined;
  }
  if (!Array.isArray(blockedBy) || !(blockedBy as unknown[]).every(isId)) {
    return 'blockedBy is not a list of card ids.';
  }
  for (const id of blockedBy as number[]) {
    if (!cards.has(id)) {
      return { detail: `the blocker #${id} does not exist.`, code: 'notFound', id };
    }
    if (id === card.id) {
      return { detail: 'the card blocks itself.', code: 'circle' };
    }
  }
  return undefined;
}

/** A card that is on a circle of blockedBy. No recursion: a chain can be very long. */
function cardInCircle(cards: ReadonlyMap<unknown, Card>): number | undefined {
  const checked = new Set<number>();
  for (const start of cards.values()) {
    const path = new Set<number>();
    const open = [{ card: start, next: 0 }];
    for (let step = open.at(-1); step; step = open.at(-1)) {
      const { id, blockedBy = [] } = step.card;
      path.add(id);
      const blocker = checked.has(id) ? undefined : blockedBy[step.next++];
      if (blocker === undefined) {
        checked.add(id);
        path.delete(id);
        open.pop();
      } else if (path.has(blocker)) {
        return blocker;
      } else {
        const other = checked.has(blocker) ? undefined : cards.get(blocker);
        if (other) {
          open.push({ card: other, next: 0 });
        }
      }
    }
  }
  return undefined;
}

/** The title and the description of the board. An empty title is like no title. */
function headProblem({ title, description }: Fields): string | Finding | undefined {
  return (
    (title === undefined || title === ''
      ? undefined
      : titleFinding(title, 'The title of the board')) ??
    (description === undefined
      ? undefined
      : longTextProblem(description, 'The description of the board', LIMITS.description))
  );
}

/**
 * The first broken rule of a board, or undefined. It checks also the types, because a board from a
 * file can hold any value.
 */
export function boardFinding(board: Board): Finding | undefined {
  const finding = findProblem(board);
  return typeof finding === 'string' ? { detail: finding, code: 'invalid' } : finding;
}

export function boardProblem(board: Board): string | undefined {
  return boardFinding(board)?.detail;
}

function findProblem(board: Board): string | Finding | undefined {
  const data = board as unknown as Fields;
  const { version, agentAccess, nextId, cards } = data;
  if (version !== 1) {
    return 'The version of the board is not 1.';
  }
  const head = headProblem(data);
  if (head !== undefined) {
    return head;
  }
  if (typeof agentAccess !== 'boolean') {
    return 'agentAccess is not true or false.';
  }
  if (!Array.isArray(cards)) {
    return 'The cards are not a list.';
  }
  if (cards.length > LIMITS.cards) {
    const detail = `The board has more than ${LIMITS.cards} cards.`;
    return { detail, code: 'limit', limit: LIMITS.cards };
  }
  const byId = new Map<unknown, Card>();
  for (const [index, card] of (cards as unknown[]).entries()) {
    if (!isObject(card) || !isId(card['id'])) {
      return `Card ${index + 1} in the list: it has no id (a whole number above 0).`;
    }
    if (byId.has(card['id'])) {
      return `Card #${card['id']}: the id is there twice.`;
    }
    const problem = cardProblem(card);
    if (problem !== undefined) {
      return onCard(card['id'], problem);
    }
    byId.set(card['id'], card as unknown as Card);
  }
  for (const card of byId.values()) {
    const problem = linkProblem(card, byId);
    if (problem !== undefined) {
      return onCard(card.id, problem);
    }
  }
  const circle = cardInCircle(byId);
  if (circle !== undefined) {
    return onCard(circle, { detail: 'the cards in blockedBy make a circle.', code: 'circle' });
  }
  return isId(nextId) && nextId > highestId(cards as unknown[])
    ? undefined
    : 'nextId is not a whole number above all card ids.';
}

/** Names the card in the detail and in the values. */
function onCard(id: number, problem: string | Finding): Finding {
  const finding: Finding =
    typeof problem === 'string' ? { detail: problem, code: 'invalid' } : problem;
  return { id, ...finding, detail: `Card #${id}: ${finding.detail}` };
}

/** Puts the values of missing fields into the object of the file. */
function fillDefaults(data: Fields): void {
  const cards = Array.isArray(data['cards']) ? (data['cards'] as unknown[]) : [];
  for (const card of cards) {
    if (isObject(card) && !('priority' in card)) {
      card['priority'] = 'medium';
    }
  }
  if (!('agentAccess' in data)) {
    data['agentAccess'] = true;
  }
  if (!('nextId' in data)) {
    data['nextId'] = highestId(cards) + 1;
  }
}

export function emptyBoard(title?: string): Board {
  return { version: 1, ...(title ? { title } : {}), agentAccess: true, nextId: 1, cards: [] };
}

export function readBoard(text: string, nameKeys = true): ReadBoard {
  if (text.trim() === '') {
    return { ok: true, board: emptyBoard() };
  }
  // A character needs at most 3 bytes, so most files need no count.
  if (
    text.length * 3 > LIMITS.fileBytes &&
    new TextEncoder().encode(text).length > LIMITS.fileBytes
  ) {
    return failed('rules', `The file is larger than ${FILE_MB} MB.`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return failed('broken', 'The file is not valid JSON.');
  }
  if (!isObject(data)) {
    return failed('broken', 'The file does not hold a JSON object.');
  }
  const version = data['version'];
  if (typeof version === 'number' && version > 1) {
    return failed('newer', `The file has version ${version}. Only version 1 is known.`);
  }
  const lost = lossProblem(text, nameKeys);
  if (lost !== undefined) {
    return failed('rules', lost);
  }
  fillDefaults(data);
  const board = data as unknown as Board;
  const detail = boardProblem(board);
  return detail === undefined ? { ok: true, board } : failed('rules', detail);
}

function parseObject(text: string): Fields | undefined {
  try {
    const data: unknown = JSON.parse(text);
    return isObject(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

function without(fields: object, key: string): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([name]) => name !== key));
}

/**
 * Removes the defaults that "readBoard" added, so that a change of one card does not touch other
 * lines. nextId is needed as soon as cards were added or deleted: an id is never used again.
 */
function withoutNewDefaults(board: Board, old: Fields): object {
  const oldCards = new Map<unknown, Fields>(
    (Array.isArray(old['cards']) ? (old['cards'] as unknown[]) : [])
      .filter(isObject)
      .map((card) => [card['id'], card]),
  );
  let result: Fields = {
    ...board,
    cards: board.cards.map((card) => {
      const before = oldCards.get(card.id);
      return before && !('priority' in before) && card.priority === 'medium'
        ? without(card, 'priority')
        : card;
    }),
  };
  if (!('agentAccess' in old) && board.agentAccess) {
    result = without(result, 'agentAccess');
  }
  const sameCards =
    board.cards.length === oldCards.size && board.cards.every((card) => oldCards.has(card.id));
  if (!('nextId' in old) && sameCards && board.nextId === highestId(board.cards) + 1) {
    result = without(result, 'nextId');
  }
  return result;
}

/**
 * The text of the file. Indent, line ends and the blank space at the start and the end are those of
 * "before". Throws if "before" has text that is no board of version 1: it is never replaced.
 */
export function writeBoard(board: Board, before: string): string {
  const isNew = before.trim() === '';
  const old = isNew ? undefined : parseObject(before);
  if (!isNew && old?.['version'] !== 1) {
    throw new Error('The text is not a board of version 1. It is not replaced.');
  }
  const start = isNew ? '' : before.slice(0, before.length - before.trimStart().length);
  const indent = isNew ? '  ' : (/^[ \t]+/m.exec(before.trimStart())?.[0] ?? '');
  const end = isNew ? '\n' : before.slice(before.trimEnd().length);
  const value = old ? withoutNewDefaults(board, old) : board;
  // JSON.stringify cuts an indent above 10 characters.
  const json = start + JSON.stringify(value, null, indent) + end;
  // JSON.stringify escapes line breaks inside of texts: all others are line ends of the file.
  return before.includes('\r\n') ? json.replace(/\r?\n/g, '\r\n') : json;
}

/** True if "index" is between the two parts of a CRLF or of a surrogate pair. */
function splitsPair(text: string, index: number): boolean {
  return (
    (text[index - 1] === '\r' && text[index] === '\n') ||
    (text.codePointAt(index - 1) ?? 0) > 0xffff
  );
}

/** The one replacement that turns "before" into "after": the common start and end stay. */
export function smallestChange(
  before: string,
  after: string,
): { start: number; end: number; text: string } | undefined {
  if (before === after) {
    return undefined;
  }
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) {
    start++;
  }
  while (start > 0 && (splitsPair(before, start) || splitsPair(after, start))) {
    start--;
  }
  let same = 0;
  while (same < shorter - start && before.at(-1 - same) === after.at(-1 - same)) {
    same++;
  }
  while (
    same > 0 &&
    (splitsPair(before, before.length - same) || splitsPair(after, after.length - same))
  ) {
    same--;
  }
  return { start, end: before.length - same, text: after.slice(start, after.length - same) };
}
