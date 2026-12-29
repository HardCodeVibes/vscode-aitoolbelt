// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Messages between the extension and the form WebView of a `.ai-prompt` file. Pure module. */

import type { PlaceholderType } from './template';

/**
 * Marks an empty placeholder in `PromptState.previewMarked`: START, the index in
 * `previewEmpty`, END. Characters of the Unicode private use area, so normal text never has them.
 */
export const EMPTY_MARK_START = '\uE000';
export const EMPTY_MARK_END = '\uE001';

export type FieldStatus = 'ok' | 'empty' | 'error' | 'running' | 'needsApproval';

export interface FieldView {
  name: string;
  type: Exclude<PlaceholderType, 'const'>;
  /** Text value; resolved value for env and path; result for script; empty for file, upload, secret and dotenv. */
  value: string;
  /** Shown path of file, upload, path and script (relative to the prompt file when possible). */
  path?: string;
  /** True when the path comes from the template. */
  fixed: boolean;
  status: FieldStatus;
  message?: string;
  usedDefault?: boolean;
  durationMs?: number;
  /** Bytes of an "upload" file. */
  size?: number;
}

export interface PromptState {
  fields: FieldView[];
  constants: { name: string; value: string }[];
  templateErrors: string[];
  /** The exact text that Send pastes (the "Text" tab). */
  preview: string;
  /** The same text with markers for empty placeholders (the "Preview" tab). */
  previewMarked: string;
  /** Names of the empty placeholders, by marker index. */
  previewEmpty: string[];
  /** For example "Claude Code (my-env)". Undefined when there is no single target. */
  target?: { label: string };
  targetCount: number;
  /** Translated reason. Undefined means Send and Submit are enabled. */
  blockReason?: string;
  /** Only for files outside every environment. */
  environments?: { key: string; label: string }[];
  environmentKey?: string;
  trusted: boolean;
  scriptsApproved: boolean;
  hasScripts: boolean;
}

export type PromptToWebview = { type: 'state'; state: PromptState };

export type PromptFromWebview =
  | { type: 'ready' }
  | { type: 'setValue'; name: string; value: string }
  | { type: 'choosePath'; name: string }
  | { type: 'runScript'; name: string }
  | { type: 'cancelScript'; name: string }
  | { type: 'approveScripts' }
  | { type: 'send'; submit: boolean }
  | { type: 'setEnvironment'; key: string }
  | { type: 'openText' };

/** Field names in a template are never empty. */
function isName(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

export function isPromptMessage(value: unknown): value is PromptFromWebview {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'approveScripts':
    case 'openText':
      return true;
    case 'setValue':
      return isName(message['name']) && typeof message['value'] === 'string';
    case 'choosePath':
    case 'runScript':
    case 'cancelScript':
      return isName(message['name']);
    case 'send':
      return typeof message['submit'] === 'boolean';
    case 'setEnvironment':
      return typeof message['key'] === 'string';
    default:
      return false;
  }
}

/** All texts of the prompt form WebView (translated by the extension). */
export const PROMPT_STRINGS = [
  'Send',
  'Submit',
  'Edit Text',
  'Fields',
  'No fields in this prompt.',
  'Constants and Environment',
  'Constants',
  'Choose...',
  'Choose Again...',
  'Run',
  'Run Again',
  'Cancel',
  'Running...',
  'Preview',
  'Text',
  'Always Run Scripts in This File',
  'This file has scripts. They run only after you allow it.',
  'Trust this folder to run scripts.',
  'Environment',
  'Choose an environment',
  'Target: {0}',
  'No target selected.',
  'Send asks which AI agent to use.',
  'Empty value: {0}',
  'Used the default value.',
  'No file chosen.',
  'Template errors',
  '{0} ms',
  'Prompt form',
  'Fixed in the template',
] as const;

export type PromptString = (typeof PROMPT_STRINGS)[number];
