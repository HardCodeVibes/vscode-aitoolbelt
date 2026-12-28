// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Messages between the extension and the board view, and the texts of the view. The view uses it in
 * the browser: no node modules and no vscode import.
 */

import { isObject } from './format';
import { parseOperation } from './operationArgs';
import type { BoardFilter } from './tree';
import {
  CARD_PRIORITIES,
  CARD_TYPES,
  LIMITS,
  PRIORITY_LABELS,
  STATUS_LABELS,
  TYPE_LABELS,
  type Board,
  type BoardOperation,
} from './types';

/** What the view remembers per board. It is not in the file. */
export interface BoardViewState {
  filter: BoardFilter;
  collapsed: number[];
  withoutEpicCollapsed: boolean;
}

export type BoardToWebview =
  | {
      type: 'board';
      /** Of the file. The view keeps a typed text only for the same board. */
      uri: string;
      board: Board;
      /** By card id. */
      revisions: Record<string, string>;
      boardRevision: string;
      /** Why the board cannot be changed now, for the user. */
      readOnly?: string;
      /** "outside": agents cannot use this board. It is not in .aitools, and its tab is not shared. */
      access: 'on' | 'off' | 'outside';
      canSend: boolean;
      view: BoardViewState;
    }
  /** "detail" is the finished text for the user. A second line has a technical detail. */
  | { type: 'error'; reason: 'broken' | 'newer' | 'rules' | 'large'; detail: string }
  | { type: 'applied'; request: number; ok: true; added: number[] }
  | {
      type: 'applied';
      request: number;
      ok: false;
      error: string;
      stale?: number | 'board';
      /** It is not known if the file has the change. The view sets it too when no answer comes. */
      mayBeSaved?: true;
    }
  /**
   * "file": the number of the image file. "data" comes only once per file, also when the file has
   * many addresses. Without a number, the image cannot be shown.
   */
  | { type: 'image'; src: string; file?: number; data?: string }
  | { type: 'attached'; request: number; markdown?: string };

export type BoardFromWebview =
  | { type: 'ready' }
  | { type: 'openJson' }
  | { type: 'apply'; request: number; operations: BoardOperation[] }
  | { type: 'openLink'; href: string }
  | { type: 'image'; src: string }
  | { type: 'attachFile'; request: number }
  | { type: 'pasteImage'; request: number; data: string } // base64
  | { type: 'sendToAgent'; id: number }
  | { type: 'view'; view: BoardViewState };

export const MAX_LINK = 4000;
/** A longer search finds nothing that a title search needs. */
export const MAX_SEARCH = 200;
/** The base64 text of the largest image. */
const MAX_BASE64 = Math.ceil(LIMITS.imageBytes / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

type Fields = Record<string, unknown>;

const isWhole = (value: unknown, min: number): boolean =>
  Number.isSafeInteger(value) && (value as number) >= min;

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const isListOf = (value: unknown, max: number, item: (entry: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length <= max && value.every(item);

const isOneOf =
  (known: readonly string[]) =>
  (value: unknown): boolean =>
    known.includes(value as string);

/** The view state is stored, so other fields are refused: they would have no size limit. */
const hasOnly = (value: Fields, names: readonly string[]): boolean =>
  Object.keys(value).every((name) => names.includes(name));

export function isViewState(value: unknown): value is BoardViewState {
  if (!isObject(value) || !hasOnly(value, ['filter', 'collapsed', 'withoutEpicCollapsed'])) {
    return false;
  }
  const { filter, collapsed, withoutEpicCollapsed } = value;
  return (
    isObject(filter) &&
    hasOnly(filter, ['text', 'types', 'priorities', 'blocked']) &&
    isText(filter['text'], MAX_SEARCH) &&
    isListOf(filter['types'], CARD_TYPES.length, isOneOf(CARD_TYPES)) &&
    isListOf(filter['priorities'], CARD_PRIORITIES.length, isOneOf(CARD_PRIORITIES)) &&
    typeof filter['blocked'] === 'boolean' &&
    isListOf(collapsed, LIMITS.cards, (id) => isWhole(id, 1)) &&
    typeof withoutEpicCollapsed === 'boolean'
  );
}

const areOperations = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= LIMITS.operations &&
  value.every((operation) => parseOperation(operation, 'operation', 'user').ok);

export function isBoardMessage(value: unknown): value is BoardFromWebview {
  if (!isObject(value)) {
    return false;
  }
  switch (value['type']) {
    case 'ready':
    case 'openJson':
      return true;
    case 'apply':
      return isWhole(value['request'], 0) && areOperations(value['operations']);
    case 'openLink':
      return isText(value['href'], MAX_LINK);
    case 'image':
      return isText(value['src'], MAX_LINK);
    case 'attachFile':
      return isWhole(value['request'], 0);
    case 'pasteImage':
      return (
        isWhole(value['request'], 0) &&
        isText(value['data'], MAX_BASE64) &&
        BASE64.test(value['data'])
      );
    case 'sendToAgent':
      return isWhole(value['id'], 1);
    case 'view':
      return isViewState(value['view']);
    default:
      return false;
  }
}

/** The only text that a board sends to an agent. It needs a click each time. */
export function sendText(containerPath: string, id: number): string {
  return `Work on card #${id} of the board ${containerPath}. Read it with vscode_get_board_cards.`;
}

/** WebViews cannot call vscode.l10n.t, so the extension sends these texts. */
export const BOARD_STRINGS = [
  ...Object.values(STATUS_LABELS),
  ...Object.values(TYPE_LABELS),
  ...Object.values(PRIORITY_LABELS),
  'Board',
  'Open as JSON',
  // Header.
  'Available to agents',
  'Agents find and change this board with the VS Code bridge. This is no protection for a file in the container: an agent can still read and change it there.',
  'Agents cannot use this board. They can use boards in the ".aitools" folder of a coding environment, and boards that are open as tabs. Possible reasons: this window has no coding environment, the setting "aitoolbelt.openTabs.share" is off, the window is not trusted, or the path has a symbolic link.',
  'New Card',
  'Search cards',
  'Hide {0} cards',
  'Show {0} cards',
  'Priority',
  'All Priorities',
  'Blocked',
  'Show only blocked cards',
  'Show More',
  'Show Less',
  // Rows and cards.
  'Without epic',
  'Cards of {0}',
  'Collapse',
  'Expand',
  '{0} of {1} done',
  'Status of {0}',
  'Add Card',
  'Add a card to {0}',
  '1 more card',
  '{0} more cards',
  'Blocked by {0}',
  'Story points',
  '1 pt',
  '{0} pts',
  'Checklist',
  'Comments',
  // Move menu.
  'Move',
  'Move #{0}',
  'Status',
  'Move Up',
  'Move Down',
  '#{0} moved to {1}, {2}.',
  '#{0} moved up.',
  '#{0} moved down.',
  '#{0} was not moved. {1}',
  // Search result and messages.
  'This board has no cards yet.',
  'No cards found.',
  '1 card found',
  '{0} cards found',
  'Clear Filters',
  'Close',
  'No answer came. Look at the board before you try again: the change may be saved.',
  'The change failed. Look at the board and try again.',
  'This change is not possible. Maybe a text is too long.',
  'Only images up to 5 MB can be pasted.',
  // Dialog.
  'Edit Board',
  'Send to Agent',
  'Your texts are very long. Save or copy them before you go to another tab, or they are lost.',
  'This text can be older than your last one: the last one was too long to be kept.',
  'This is your text. It is not saved. You can copy it.',
  'Close Message',
  'Edit Title',
  'Created by {0}',
  'Updated by {0}',
  'The title or the description of the board was changed meanwhile.',
  'This card was changed meanwhile.',
  'Last change: {0}, {1}.',
  'Keep Mine replaces this:',
  'Keep Mine',
  'Use Theirs',
  'Cancel',
  'Ctrl+Enter or Cmd+Enter',
  'Create',
  'Save',
  'Delete card #{0}? Undo brings it back.',
  'Your text that is not saved is lost.',
  'Delete Card',
  'Delete the comment of {0}? Undo brings it back.',
  'Delete Comment',
  'Your text is not saved, so the agent does not see it. Send the card without it?',
  'You have changes that are not saved. Throw them away?',
  'Keep Editing',
  'Throw Away',
  'This card has children. Move or delete them first.',
  'More Actions',
  'None',
  'This card was deleted.',
  'Your text is still here. You can copy it.',
  'Comment',
  'Title',
  'Type',
  'Parent',
  'Open #{0}',
  'An epic has no parent.',
  'Blocked by',
  'Remove #{0}',
  'Add a card: #id or title',
  'Found cards',
  'This would make a circle.',
  'Description',
  'Edit Description',
  'No description.',
  'Edit Checklist',
  'Item {0} is done',
  'Item {0}',
  'Remove item {0}',
  'A checklist can have at most {0} items.',
  'Add Item',
  'Children',
  'Add Child',
  'Deleted comment',
  '{0}: comment of {1}',
  'edited',
  'Reply to {0}',
  'Reply',
  'Edit',
  'Delete',
  'New comment',
  'Edit comment',
  'This comment was deleted. Your text is still here.',
  'Write a comment (Markdown)',
  'Post as New Comment',
  'Save Comment',
  'Preview',
  'Write',
  'Nothing to show.',
  'Attaching...',
  'Attach File',
  'AI agent',
  'User',
  '{0} of {1} characters',
  'The image could not be read.',
  'The file is attached, but its text field is closed. This is the link:',
  'This card was changed meanwhile. Look at it and try again.',
  'This text may be saved already. Look at the board before you send it again.',
  'Your open card comes back when the file is a valid board again.',
  'Edit Title and Description',
  'This text is too long: {0} of {1} characters.',
  'This text has a control character. Delete it or type the text again.',
  'This text has an invisible character. Delete it or type the text again.',
  'A title is needed.',
  'A card can have at most {0} comments.',
  'does not fit to the children',
  'does not fit to the parent',
  'Card #{0} does not exist any more. Choose another one.',
  'This parent does not fit to the type.',
  'Story points are a number from 0 to {0}.',
  'A board can have at most {0} cards.',
] as const;
export type BoardString = (typeof BOARD_STRINGS)[number];
