// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The check of one operation of a board: from an agent or from the WebView. applyOperations trusts
 * the types of the values, so every field is checked here. Errors name the field. The messages of
 * the WebView use it: no node modules and no vscode import.
 */

import { type Parsed, hasHiddenCharacters, unknownKeys } from '../bridge/checks';
import { BAD_IN_LONG_TEXT } from './format';
import {
  AGENT_OPERATIONS,
  CARD_PRIORITIES,
  CARD_STATUSES,
  CARD_TYPES,
  LIMITS,
  type BoardOperation,
} from './types';

/** A temporary name of a new card. */
const MAX_REF_LENGTH = 50;
/** A revision has 6 characters. A wrong one is "old" for applyOperations. */
const MAX_REV_LENGTH = 20;
/** Unknown field names in an error: how many, and how long each. */
const NAMED_FIELDS = 3;
const NAMED_LENGTH = 40;

/** A wrong argument. The checks throw it, and "parsed" turns it into a result. */
export class ArgumentError extends Error {}

export function parsed<T>(read: () => T): Parsed<T> {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    if (error instanceof ArgumentError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

type Check<T = unknown> = (value: unknown, where: string) => T;

export function readObject(
  value: unknown,
  where: string,
  allowed: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ArgumentError(`${where} must be an object.`);
  }
  const object = value as Record<string, unknown>;
  const extra = unknownKeys(object, allowed);
  if (extra.length > 0) {
    const names = extra
      .slice(0, NAMED_FIELDS)
      .map((name) => (name.length > NAMED_LENGTH ? `${name.slice(0, NAMED_LENGTH)}...` : name));
    const more = extra.length - names.length;
    throw new ArgumentError(
      `${where}: unknown field: ${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
    );
  }
  return object;
}

export const wholeNumber =
  (min: number): Check<number> =>
  (value, where) => {
    if (!Number.isSafeInteger(value) || (value as number) < min) {
      throw new ArgumentError(`${where} must be a whole number from ${min}.`);
    }
    return value as number;
  };

export const flag: Check<boolean> = (value, where) => {
  if (typeof value !== 'boolean') {
    throw new ArgumentError(`${where} must be true or false.`);
  }
  return value;
};

export const choice =
  <T extends string>(choices: readonly T[]): Check<T> =>
  (value, where) => {
    const found = choices.find((known) => known === value);
    if (found === undefined) {
      throw new ArgumentError(`${where} must be one of: ${choices.join(', ')}.`);
    }
    return found;
  };

export const list =
  <T>(min: number, max: number, item: Check<T>): Check<T[]> =>
  (value, where) => {
    if (!Array.isArray(value) || value.length < min || value.length > max) {
      throw new ArgumentError(`${where} must be a list with ${min} to ${max} entries.`);
    }
    return (value as unknown[]).map((entry, index) => item(entry, `${where}[${index}]`));
  };

/** One line of text. With min 0 it can be empty. */
export const line =
  (min: 0 | 1, max: number): Check<string> =>
  (value, where) => {
    if (
      typeof value !== 'string' ||
      (min === 1 && value.trim() === '') ||
      value.length > max ||
      hasHiddenCharacters(value)
    ) {
      throw new ArgumentError(
        `${where} must be one line of text with ${min} to ${max} characters, without control or invisible characters.`,
      );
    }
    return value;
  };

/** A text with line breaks and tabs. With min 0 it can be empty. */
export const longText =
  (min: 0 | 1, max: number): Check<string> =>
  (value, where) => {
    if (
      typeof value !== 'string' ||
      (min === 1 && value.trim() === '') ||
      value.length > max ||
      BAD_IN_LONG_TEXT.test(value)
    ) {
      throw new ArgumentError(
        `${where} must be a text with ${min} to ${max} characters, without control characters.`,
      );
    }
    return value;
  };

const orNull =
  <T>(check: Check<T>): Check<T | null> =>
  (value, where) =>
    value === null ? null : check(value, where);

const cardId = wholeNumber(1);
const ref = line(1, MAX_REF_LENGTH);
const cardRef: Check<number | string> = (value, where) =>
  typeof value === 'string' ? ref(value, where) : cardId(value, where);
const blockedBy = list(0, LIMITS.cards, cardRef);

const storyPoints: Check<number> = (value, where) => {
  if (typeof value !== 'number' || !(value >= 0 && value <= LIMITS.storyPoints)) {
    throw new ArgumentError(`${where} must be a number from 0 to ${LIMITS.storyPoints}.`);
  }
  return value;
};

const checklist = list(0, LIMITS.checklist, (value, where) => {
  const item = readObject(value, where, ['text', 'done']);
  const text = line(1, LIMITS.checklistText)(item['text'], `${where}.text`);
  return item['done'] === undefined
    ? { text }
    : { text, done: flag(item['done'], `${where}.done`) };
});

const title = line(1, LIMITS.title);
const description = longText(0, LIMITS.description);
const commentText = longText(1, LIMITS.comment);
const rev = line(1, MAX_REV_LENGTH);
const type = choice(CARD_TYPES);
const status = choice(CARD_STATUSES);
const priority = choice(CARD_PRIORITIES);

interface Fields {
  required: Record<string, Check>;
  optional: Record<string, Check>;
  /** Fields that an agent cannot leave out. */
  agent?: readonly string[];
}

const OPERATIONS: Readonly<Record<BoardOperation['op'], Fields>> = {
  add: {
    required: { type, title },
    optional: {
      ref,
      status,
      priority,
      parent: cardRef,
      storyPoints,
      blockedBy,
      description,
      checklist,
    },
  },
  edit: {
    required: { id: cardId },
    optional: {
      rev,
      title,
      description,
      type,
      priority,
      storyPoints: orNull(storyPoints),
      blockedBy,
      checklist,
    },
    agent: ['rev'],
  },
  move: {
    required: { id: cardId },
    optional: { rev, status, parent: orNull(cardRef), before: cardId, after: cardId },
    agent: ['rev'],
  },
  check: {
    required: { id: cardId, item: wholeNumber(1), done: flag },
    optional: { rev },
    agent: ['rev'],
  },
  comment: { required: { id: cardId, text: commentText }, optional: { replyTo: cardId } },
  delete: {
    required: { id: cardId },
    optional: { rev, comments: wholeNumber(0) },
    agent: ['rev', 'comments'],
  },
  board: {
    required: {},
    optional: { rev, title: line(0, LIMITS.title), description },
    agent: ['rev'],
  },
  editComment: { required: { id: cardId, comment: cardId, text: commentText }, optional: {} },
  deleteComment: { required: { id: cardId, comment: cardId }, optional: {} },
  access: { required: { value: flag }, optional: {} },
};

const USER_OPERATIONS = Object.keys(OPERATIONS) as BoardOperation['op'][];

function readOperation(value: unknown, where: string, allowed: 'agent' | 'user'): BoardOperation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ArgumentError(`${where} must be an object.`);
  }
  const given = value as Record<string, unknown>;
  const names: readonly BoardOperation['op'][] =
    allowed === 'agent' ? AGENT_OPERATIONS : USER_OPERATIONS;
  const op = choice(names)(given['op'], `${where}.op`);
  const { required, optional, agent = [] } = OPERATIONS[op];
  const checks = { ...required, ...optional };
  readObject(value, where, ['op', ...Object.keys(checks)]);
  const needed = [...Object.keys(required), ...(allowed === 'agent' ? agent : [])];
  const operation: Record<string, unknown> = { op };
  for (const [name, check] of Object.entries(checks)) {
    if (given[name] !== undefined) {
      operation[name] = check(given[name], `${where}.${name}`);
    } else if (needed.includes(name)) {
      throw new ArgumentError(`${where}.${name} is missing.`);
    }
  }
  return operation as BoardOperation;
}

/**
 * "where" names the operation in errors, for example "operations[2]". An agent cannot use the
 * operations of the user and must send the revision. The user can leave it out.
 */
export function parseOperation(
  value: unknown,
  where: string,
  allowed: 'agent' | 'user',
): Parsed<BoardOperation> {
  return parsed(() => readOperation(value, where, allowed));
}
