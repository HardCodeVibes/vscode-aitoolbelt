// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the WebView of the API client, and its texts. Pure module. */

import type { FieldView } from '../prompts/protocol';
import { COPY_FORMATS, type CopyFormat } from './copyAs/formats';
import type { ResponseText, SaveChoice } from './responseView';
import { type ApiInfo, type ApiOperation, ENTRY_ID, type HistoryLine } from './types';

export const API_CLIENT_VIEW_TYPE = 'aitoolbelt.apiClient';

/** A longer request text is ignored, so the view must not send one. */
export const MAX_TEXT_LENGTH = 1_000_000;
/** Names, addresses and ids of endpoints. */
const MAX_NAME_LENGTH = 10_000;
const SAVE_CHOICES: readonly unknown[] = ['all', 'headers', 'body'] satisfies SaveChoice[];

export type ApiToWebview =
  | {
      type: 'api';
      /** "problems" are English details: show them below a translated line. */
      info: ApiInfo;
      /** The chosen server. '' = there is none. It can be an own address that is not in the list. */
      server: string;
      trusted: boolean;
      /** Requests start on the remote machine. */
      remote: boolean;
      copyFormat: CopyFormat;
      /**
       * The .env files. '' is the file ".env" (Default). "selected" can be a name that is not in the list:
       * its file was deleted. Without it, the user must choose.
       */
      environments: { names: string[]; selected?: string };
      /** The text of the file is broken: this is the last good list. "message" is an English detail. */
      stale?: { message: string; line?: number };
    }
  /** "message" is an English detail: show it below a translated line for the reason. */
  | { type: 'error'; reason: 'syntax' | 'notOpenApi' | 'tooBig'; message: string; line?: number }
  /** The whole text, at the start and after "useEntry". */
  | {
      type: 'draft';
      text: string;
      endpointId?: string;
      /** The user did not change the text of the endpoint: a click on another one may replace it. */
      isFilled?: true;
    }
  | { type: 'filled'; text: string; endpointId: string }
  | { type: 'info'; operation: ApiOperation }
  | {
      type: 'fields';
      /** The value of "secret", "dotenv" and "env" is always ''. The status says if there is one. */
      fields: FieldView[];
      problems: { line: number; message: string }[];
      scriptsApproved: boolean;
    }
  | { type: 'sending'; active: boolean }
  /** The send stopped. */
  | { type: 'emptyFields'; names: string[] }
  /** The newest entry first. */
  | { type: 'history'; lines: HistoryLine[] }
  | {
      type: 'entry';
      /** With the id '' the entry could not be stored: it has no actions. */
      line: HistoryLine;
      request: string;
      /** Status line and headers. '' after an error. */
      head: string;
      body?: ResponseText;
      /** The ending of a file with the body, for example ".json". */
      bodyEnding?: string;
      /** Translated, can have several lines. */
      error?: string;
    };

export type ApiFromWebview =
  | { type: 'ready' | 'openText' | 'cancel' | 'clearHistory' | 'approveScripts' }
  | { type: 'edit'; text: string }
  | { type: 'copyAs'; format: CopyFormat; text: string }
  | { type: 'fill' | 'info'; endpointId: string }
  /** '' = the first server of the file. */
  | { type: 'setServer'; url: string }
  /** Also for secrets. Their value never comes back. '' deletes a secret. */
  | { type: 'setValue'; name: string; value: string }
  /** A name of the list of "api". */
  | { type: 'setEnvironment'; name: string }
  | { type: 'choosePath' | 'runScript' | 'cancelScript'; name: string }
  | { type: 'send'; text: string; allowEmpty: boolean }
  | { type: 'openEntry' | 'deleteEntry' | 'useEntry' | 'openResponse'; id: string }
  | { type: 'save'; id: string; choice: SaveChoice };

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

function isName(value: unknown): value is string {
  return isText(value, MAX_NAME_LENGTH) && value !== '';
}

function isEntryId(value: unknown): value is string {
  return typeof value === 'string' && ENTRY_ID.test(value);
}

export function isApiMessage(value: unknown): value is ApiFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'openText':
    case 'cancel':
    case 'clearHistory':
    case 'approveScripts':
      return true;
    case 'edit':
      return isText(message['text'], MAX_TEXT_LENGTH);
    case 'copyAs':
      return (
        (COPY_FORMATS as readonly unknown[]).includes(message['format']) &&
        isText(message['text'], MAX_TEXT_LENGTH)
      );
    case 'fill':
    case 'info':
      return isName(message['endpointId']);
    case 'setServer':
      return isText(message['url'], MAX_NAME_LENGTH) && !/\p{Cc}/u.test(message['url']);
    case 'setValue':
      return isName(message['name']) && isText(message['value'], MAX_TEXT_LENGTH);
    case 'setEnvironment':
      return isText(message['name'], MAX_NAME_LENGTH);
    case 'choosePath':
    case 'runScript':
    case 'cancelScript':
      return isName(message['name']);
    case 'send':
      return isText(message['text'], MAX_TEXT_LENGTH) && typeof message['allowEmpty'] === 'boolean';
    case 'openEntry':
    case 'deleteEntry':
    case 'useEntry':
    case 'openResponse':
      return isEntryId(message['id']);
    case 'save':
      return isEntryId(message['id']) && SAVE_CHOICES.includes(message['choice']);
    default:
      return false;
  }
}

/** All texts of the view (translated by the extension). */
export const API_STRINGS = [
  // Header
  'Server',
  'Other...',
  'Address of the server',
  'Environment',
  'Default',
  'Choose...',
  'Requests start on the remote machine. localhost is that machine.',
  'Trust this folder to send requests.',
  // Problems of the file
  'This is not an OpenAPI file.',
  'The file has an error.',
  'The file is too big.',
  'Line {0}: {1}',
  'The file has an error. The list shows the last version that could be read.',
  'Some endpoints are not in the list.',
  'Some parts of this endpoint cannot be read.',
  'Open as Text',
  // Endpoints
  'Endpoints',
  '{0} endpoints',
  '1 endpoint',
  'Search endpoints',
  'No endpoints found.',
  'Other',
  'Deprecated',
  'Double-click or press Enter to fill the request.',
  'Fill Request',
  'Show Details',
  'Details',
  'Parameters',
  'Body',
  'Responses',
  'Required',
  // Request
  'Request',
  'Send',
  'Send Anyway',
  'Cancel',
  'Sending...',
  'Copy As',
  'Shell',
  'JavaScript',
  'Other Languages',
  'Sent as Base64',
  'Ctrl+Enter or Cmd+Enter',
  'These fields are empty: {0}',
  'The text is too long. The limit is 1,000,000 characters.',
  'Problems',
  // Fields
  'Fields',
  'Saved',
  'Not set',
  'from {0}',
  'Delete the saved value of {0}',
  'VS Code keeps this value in its secret storage.',
  'This value comes from the environment of VS Code.',
  'Used the default value.',
  'Fixed in the template',
  'Choose Again...',
  'No file chosen.',
  'Run',
  'Run Again',
  'Running...',
  'Always Run Scripts in This File',
  'This file has scripts. They run only after you allow it.',
  // Response and history
  'Response',
  'Format',
  'Pretty',
  'Raw',
  'Save',
  'Headers and body',
  'Headers only',
  'Body only',
  'Open in Editor',
  'Only the first 1 MB is shown. Save the body to see all of it.',
  'Binary data, {0}',
  'The response has no body.',
  'Send a request to see the response.',
  'History',
  'Clear History',
  'Use This Request',
  'Delete',
  'No requests yet.',
  'Sent Request',
  'Cancelled',
  'Failed',
  '{0} ms',
  'Size of the request',
  'Size of the history',
  // Search in the code editor
  'Find',
  'Replace',
  'Next',
  'Previous',
  'All',
  'Match Case',
  'Regular Expression',
  'Whole Word',
  'Replace All',
  'Close',
] as const;

export type ApiString = (typeof API_STRINGS)[number];
