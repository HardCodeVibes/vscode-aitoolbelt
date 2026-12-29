// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pure: what the page knows, made from the messages of the extension. */

import type { ApiToWebview } from '../../api/protocol';
import type { ApiOperation, HistoryLine } from '../../api/types';
import type { FieldView } from '../../prompts/protocol';

export type MessageOf<T extends ApiToWebview['type']> = Extract<ApiToWebview, { type: T }>;

export interface ViewState {
  api?: MessageOf<'api'>;
  failure?: MessageOf<'error'> | undefined;
  /** The text of the editor at its start. Later texts go to the editor directly. */
  startText?: string;
  isTooLong: boolean;
  /** The endpoint of the bar. */
  endpointId?: string | undefined;
  operation?: ApiOperation;
  fields: MessageOf<'fields'>;
  isSending: boolean;
  /** "canSend": Send Anyway helps. It does not help for Copy As. */
  emptyFields?: { names: string[]; canSend: boolean } | undefined;
  lines: HistoryLine[];
  entry?: MessageOf<'entry'> | undefined;
  /** Each entry gets a new editor. */
  entryNumber: number;
  isSentOpen: boolean;
  /** The user clicked on this entry of the history. */
  openingId?: string | undefined;
  /** The place of the entry that the user deletes. */
  deletingIndex?: number | undefined;
  /** The user wants to clear the history. The answer to the question is not known. */
  isClearing?: boolean;
  /** This row gets the focus, else the whole history. A new object for each time. */
  focusRow?: { index: number };
}

type ViewAction =
  | ApiToWebview
  | { type: 'typed'; isTooLong: boolean }
  | { type: 'select'; endpointId: string }
  | { type: 'sendClicked' }
  | { type: 'opening'; id: string }
  | { type: 'deleting'; id: string }
  | { type: 'clearing' }
  | { type: 'toggleSent' };

export const START_STATE: ViewState = {
  isTooLong: false,
  fields: { type: 'fields', fields: [], problems: [], scriptsApproved: false },
  isSending: false,
  lines: [],
  entryNumber: 0,
  isSentOpen: false,
};

export function reduce(state: ViewState, action: ViewAction): ViewState {
  switch (action.type) {
    case 'api':
      return { ...state, api: action, failure: undefined };
    case 'error':
      return { ...state, failure: action };
    case 'draft':
    case 'filled':
      return {
        ...state,
        startText: action.text,
        isTooLong: false,
        endpointId: action.endpointId,
        emptyFields: undefined,
      };
    case 'typed':
      return state.isTooLong === action.isTooLong
        ? state
        : { ...state, isTooLong: action.isTooLong };
    case 'select':
      return { ...state, endpointId: action.endpointId };
    case 'info':
      return { ...state, operation: action.operation };
    case 'fields':
      return { ...state, fields: action };
    case 'sendClicked':
      return { ...state, emptyFields: undefined, deletingIndex: undefined };
    case 'sending':
      return { ...state, isSending: action.active };
    case 'emptyFields':
      return { ...state, emptyFields: { names: action.names, canSend: state.isSending } };
    case 'history':
      return withLines(state, action.lines);
    case 'entry':
      return {
        ...state,
        entry: action,
        entryNumber: state.entryNumber + 1,
        // The request of a new response is in the editor already.
        isSentOpen: action.line.id !== '' && action.line.id === state.openingId,
        // The user can have clicked on another one in the meantime.
        openingId: action.line.id === state.openingId ? undefined : state.openingId,
      };
    case 'opening':
      return { ...state, openingId: action.id };
    case 'deleting':
      return { ...state, deletingIndex: state.lines.findIndex(({ id }) => id === action.id) };
    case 'clearing':
      return { ...state, isClearing: true };
    case 'toggleSent':
      return { ...state, isSentOpen: !state.isSentOpen };
    default:
      // Other messages, for example from VS Code itself.
      return state;
  }
}

function withLines(state: ViewState, lines: HistoryLine[]): ViewState {
  const { entry, deletingIndex = -1, isClearing = false } = state;
  const hasFocusRow = deletingIndex >= 0 || (isClearing && lines.length === 0);
  const isGone =
    entry !== undefined && entry.line.id !== '' && !lines.some(({ id }) => id === entry.line.id);
  return {
    ...state,
    lines,
    isClearing: false,
    ...(isGone ? { entry: undefined } : {}),
    ...(!hasFocusRow
      ? {}
      : {
          deletingIndex: undefined,
          focusRow: { index: Math.min(deletingIndex, lines.length - 1) },
        }),
  };
}

/** The .env file of the chosen environment. */
export function dotenvFileOf({ environments }: MessageOf<'api'>): string {
  const { selected = '' } = environments;
  return selected === '' ? '.env' : '.env.' + selected;
}

/** The empty fields of the last send that still have no value. */
export function stillEmpty({
  emptyFields,
  fields,
}: {
  emptyFields?: { names: readonly string[] } | undefined;
  fields: { fields: readonly FieldView[] };
}): string[] {
  return (emptyFields?.names ?? []).filter((name) => {
    const field = fields.fields.find((item) => item.name === name);
    return field !== undefined && isEmpty(field);
  });
}

function isEmpty({ type, status, value }: FieldView): boolean {
  // The value of a file is not known here, and a script can have an empty result.
  return (
    status !== 'ok' || type === 'file' || type === 'upload' || (type === 'script' && value === '')
  );
}
