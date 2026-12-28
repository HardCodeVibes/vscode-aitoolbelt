// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Answers of the board tools for the agent. Pure. Titles, names and texts come from users and
 * agents: titles are quoted, names are one line, and every line of a long text starts with "> ",
 * so no text can look like a line of the tool.
 */

import type { Parsed } from '../bridge/checks';
import { AITOOLS_CONTAINER_FOLDER } from '../environment/agentPaths';
import { cutName } from './format';
import { commentCount } from './operations';
import { boardRevision, cardRevision } from './revision';
import type { GetBoardArgs, GetCardsArgs } from './toolArgs';
import { childrenOf, openBlockers } from './tree';
import {
  CARD_STATUSES,
  type Actor,
  type Board,
  type BoardComment,
  type Card,
  type ChecklistItem,
  type OperationResult,
} from './types';

export const SAME_ANSWER_TEXT = 'Nothing changed. Do not call this tool again to wait.';
export const LIMIT_TEXT =
  'The limit of board calls per hour is reached. Stop calling the board tools and tell the user.';

const PAGE_SIZE = 50;
const DESCRIPTION_PART = 4000;
const BOARD_DESCRIPTION_PART = 500;
/** Characters with the "> " of each line, with "descriptionOffset". */
const BOARD_DESCRIPTION_QUOTED = 25_000;
/** Blockers in a card line. */
const NAMED_BLOCKERS = 10;
const CHECKLIST_TEXT = 300;
const LAST_COMMENTS = 5;
const COMMENTS_PER_PAGE = 20;
/** Children and blockers of one card. */
const MAX_CARD_LINES = 50;
/** About this many characters for one answer. */
const MAX_ANSWER_LENGTH = 30_000;
const MAX_INDENT = 10;
/** A comment with more lines has no indent before its text: the answer stays small. */
const MAX_INDENTED_LINES = 100;

const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');

const quoted = (text: string, indent = '') =>
  text.split(LINE_BREAK).map((part) => `${indent}> ${part}`);

/** The end of a part of "text" that does not split an emoji. */
const endOfPart = (text: string, end: number) =>
  (text.codePointAt(end - 1) ?? 0) > 0xffff ? end - 1 : end;

const LINE_BREAK = /\r\n|[\n\r\v\f\x85\u{2028}\u{2029}]/u;

const who = ({ name, kind }: Actor) => `${oneLine(cutName(name))} (${kind})`;

function counts(board: Board): string {
  const total = board.cards.length;
  const all = `${total} ${total === 1 ? 'card' : 'cards'}`;
  if (total === 0) {
    return all;
  }
  const parts = CARD_STATUSES.map(
    (status) => `${board.cards.filter((card) => card.status === status).length} ${status}`,
  );
  return `${all}: ${parts.join(', ')}`;
}

export function boardListText(
  boards: readonly { path: string; board: Board | undefined; isTab?: boolean }[],
): string {
  if (boards.length === 0) {
    return `There are no boards in ${AITOOLS_CONTAINER_FOLDER}. To create one, call vscode_update_board with "create": true, a path like "${AITOOLS_CONTAINER_FOLDER}/boards/my-project.ai-board" and at least one operation, for example an "add".`;
  }
  const lines: string[] = [];
  let length = 0;
  for (const { path, board, isTab } of boards) {
    const text =
      board === undefined
        ? `${oneLine(path)} cannot be read`
        : `${oneLine(path)} ${JSON.stringify(board.title ?? '')} ${counts(board)}`;
    const line = isTab === true ? `${text} (open tab)` : text;
    length += line.length + 1;
    if (length > MAX_ANSWER_LENGTH) {
      const left = boards.length - lines.length;
      const more = left === 1 ? '1 more board' : `${left} more boards`;
      lines.push(`${more} left out, because the answer would be too long.`);
      break;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

/** "1,2,3", or the first 10 and how many more: "1,...,10,+5". */
function blockerList(ids: readonly number[]): string {
  const more = ids.length - NAMED_BLOCKERS;
  return [...ids.slice(0, NAMED_BLOCKERS), ...(more > 0 ? [`+${more}`] : [])].join(',');
}

/** Fields with their default values are left out. */
export function cardLine(board: Board, card: Card): string {
  const checklist = card.checklist ?? [];
  const children = childrenOf(board, card.id).length;
  const blockers = openBlockers(board, card);
  const comments = commentCount(card);
  return [
    `#${card.id} ${card.type} ${card.status}`,
    card.priority === 'medium' ? '' : card.priority,
    card.parent === undefined ? '' : `^${card.parent}`,
    `r:${cardRevision(card)} ${JSON.stringify(card.title)}`,
    card.storyPoints === undefined ? '' : `points:${card.storyPoints}`,
    checklist.length === 0
      ? ''
      : `checklist:${checklist.filter((item) => item.done).length}/${checklist.length}`,
    children === 0 ? '' : `children:${children}`,
    blockers.length === 0 ? '' : `blocked:${blockerList(blockers)}`,
    comments === 0 ? '' : `comments:${comments}`,
  ]
    .filter((part) => part !== '')
    .join(' ');
}

const boardHead = (board: Board) =>
  `${JSON.stringify(board.title ?? '')} r:${boardRevision(board)}`;

/** True if "id" is a parent of the card, or a parent of its parent. */
function isBelow(cards: ReadonlyMap<number, Card>, card: Card, id: number): boolean {
  // A valid board has no circle of parents: an epic has none, and there are at most two steps.
  for (let next = card.parent; next !== undefined; next = cards.get(next)?.parent) {
    if (next === id) {
      return true;
    }
  }
  return false;
}

/** All filters but the status. */
function matches(
  board: Board,
  cards: ReadonlyMap<number, Card>,
  card: Card,
  { type, priority, parent, text, ready }: GetBoardArgs,
): boolean {
  const wanted = text?.toLowerCase();
  return (
    (type === undefined || type.includes(card.type)) &&
    (priority === undefined || priority.includes(card.priority)) &&
    (parent === undefined || isBelow(cards, card, parent)) &&
    (wanted === undefined ||
      wanted === `#${card.id}` ||
      card.title.toLowerCase().includes(wanted) ||
      (card.description ?? '').toLowerCase().includes(wanted)) &&
    (ready !== true || (card.status === 'todo' && openBlockers(board, card).length === 0))
  );
}

/** The end of the part from "start" that has about "max" characters with the "> " of its lines. */
function endOfQuoted(text: string, start: number, max: number): number {
  let length = 2;
  let end = start;
  for (; end < text.length && length < max; end++) {
    const character = text.charAt(end);
    if (!LINE_BREAK.test(character)) {
      length += 1;
    } else if (character !== '\n' || text[end - 1] !== '\r') {
      // A new line: the line break and "> ".
      length += 3;
    }
  }
  if (end === text.length) {
    return end;
  }
  // Not between the two parts of a CRLF or of an emoji.
  return text[end - 1] === '\r' && text[end] === '\n' ? end - 1 : endOfPart(text, end);
}

/** The start of the description, or with "offset" a long part from there. */
function boardDescription({ description = '' }: Board, offset: number | undefined): string[] {
  const start = offset ?? 0;
  if (start >= description.length) {
    return start === 0 ? [] : [`The description has only ${description.length} characters.`];
  }
  let end = description.length;
  if (offset !== undefined) {
    end = endOfQuoted(description, start, BOARD_DESCRIPTION_QUOTED);
  } else if (end > BOARD_DESCRIPTION_PART) {
    end = endOfPart(description, BOARD_DESCRIPTION_PART);
  }
  const left = description.length - end;
  return [
    ...quoted(description.slice(start, end)),
    ...(left > 0
      ? [`${left} characters of the description left out. Use "descriptionOffset": ${end}.`]
      : []),
  ];
}

/**
 * A page of cards in the order of the file, after the card of the cursor. It ends early if the
 * answer would be too long, but has at least one card.
 */
export function boardText(board: Board, args: GetBoardArgs): Parsed<string> {
  const cards = new Map(board.cards.map((card) => [card.id, card]));
  const { status, parent, cursor } = args;
  if (parent !== undefined && !cards.has(parent)) {
    return { ok: false, error: `Card #${parent} does not exist.` };
  }
  let start = 0;
  if (cursor !== undefined) {
    start = board.cards.findIndex((card) => card.id === Number(cursor)) + 1;
    if (start === 0) {
      return {
        ok: false,
        error: `Card #${cursor} of the cursor does not exist (any more). Start again without "cursor".`,
      };
    }
  }
  const found = board.cards.filter((card) => matches(board, cards, card, args));
  const shown = found.filter((card) => status?.includes(card.status) ?? card.status !== 'done');
  const rest = shown.filter((card) => board.cards.indexOf(card) >= start);
  const { descriptionOffset } = args;
  const lines = [
    `${boardHead(board)} ${counts(board)}`,
    ...(cursor === undefined ? boardDescription(board, descriptionOffset) : []),
  ];
  // The next part of a description: the agent has the cards.
  if (descriptionOffset !== undefined && descriptionOffset > 0) {
    return { ok: true, value: lines.join('\n') };
  }
  let length = lines.join('\n').length;
  const page: Card[] = [];
  for (const card of rest.slice(0, PAGE_SIZE)) {
    const line = cardLine(board, card);
    length += line.length + 1;
    if (page.length > 0 && length > MAX_ANSWER_LENGTH) {
      break;
    }
    page.push(card);
    lines.push(line);
  }
  if (shown.length === 0) {
    lines.push('No cards match.');
  }
  const last = page.at(-1);
  if (last && rest.length > page.length) {
    lines.push(`More cards: "cursor": "${last.id}"`);
  } else {
    const done = status?.includes('done') ? 0 : found.filter((c) => c.status === 'done').length;
    if (done > 0) {
      const left = done === 1 ? '1 done card' : `${done} done cards`;
      lines.push(`${left} left out. Use "status": ["done"].`);
    }
  }
  return { ok: true, value: lines.join('\n') };
}

/** A part of the description from "offset". It never splits an emoji. */
function descriptionLines(text: string, offset: number): string[] {
  if (offset >= text.length) {
    return offset === 0 ? [] : [`The description has only ${text.length} characters.`];
  }
  const end = endOfPart(text, offset + DESCRIPTION_PART);
  return [
    offset === 0 ? 'description:' : `description from character ${offset}:`,
    ...quoted(text.slice(offset, end)),
    ...(end < text.length
      ? [`The description goes on. Use "descriptionOffset": ${end} with only this id.`]
      : []),
  ];
}

interface ThreadEntry {
  comment: BoardComment;
  replyTo?: number;
  /** Replies above it. */
  depth: number;
}

/** All comments of a card, each one before its replies. No recursion. */
function thread(card: Card): ThreadEntry[] {
  const open: ThreadEntry[] = (card.comments ?? [])
    .map((comment) => ({ comment, depth: 0 }))
    .reverse();
  const entries: ThreadEntry[] = [];
  for (let entry = open.pop(); entry; entry = open.pop()) {
    entries.push(entry);
    const { depth, comment } = entry;
    const { id, replies } = comment;
    open.push(
      ...replies.map((reply) => ({ comment: reply, replyTo: id, depth: depth + 1 })).reverse(),
    );
  }
  return entries;
}

function commentLines({ comment, replyTo }: ThreadEntry, depth: number | undefined): string[] {
  const indent = '  '.repeat(Math.min(depth ?? 0, MAX_INDENT));
  // Without the indent of its parent, a reply names it.
  const reply = depth === undefined && replyTo !== undefined ? ` reply to ${replyTo}` : '';
  const head = `${indent}[${comment.id}]${reply}`;
  if (comment.deleted) {
    return [`${head} deleted`];
  }
  const { createdBy, createdAt, updatedAt } = comment;
  const edited = updatedAt === undefined ? '' : `, edited ${updatedAt}`;
  const text = quoted(comment.text);
  const before = text.length > MAX_INDENTED_LINES ? '' : `${indent}  `;
  return [
    `${head} ${who(createdBy)} ${createdAt}${edited}`,
    ...text.map((part) => `${before}${part}`),
  ];
}

/**
 * Comments as a tree: the 5 newest, all, or the 20 newest below "commentsBefore". The newest of
 * them that fit into "room" characters, but always one, so every comment can be read.
 */
function commentsLines(
  card: Card,
  { allComments, commentsBefore }: GetCardsArgs,
  room: number,
): string[] {
  const entries = thread(card);
  const byId = new Map(entries.map((entry) => [entry.comment.id, entry]));
  const newest = [...byId.keys()]
    .filter((id) => commentsBefore === undefined || id < commentsBefore)
    .sort((a, b) => b - a);
  if (newest.length === 0) {
    return commentsBefore === undefined ? [] : [`No comments with an id below ${commentsBefore}.`];
  }
  const page = commentsBefore === undefined ? LAST_COMMENTS : COMMENTS_PER_PAGE;
  const wanted = allComments === true ? newest : newest.slice(0, page);
  const chosen = new Set<number>();
  let length = 0;
  // Above all ids, for an answer without comments.
  let oldest = (newest[0] ?? 0) + 1;
  for (const id of wanted) {
    const entry = byId.get(id);
    // 30: a "reply to" and the line breaks.
    length += entry ? commentLines(entry, entry.depth).join('\n').length + 30 : 0;
    // Only a "commentsBefore" page always has one, so that every comment can be read.
    if (length > room && (chosen.size > 0 || commentsBefore === undefined)) {
      break;
    }
    chosen.add(id);
    oldest = id;
  }
  const depths = new Map<number, number>();
  const lines: string[] = [];
  for (const entry of entries) {
    const { id } = entry.comment;
    if (chosen.has(id)) {
      const above = entry.replyTo === undefined ? undefined : depths.get(entry.replyTo);
      const depth = above === undefined ? undefined : above + 1;
      depths.set(id, depth ?? 0);
      lines.push(...commentLines(entry, depth));
    }
  }
  const left = newest.length - chosen.size;
  const older = chosen.size === 0 ? '' : ' older';
  const comments = left === 1 ? 'comment' : 'comments';
  const more =
    commentsBefore === undefined && chosen.size === wanted.length
      ? '"allComments": true'
      : `"commentsBefore": ${oldest}`;
  return [
    ...(chosen.size === 0 ? [] : ['comments:', ...lines]),
    ...(left === 0 ? [] : [`${left}${older} ${comments} left out. Use ${more}.`]),
  ];
}

/** Lines of other cards, at most 50. */
function cardLines(board: Board, cards: readonly Card[], more: string): string[] {
  const left = cards.length - MAX_CARD_LINES;
  return [
    ...cards.slice(0, MAX_CARD_LINES).map((card) => cardLine(board, card)),
    ...(left > 0 ? [`${left} more left out.${more}`] : []),
  ];
}

function checklistLines(checklist: readonly ChecklistItem[]): string[] {
  const long = (text: string) => text.length > CHECKLIST_TEXT;
  const cut = checklist.some((item) => long(oneLine(item.text)));
  const items = checklist.map((item, index) => {
    let text = oneLine(item.text);
    if (long(text)) {
      text = `${text.slice(0, endOfPart(text, CHECKLIST_TEXT))}...`;
    }
    return `${index + 1}. [${item.done ? 'x' : ' '}] ${text}`;
  });
  const note =
    'Some checklist texts are cut. "edit" replaces all texts: do not send a cut text back.';
  return items.length === 0 ? [] : ['checklist:', ...items, ...(cut ? [note] : [])];
}

/** A card (without comments) with very long texts, for example of a file that was written by hand. */
function cutBlock(block: string): string {
  return block.length <= MAX_ANSWER_LENGTH
    ? block
    : `${block.slice(0, MAX_ANSWER_LENGTH).toWellFormed()}\nThe rest of this card is cut: it is too long for one answer. Read the file if you need it.`;
}

function fullCard(board: Board, card: Card, args: GetCardsArgs): string {
  const { descriptionOffset, commentsBefore } = args;
  if (commentsBefore !== undefined) {
    // An older page of comments: the agent has the rest of the card.
    return [cardLine(board, card), ...commentsLines(card, args, MAX_ANSWER_LENGTH)].join('\n');
  }
  const description = descriptionLines(card.description ?? '', descriptionOffset ?? 0);
  // The next part of a description: the agent has the rest of the card.
  if (descriptionOffset !== undefined && descriptionOffset > 0) {
    return [cardLine(board, card), ...description].join('\n');
  }
  const byId = (id: number) => board.cards.filter((other) => other.id === id);
  const parents = card.parent === undefined ? [] : byId(card.parent);
  const blockers = (card.blockedBy ?? []).flatMap(byId);
  const children = childrenOf(board, card.id);
  const { updatedAt, updatedBy } = card;
  const rest = cutBlock(
    [
      cardLine(board, card),
      ...parents.map((parent) => `parent: ${cardLine(board, parent)}`),
      ...cardLines(board, blockers, '').map((text) => `blocked by: ${text}`),
      `created: ${card.createdAt} by ${who(card.createdBy)}`,
      ...(updatedAt === undefined
        ? []
        : [`updated: ${updatedAt}${updatedBy ? ` by ${who(updatedBy)}` : ''}`]),
      ...description,
      ...checklistLines(card.checklist ?? []),
      ...(children.length === 0 ? [] : ['children:']),
      ...cardLines(board, children, ` Use vscode_get_board with "parent": ${card.id}.`),
    ].join('\n'),
  );
  // 200: the last line of the comments.
  const comments = commentsLines(card, args, MAX_ANSWER_LENGTH - rest.length - 200);
  return [rest, ...comments].join('\n');
}

export function cardsText(board: Board, args: GetCardsArgs): string {
  const blocks: string[] = [];
  let length = 0;
  for (const [index, id] of args.ids.entries()) {
    const card = board.cards.find((other) => other.id === id);
    const block = card ? fullCard(board, card, args) : `#${id} does not exist.`;
    length += block.length;
    if (index > 0 && length > MAX_ANSWER_LENGTH) {
      const left = args.ids.slice(index).map((other) => `#${other}`);
      blocks.push(
        `Left out, because the answer would be too long: ${left.join(', ')}. If you need them, ask for these ids only.`,
      );
      break;
    }
    blocks.push(block);
  }
  return blocks.join('\n\n');
}

/** "#12 r:1d2e3f", with the ref of a new card between them. */
function idAndRevision(board: Board, id: number, ref?: string): string {
  const card = board.cards.find((other) => other.id === id);
  return [
    `#${id}`,
    ...(ref === undefined ? [] : [`(ref ${JSON.stringify(ref)})`]),
    ...(card ? [`r:${cardRevision(card)}`] : []),
  ].join(' ');
}

/**
 * One line with the new ids and the new revisions. The new ids are always there, the changed
 * cards as far as they fit.
 */
export function updatedText(board: Board, result: Extract<OperationResult, { ok: true }>): string {
  const added = result.added.map(({ ref, id }) => idAndRevision(board, id, ref));
  const changed: string[] = [];
  let length = added.join(', ').length;
  for (const id of result.changed) {
    const entry = idAndRevision(board, id);
    length += entry.length + 2;
    if (length > MAX_ANSWER_LENGTH) {
      break;
    }
    changed.push(entry);
  }
  const left = result.changed.length - changed.length;
  const more = left === 0 ? '' : `, and ${left} more changed cards left out`;
  return [
    'Saved.',
    ...(added.length === 0 ? [] : [`Added: ${added.join(', ')}.`]),
    ...(changed.length === 0 ? [] : [`Changed: ${changed.join(', ')}${more}.`]),
    `Now: board r:${boardRevision(board)}.`,
  ].join(' ');
}

/** "board" is the board of the file, without the refused changes. */
export function refusedText(
  board: Board,
  { error, stale }: { ok: false; error: string; stale?: number | 'board' },
): string {
  const lines = [`Nothing was changed. ${error}`];
  if (stale === 'board') {
    lines.push(`Now: ${boardHead(board)}`);
  } else if (stale !== undefined) {
    const card = board.cards.find((other) => other.id === stale);
    lines.push(card ? `Now: ${cardLine(board, card)}` : `Card #${stale} does not exist.`);
  }
  lines.push('Do not send the same call again.');
  return lines.join('\n');
}
