// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * What the user typed in the dialog of a card and did not save yet, and its rules: which fields are
 * different, the limits, and the operations of a save. Pure: the view uses it in the browser, so no
 * node modules and no vscode import.
 */

import { hasHiddenCharacters } from '../bridge/checks';
import { BAD_IN_LONG_TEXT, isAllowedParent, isObject, smallestChange } from './format';
import type { BoardString, BoardToWebview } from './protocol';
import { childrenOf } from './tree';
import {
  CARD_PRIORITIES,
  CARD_STATUSES,
  CARD_TYPES,
  LIMITS,
  type Board,
  type BoardComment,
  type BoardOperation,
  type Card,
  type CardPriority,
  type CardStatus,
  type CardType,
  type ChecklistItem,
} from './types';

/** All fields that the user can change, as the dialog shows them. */
export interface CardFields {
  title: string;
  description: string;
  type: CardType;
  status: CardStatus;
  priority: CardPriority;
  parent: number | null;
  /** As typed. Empty: no story points. */
  storyPoints: string;
  blockedBy: number[];
  checklist: ChecklistItem[];
}
export type FieldName = keyof CardFields;
/** Fields that show their text first, and a text field only after a click on Edit. */
export type EditorName = 'title' | 'description' | 'checklist';
/** Fields of a card on the board that are saved at once. The others wait for a click on Save. */
export type InstantName = Exclude<FieldName, EditorName>;

export type Target =
  /** An undo can free an id, and then another card can get it. So the time belongs to the card. */
  | { kind: 'card'; id: number; createdAt: string }
  | { kind: 'new'; status: CardStatus; parent?: number }
  /** The title and the description of the board. */
  | { kind: 'board' };

/** A comment that is not sent yet. */
export interface Note {
  kind: 'new' | 'reply' | 'edit';
  text: string;
  /** The comment of a reply or an edit. Its id can come again after a deletion. */
  comment?: { id: number; createdAt: string };
  /**
   * It was sent as a new comment, but it is not known if it is saved. A comment with this id or a
   * higher one came after that.
   */
  sent?: number;
}

export interface Draft {
  target: Target;
  /** What the user saw when the first change was typed. */
  rev?: string;
  changed: Partial<CardFields>;
  open: EditorName[];
  /** By "noteKey". */
  notes: Record<string, Note>;
  /** The changes that the user gave up for the ones of somebody else, the oldest first. */
  kept?: Partial<CardFields>[];
  /** Typed story points of a card on the board, until the field loses the focus. */
  points?: string;
  /** The same as "sent" of a note, for a new card. */
  sent?: number;
  /** The id of the new card, when the view does not have it yet. */
  made?: number;
}

/** A text for the user. The view translates it. */
export interface Text {
  text: BoardString;
  values: (string | number)[];
}
const say = (text: BoardString, ...values: (string | number)[]): Text => ({ text, values });

export const emptyDraft = (target: Target): Draft => ({
  target,
  changed: {},
  open: [],
  notes: {},
});

/** What the board has now for a target. */
export interface Place {
  fields: CardFields;
  rev: string;
  card?: Card;
}

const EMPTY: CardFields = {
  title: '',
  description: '',
  type: 'task',
  status: 'todo',
  priority: 'medium',
  parent: null,
  storyPoints: '',
  blockedBy: [],
  checklist: [],
};

/** A text field in the browser has only this line end. */
const withoutCr = (text: string): string => text.replace(/\r\n?/g, '\n');

export function fieldsOf(card: Card): CardFields {
  return {
    title: card.title,
    description: withoutCr(card.description ?? ''),
    type: card.type,
    status: card.status,
    priority: card.priority,
    parent: card.parent ?? null,
    storyPoints: card.storyPoints === undefined ? '' : String(card.storyPoints),
    blockedBy: card.blockedBy ?? [],
    checklist: (card.checklist ?? []).map(({ text, done }) => ({ text, done })),
  };
}

/** Undefined: the card is gone. */
export function placeOf(
  target: Target,
  state: Pick<Extract<BoardToWebview, { type: 'board' }>, 'board' | 'revisions' | 'boardRevision'>,
): Place | undefined {
  const { board, revisions, boardRevision } = state;
  switch (target.kind) {
    case 'new':
      return {
        fields: { ...EMPTY, status: target.status, parent: target.parent ?? null },
        rev: '',
      };
    case 'board':
      return {
        fields: {
          ...EMPTY,
          title: board.title ?? '',
          description: withoutCr(board.description ?? ''),
        },
        rev: boardRevision,
      };
    case 'card': {
      const card = board.cards.find(({ id }) => id === target.id);
      return card?.createdAt === target.createdAt
        ? { fields: fieldsOf(card), rev: revisions[card.id] ?? '', card }
        : undefined;
    }
  }
}

/** Undefined: no number in the limits. */
function pointsOf(text: string): number | undefined {
  const clean = text.trim();
  const value = /^\d+([.,]\d+)?$/.test(clean) ? Number(clean.replace(',', '.')) : undefined;
  return value !== undefined && value <= LIMITS.storyPoints ? value : undefined;
}

export const pointsProblem = (text: string): Text | undefined =>
  text.trim() !== '' && pointsOf(text) === undefined
    ? say('Story points are a number from 0 to {0}.', LIMITS.storyPoints)
    : undefined;

/** Empty lines are no items. */
const itemsOf = (list: readonly ChecklistItem[]): ChecklistItem[] =>
  list.filter(({ text }) => text.trim() !== '');

function comparable(fields: Partial<CardFields>, name: FieldName): string {
  switch (name) {
    case 'storyPoints': {
      const text = fields.storyPoints ?? '';
      return String(pointsOf(text) ?? text.trim());
    }
    case 'blockedBy':
      return String([...(fields.blockedBy ?? [])].sort((a, b) => a - b));
    case 'checklist':
      return JSON.stringify(itemsOf(fields.checklist ?? []).map(({ text, done }) => [text, done]));
    default:
      return String(fields[name]);
  }
}

const isSame = (a: Partial<CardFields>, b: Partial<CardFields>, name: FieldName): boolean =>
  comparable(a, name) === comparable(b, name);

const FIELD_NAMES = Object.keys(EMPTY) as FieldName[];

function pick(fields: Partial<CardFields>, names: readonly FieldName[]): Partial<CardFields> {
  return Object.fromEntries(
    Object.entries(fields).filter(([name]) => names.includes(name as FieldName)),
  );
}

/** What the dialog shows: the text of the user, else what the board has now. */
export const valuesOf = (draft: Pick<Draft, 'changed'>, place: Place): CardFields => ({
  ...place.fields,
  ...draft.changed,
});

/** Only the fields that the user changed and that are different from the board. */
export function changesOf(draft: Pick<Draft, 'changed'>, place: Place): Partial<CardFields> {
  const { changed } = draft;
  const { type } = valuesOf(draft, place);
  return pick(
    changed,
    FIELD_NAMES.filter(
      (name) =>
        name in changed &&
        !isSame(changed, place.fields, name) &&
        // Only a story has points. They come back when the user takes the story again.
        (name !== 'storyPoints' || type === 'story'),
    ),
  );
}

export const isEmpty = (value: object): boolean => Object.keys(value).length === 0;

function withChanged(draft: Draft, changed: Partial<CardFields>, rev: string): Draft {
  const { rev: old, ...rest } = draft;
  return isEmpty(changed) ? { ...rest, changed } : { ...rest, changed, rev: old ?? rev };
}

export function withField<K extends FieldName>(
  draft: Draft,
  place: Place,
  name: K,
  value: CardFields[K],
): Draft {
  const changed: Partial<CardFields> = { ...draft.changed, [name]: value };
  // An empty line of the checklist is no change, but the user wants to type in it.
  const isBack = name !== 'checklist' && isSame(changed, place.fields, name);
  return withChanged(
    draft,
    isBack
      ? pick(
          changed,
          FIELD_NAMES.filter((other) => other !== name),
        )
      : changed,
    place.rev,
  );
}

/** What a revision covers and the dialog does not show, for example fields of a newer version. */
function restOf(card: Card | undefined): string {
  const known = [...FIELD_NAMES, 'comments', 'updatedAt', 'updatedBy'];
  const rest = Object.entries(card ?? {}).filter(([name]) => !known.includes(name));
  return JSON.stringify(rest.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Nobody else changed the card between "before" and "now", only the user. */
function isOnlyOwn(before: Place, own: Partial<CardFields>, now: Place): boolean {
  const expected = { ...before.fields, ...own };
  if (expected.type !== 'story') {
    expected.storyPoints = '';
  }
  return (
    FIELD_NAMES.every((name) => isSame(expected, now.fields, name)) &&
    restOf(before.card) === restOf(now.card)
  );
}

/** Without the changes that are saved now. What the user typed after the click stays. */
export function withoutSaved(
  draft: Draft,
  saved: Partial<CardFields>,
  before: Place,
  now: Place,
): Draft {
  const rest = FIELD_NAMES.filter(
    (name) => name in draft.changed && !(name in saved && isSame(draft.changed, saved, name)),
  );
  // Texts that were only open are closed too: the user is done.
  const next = { ...withoutChanges(draft), open: draft.open.filter((name) => rest.includes(name)) };
  const rev = isOnlyOwn(before, saved, now) ? now.rev : (draft.rev ?? now.rev);
  return withChanged(next, pick(draft.changed, rest), rev);
}

/** Without all changes of the fields. The comments stay. */
export function withoutChanges(draft: Draft): Draft {
  return withChanged({ ...draft, open: [] }, {}, '');
}

/** Takes the changes of the others. The typed text stays in "kept". */
export function withTheirs(draft: Draft, place: Place): Draft {
  const changes = changesOf(draft, place);
  const next = withoutChanges(draft);
  return isEmpty(changes) ? next : { ...next, kept: [...(draft.kept ?? []), changes] };
}

/** Without one of the kept texts. */
export function withoutKept(draft: Draft, index: number): Draft {
  const { kept = [], ...rest } = draft;
  const left = kept.filter((_, other) => other !== index);
  return left.length === 0 ? rest : { ...rest, kept: left };
}

/**
 * For a new board: when it has all typed texts already, they are no changes any more, and their old
 * revision must not make a conflict. This happens when a save worked, but its answer did not come.
 */
export function withoutSame(draft: Draft, now: Place): Draft {
  const { rev, ...rest } = draft;
  if (rev === undefined || draft.target.kind === 'new' || !isEmpty(changesOf(draft, now))) {
    return draft;
  }
  const { checklist } = draft.changed;
  // The user wants to type in an empty item.
  const hasEmptyItem = checklist && itemsOf(checklist).length < checklist.length;
  return withChanged(rest, hasEmptyItem ? { checklist } : {}, now.rev);
}

/**
 * After a change of the user that is saved at once, like the status or a checked item. An open text
 * follows to the new revision: the user knows the own change, so it is no conflict.
 *
 * It does not follow when somebody else changed the card:
 * - before it: then "before" is not what the user saw at the first typed letter;
 * - together with it: then "now" has more than the own change.
 */
export function withOwnChange(
  draft: Draft,
  before: Place,
  own: Partial<CardFields>,
  now: Place,
): Draft {
  return draft.rev === before.rev && isOnlyOwn(before, own, now)
    ? { ...draft, rev: now.rev }
    : draft;
}

// ---------- comments ----------

export function noteKey({ kind, comment }: Pick<Note, 'kind' | 'comment'>): string {
  return comment === undefined ? kind : `${kind}:${comment.id}:${comment.createdAt}`;
}

export interface CommentRow {
  comment: BoardComment;
  /** 1 is the first level. */
  level: number;
  /** The comment that this one answers. */
  parent?: BoardComment;
}

/** All comments in the order of the tree. No recursion: a file can have 500 levels. */
export function commentRows(card: Card | undefined): CommentRow[] {
  const rows: CommentRow[] = [];
  const open: CommentRow[] = (card?.comments ?? []).map((comment) => ({ comment, level: 1 }));
  open.reverse();
  for (let row = open.pop(); row; row = open.pop()) {
    rows.push(row);
    const { comment: parent, level } = row;
    open.push(
      ...parent.replies.map((comment) => ({ comment, level: level + 1, parent })).reverse(),
    );
  }
  return rows;
}

/** Undefined: the comment of the note is deleted, or another comment has its id now. */
export function commentOf(note: Note, card: Card | undefined): BoardComment | undefined {
  return commentRows(card).find(
    ({ comment }) =>
      comment.id === note.comment?.id &&
      comment.createdAt === note.comment.createdAt &&
      comment.deleted !== true,
  )?.comment;
}

/** The note has a text that would be lost. */
export function isTyped(note: Note, card: Card | undefined): boolean {
  return (
    note.text.trim() !== '' &&
    !(note.kind === 'edit' && withoutCr(commentOf(note, card)?.text ?? '') === note.text)
  );
}

function hasPoints({ points }: Draft, place: Place | undefined): boolean {
  return (
    points !== undefined &&
    (!place ||
      (place.fields.type === 'story' &&
        !isSame({ storyPoints: points }, place.fields, 'storyPoints')))
  );
}

/** The user typed or chose something that is not saved. */
export function hasText(draft: Draft, place: Place | undefined): boolean {
  return (
    (draft.kept ?? []).length > 0 ||
    hasPoints(draft, place) ||
    !isEmpty(place ? changesOf(draft, place) : draft.changed) ||
    Object.values(draft.notes).some((note) => isTyped(note, place?.card))
  );
}

// ---------- texts that were sent, and nobody knows if they are saved ----------

/** The card of the user that a "Create" made, whose answer never came. */
export function createdCard(draft: Draft, board: Board): Card | undefined {
  const { target, changed, sent, made } = draft;
  if (made !== undefined) {
    return board.cards.find(({ id }) => id === made);
  }
  return target.kind === 'new' && sent !== undefined
    ? board.cards.find(
        ({ id, title, createdBy }) =>
          id >= sent && title === changed.title && createdBy.kind === 'user',
      )
    : undefined;
}

/** The user typed something else after the click on Create. */
export const hasNewerText = (draft: Draft, sent: Partial<CardFields>): boolean =>
  (['title', 'description'] as const).some((name) => !isSame(draft.changed, sent, name));

/** What the new card does not have: the user typed it after the click on Create. */
export function restOfNew(draft: Draft, target: Target, now: Place): Draft {
  const open = (['title', 'description'] as const).filter(
    (name) => name in draft.changed && !isSame(draft.changed, now.fields, name),
  );
  return withChanged({ ...emptyDraft(target), open }, pick(draft.changed, open), now.rev);
}

/** The comment of the note is on the card, but its answer never came. */
export function isPosted(note: Note, card: Card): boolean {
  const { sent, text } = note;
  const above = commentOf(note, card)?.id;
  return (
    sent !== undefined &&
    commentRows(card).some(
      ({ comment, parent }) =>
        comment.id >= sent &&
        comment.createdBy.kind === 'user' &&
        withoutCr(comment.text) === text &&
        parent?.id === above,
    )
  );
}

export const nextCommentId = (card: Card): number =>
  commentRows(card).reduce((next, { comment }) => Math.max(next, comment.id + 1), 1);

// ---------- rules ----------

function lengthProblem(text: string, max: number): Text | undefined {
  return text.length > max
    ? say('This text is too long: {0} of {1} characters.', text.length, max)
    : undefined;
}

function longTextProblem(text: string, max: number): Text | undefined {
  return (
    lengthProblem(text, max) ??
    (BAD_IN_LONG_TEXT.test(text)
      ? say('This text has a control character. Delete it or type the text again.')
      : undefined)
  );
}

const HIDDEN = say('This text has an invisible character. Delete it or type the text again.');

function titleProblem(title: string, isNeeded: boolean): Text | undefined {
  if (title.trim() === '' && (isNeeded || title !== '')) {
    return say('A title is needed.');
  }
  return lengthProblem(title, LIMITS.title) ?? (hasHiddenCharacters(title) ? HIDDEN : undefined);
}

/** Why a comment cannot be sent. An empty one has no problem to show. */
export function noteProblem(note: Note, card: Card | undefined): Text | undefined {
  return (
    longTextProblem(note.text, LIMITS.comment) ??
    (note.kind === 'edit' && commentOf(note, card) ? undefined : commentsProblem(card))
  );
}

/** Why the card cannot get one more comment. */
export function commentsProblem(card: Card | undefined): Text | undefined {
  return commentRows(card).length >= LIMITS.comments
    ? say('A card can have at most {0} comments.', LIMITS.comments)
    : undefined;
}

/** The cards that wait for this card, also over other cards. As blockers they make a circle. */
export function waitingFor(board: Board, id: number): ReadonlySet<number> {
  const waiting = new Map<number, number[]>();
  for (const card of board.cards) {
    for (const blocker of card.blockedBy ?? []) {
      waiting.set(blocker, [...(waiting.get(blocker) ?? []), card.id]);
    }
  }
  // The set grows while the loop runs.
  const found = new Set([id]);
  for (const next of found) {
    waiting.get(next)?.forEach((other) => found.add(other));
  }
  return found;
}

export interface TypeChoice {
  type: CardType;
  /** Why the user cannot choose it. */
  reason?: Text;
}

/** The types that fit to the parent and to the children. "id" is undefined for a new card. */
export function typeChoices(
  board: Board,
  id: number | undefined,
  parent: number | null,
): TypeChoice[] {
  const above = board.cards.find((card) => card.id === parent);
  const children = id === undefined ? [] : childrenOf(board, id);
  return CARD_TYPES.map((type) => {
    if (children.some((child) => !isAllowedParent(child.type, type))) {
      return { type, reason: say('does not fit to the children') };
    }
    if (above && !isAllowedParent(type, above.type)) {
      return { type, reason: say('does not fit to the parent') };
    }
    return { type };
  });
}

export function parentChoices(board: Board, id: number | undefined, type: CardType): Card[] {
  return board.cards.filter((card) => card.id !== id && isAllowedParent(type, card.type));
}

/** Why a save is not possible, by field. "card" is about the card as a whole. */
export function problemsOf(
  draft: Draft,
  place: Place,
  board: Board,
): Partial<Record<FieldName | 'card', Text>> {
  const { kind } = draft.target;
  const values = valuesOf(draft, place);
  const changes = changesOf(draft, place);
  const isNew = kind === 'new';

  const checkParent = (): Text | undefined => {
    const { parent, type } = values;
    if (parent === null) {
      return undefined;
    }
    const above = board.cards.find(({ id }) => id === parent);
    return !above
      ? say('Card #{0} does not exist any more. Choose another one.', parent)
      : isAllowedParent(type, above.type)
        ? undefined
        : say('This parent does not fit to the type.');
  };
  const checkList = (): Text | undefined => {
    const items = itemsOf(changes.checklist ?? []);
    if (items.length > LIMITS.checklist) {
      return say('A checklist can have at most {0} items.', LIMITS.checklist);
    }
    const long = items.find(({ text }) => text.length > LIMITS.checklistText);
    return (
      (long && lengthProblem(long.text, LIMITS.checklistText)) ??
      (items.some(({ text }) => hasHiddenCharacters(text)) ? HIDDEN : undefined)
    );
  };

  const found: Partial<Record<FieldName | 'card', Text | undefined>> = {
    title:
      isNew || changes.title !== undefined
        ? titleProblem(values.title, kind !== 'board')
        : undefined,
    description:
      changes.description === undefined
        ? undefined
        : longTextProblem(changes.description, LIMITS.description),
    checklist: checkList(),
    ...(isNew
      ? {
          storyPoints: pointsProblem(changes.storyPoints ?? ''),
          parent: checkParent(),
          card:
            board.cards.length >= LIMITS.cards
              ? say('A board can have at most {0} cards.', LIMITS.cards)
              : undefined,
        }
      : {}),
  };
  return Object.fromEntries(Object.entries(found).filter(([, text]) => text !== undefined));
}

/** What Save and Create send. */
export function operationOf(draft: Draft, place: Place, rev = draft.rev): BoardOperation {
  const { target } = draft;
  const { title, description, checklist, storyPoints } = changesOf(draft, place);
  const seen = rev === undefined ? {} : { rev };
  const texts = {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  };
  switch (target.kind) {
    case 'board':
      return { op: 'board', ...seen, ...texts };
    case 'new': {
      const { type, status, priority, parent, title: name } = valuesOf(draft, place);
      const points = pointsOf(storyPoints ?? '');
      return {
        op: 'add',
        type,
        title: name,
        status,
        priority,
        ...(parent === null ? {} : { parent }),
        ...(points === undefined ? {} : { storyPoints: points }),
        ...(description === undefined ? {} : { description }),
      };
    }
    case 'card':
      return {
        op: 'edit',
        id: target.id,
        ...seen,
        ...texts,
        ...(checklist === undefined ? {} : { checklist: itemsOf(checklist) }),
      };
  }
}

/** The change of one field that is saved at once. "own" has only this field. */
export function fieldOperation(
  id: number,
  rev: string,
  own: Partial<Pick<CardFields, InstantName>>,
): BoardOperation {
  const { status, parent, type, priority, blockedBy, storyPoints } = own;
  if (status !== undefined || parent !== undefined) {
    return {
      op: 'move',
      id,
      rev,
      ...(status === undefined ? {} : { status }),
      ...(parent === undefined ? {} : { parent }),
    };
  }
  return {
    op: 'edit',
    id,
    rev,
    ...(type === undefined ? {} : { type }),
    ...(priority === undefined ? {} : { priority }),
    ...(blockedBy === undefined ? {} : { blockedBy }),
    ...(storyPoints === undefined ? {} : { storyPoints: pointsOf(storyPoints) ?? null }),
  };
}

// ---------- places in a text ----------

/**
 * Where a place of a text is after a change. "side" counts when the new text comes exactly there:
 * "before" stays in front of it.
 */
export function movedPosition(
  before: string,
  after: string,
  position: number,
  side: 'before' | 'after',
): number {
  const change = smallestChange(before, after);
  if (!change || position < change.start || (position === change.start && side === 'before')) {
    return position;
  }
  return position >= change.end
    ? position + after.length - before.length
    : change.start + change.text.length;
}

// ---------- the stored draft ----------

type Check = (value: unknown) => boolean;

const isText: Check = (value) => typeof value === 'string';
const isId: Check = (value) => Number.isSafeInteger(value) && (value as number) > 0;
const isListOf =
  (item: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(item);
const isOneOf =
  (known: readonly unknown[]): Check =>
  (value) =>
    known.includes(value);
const isOptional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);

const FIELD_CHECKS: Readonly<Record<FieldName, Check>> = {
  title: isText,
  description: isText,
  type: isOneOf(CARD_TYPES),
  status: isOneOf(CARD_STATUSES),
  priority: isOneOf(CARD_PRIORITIES),
  parent: (value) => value === null || isId(value),
  storyPoints: isText,
  blockedBy: isListOf(isId),
  checklist: isListOf(
    (item) => isObject(item) && isText(item['text']) && typeof item['done'] === 'boolean',
  ),
};

const areFields: Check = (value) =>
  isObject(value) &&
  Object.entries(value).every(
    ([name, field]) => name in FIELD_CHECKS && FIELD_CHECKS[name as FieldName](field),
  );

function isTarget(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  switch (value['kind']) {
    case 'card':
      return isId(value['id']) && isText(value['createdAt']);
    case 'new':
      return isOneOf(CARD_STATUSES)(value['status']) && isOptional(isId)(value['parent']);
    default:
      return value['kind'] === 'board';
  }
}

const isNote: Check = (value) =>
  isObject(value) &&
  isText(value['text']) &&
  isOptional(isId)(value['sent']) &&
  (value['kind'] === 'new'
    ? value['comment'] === undefined
    : isOneOf(['reply', 'edit'])(value['kind']) &&
      isObject(value['comment']) &&
      isId(value['comment']['id']) &&
      isText(value['comment']['createdAt']));

/** Another version of the extension can have stored something else. */
export function isDraft(value: unknown): value is Draft {
  return (
    isObject(value) &&
    isTarget(value['target']) &&
    isOptional(isText)(value['rev']) &&
    areFields(value['changed']) &&
    isListOf(isOneOf(['title', 'description', 'checklist']))(value['open']) &&
    isObject(value['notes']) &&
    Object.values(value['notes']).every(isNote) &&
    isOptional(isListOf(areFields))(value['kept']) &&
    isOptional(isText)(value['points']) &&
    isOptional(isId)(value['sent']) &&
    isOptional(isId)(value['made'])
  );
}
