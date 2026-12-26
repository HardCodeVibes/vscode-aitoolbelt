// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Types, limits and labels of the Kanban boards (.ai-board). Imports nothing. */

export const BOARD_EXTENSION = '.ai-board';
export const BOARD_VIEW_TYPE = 'aitoolbelt.board';

export const CARD_TYPES = ['epic', 'story', 'bug', 'task'] as const;
export const CARD_STATUSES = ['todo', 'in-progress', 'in-review', 'done'] as const;
export const CARD_PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

export type CardType = (typeof CARD_TYPES)[number];
export type CardStatus = (typeof CARD_STATUSES)[number];
export type CardPriority = (typeof CARD_PRIORITIES)[number];

export const STATUS_LABELS = {
  todo: 'TODOs',
  'in-progress': 'In Progress',
  'in-review': 'In Review',
  done: 'Done',
} as const satisfies Record<CardStatus, string>;

export const TYPE_LABELS = {
  epic: 'Epic',
  story: 'Story',
  bug: 'Bug',
  task: 'Task',
} as const satisfies Record<CardType, string>;

export const PRIORITY_LABELS = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
} as const satisfies Record<CardPriority, string>;

/** What an agent may do. Everything else is only for the user. */
export const AGENT_OPERATIONS = [
  'add',
  'edit',
  'move',
  'check',
  'comment',
  'delete',
  'board',
] as const;

/** The folder in the container with all boards that agents can use. */
export const AITOOLS_CONTAINER_FOLDER = '/workspace/.aitools';
/** Characters of the path of a board that an agent names. */
export const MAX_PATH_LENGTH = 1000;

export const LIMITS = {
  fileBytes: 5 * 1024 * 1024,
  cards: 2000,
  title: 200,
  description: 20_000,
  comment: 10_000,
  /** Items of one card. */
  checklist: 50,
  checklistText: 500,
  /** Of a user or an agent. */
  name: 100,
  /** Comments of one card, with all replies. */
  comments: 500,
  storyPoints: 1000,
  imageBytes: 5 * 1024 * 1024,
  /** Different image files that one tab shows, and their size together. */
  images: 50,
  imagesBytes: 25 * 1024 * 1024,
  /** Different addresses of images that the view asks for. Many can lead to the same file. */
  imageLinks: 200,
  /** A file that is copied next to a board. A linked file has no limit. */
  attachBytes: 20 * 1024 * 1024,
  boards: 200,
  /** Operations of one tool call. */
  operations: 50,
} as const;

/** The limit of a board file for the texts, in MB. */
export const FILE_MB = LIMITS.fileBytes / 1024 / 1024;

export interface Actor {
  kind: 'user' | 'agent';
  name: string;
}

export interface ChecklistItem {
  text: string;
  done: boolean;
}

export interface BoardComment {
  id: number;
  text: string;
  deleted?: true;
  createdAt: string;
  createdBy: Actor;
  updatedAt?: string;
  updatedBy?: Actor;
  replies: BoardComment[];
}

export interface Card {
  id: number;
  type: CardType;
  title: string;
  status: CardStatus;
  priority: CardPriority;
  parent?: number;
  storyPoints?: number;
  blockedBy?: number[];
  description?: string;
  checklist?: ChecklistItem[];
  comments?: BoardComment[];
  createdAt: string;
  createdBy: Actor;
  updatedAt?: string;
  updatedBy?: Actor;
}

export interface Board {
  version: 1;
  title?: string;
  description?: string;
  agentAccess: boolean;
  nextId: number;
  cards: Card[];
}

/** A card id, or the "ref" of an "add" earlier in the same call. */
export type CardRef = number | string;

export type AddOperation = {
  op: 'add';
  ref?: string;
  type: CardType;
  title: string;
  status?: CardStatus;
  priority?: CardPriority;
  parent?: CardRef;
  storyPoints?: number;
  blockedBy?: CardRef[];
  description?: string;
  checklist?: { text: string; done?: boolean }[];
};

export type EditOperation = {
  op: 'edit';
  id: number;
  rev?: string;
  title?: string;
  description?: string;
  type?: CardType;
  priority?: CardPriority;
  storyPoints?: number | null;
  blockedBy?: CardRef[];
  checklist?: { text: string; done?: boolean }[];
};

export type MoveOperation = {
  op: 'move';
  id: number;
  rev?: string;
  status?: CardStatus;
  parent?: CardRef | null;
  before?: number;
  after?: number;
};

export type BoardOperation =
  | AddOperation
  | EditOperation
  | MoveOperation
  /** item: 1 is the first one. */
  | { op: 'check'; id: number; rev?: string; item: number; done: boolean }
  | { op: 'comment'; id: number; text: string; replyTo?: number }
  | { op: 'delete'; id: number; rev?: string; comments?: number }
  | { op: 'board'; rev?: string; title?: string; description?: string }
  /** Only the user. */
  | { op: 'editComment'; id: number; comment: number; text: string }
  /** Only the user. */
  | { op: 'deleteComment'; id: number; comment: number }
  /** Only the user. */
  | { op: 'access'; value: boolean };

/** Why something did not work. The text for the user comes from the code, see problemTexts.ts. */
export type ProblemCode =
  // The board file and the open document.
  | 'broken'
  | 'newer'
  | 'rules'
  | 'large'
  | 'typing'
  | 'untrusted'
  | 'missing'
  | 'encoding'
  | 'wrongPlace'
  | 'exists'
  // The save.
  | 'tooLarge'
  | 'changedOnDisk'
  | 'notSaved'
  | 'needsRevert'
  | 'stillUnsaved'
  | 'mixed'
  | 'unclear'
  // The operations.
  | 'stale'
  | 'notFound'
  | 'comment'
  | 'limit'
  | 'title'
  | 'parent'
  | 'circle'
  | 'children'
  | 'storyPoints'
  | 'permission'
  | 'ref'
  | 'position'
  | 'checklist'
  | 'revMissing'
  | 'invalid';

export interface Problem {
  code: ProblemCode;
  /** The card. */
  id?: number;
  limit?: number;
}

export type OperationResult =
  | { ok: true; board: Board; added: { ref?: string; id: number }[]; changed: number[] }
  | (Problem & {
      ok: false;
      /** English, for agents. */
      error: string;
      /** English, about a broken file. It helps to repair it. */
      detail?: string;
      stale?: number | 'board';
    });
