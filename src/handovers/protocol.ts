// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the handover view, and the texts of the view. Pure. */

import { STATUS_STRINGS } from '../progress/protocol';
import type { HandoverFile } from './types';

export type HandoverToWebview =
  | {
      type: 'handover';
      file: HandoverFile;
      canContinue: boolean;
      /** One entry per file of the handover. */
      openable: boolean[];
    }
  | { type: 'error'; reason: 'broken' | 'newer' };

export type HandoverFromWebview =
  | { type: 'ready' }
  | { type: 'openJson' }
  | { type: 'continue' }
  | { type: 'openFile'; index: number }
  | { type: 'openUrl' }
  | { type: 'openTaskUrl'; taskId: string }
  | { type: 'openSummaryLink'; url: string };

const MAX_TEXT = 5000;
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT;

export function isHandoverMessage(value: unknown): value is HandoverFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'openJson':
    case 'continue':
    case 'openUrl':
      return true;
    case 'openFile':
      return Number.isInteger(message['index']) && Number(message['index']) >= 0;
    case 'openTaskUrl':
      return isText(message['taskId']);
    case 'openSummaryLink':
      return isText(message['url']);
    default:
      return false;
  }
}

/** For the terminal of the agent, after a click of the user. */
export function continueText(containerPath: string): string {
  return `Read the handover ${containerPath}. Then ask the user which open point or next step to do first.`;
}

/** WebViews cannot call vscode.l10n.t, so the extension sends these texts. */
export const HANDOVER_STRINGS = [
  ...STATUS_STRINGS,
  '{0} min',
  'Open Link',
  'Continue with Agent',
  'Open as JSON',
  'Needs your attention',
  'Changed files',
  'Added',
  'Changed',
  'Removed',
  'Decisions',
  'Checks',
  'Next steps',
  'All tasks ({0})',
  'This file is not a valid handover.',
  'This handover needs a newer version of AI ToolBelt.',
] as const;
export type HandoverString = (typeof HANDOVER_STRINGS)[number];
