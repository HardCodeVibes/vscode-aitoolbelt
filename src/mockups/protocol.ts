// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: messages between the extension and the panel of a design mockup, and its texts.

import type { MockupDevice, MockupSize } from './devices';

export const MAX_SET_DESIGNS = 20;
export const MAX_COMMENT_LENGTH = 2000;
/** Max size of one exported file. */
export const MAX_EXPORT_BYTES = 50 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_EXPORT_BYTES / 3) * 4;
const MAX_SIDE = 8000;

const SAVED_FORMATS = ['pngScreen', 'pngFull', 'svg', 'figmaHtml'] as const;
const EXPORT_FORMATS = [...SAVED_FORMATS, 'html', 'zip', 'figmaClipboard', 'figmaAgent'] as const;

/** Formats that the frame makes and the extension saves. */
export type SavedFormat = (typeof SAVED_FORMATS)[number];
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * Why an export failed. Only these words, never an error text: the mockup could write it, and VS Code
 * makes "[label](command:...)" in a notification clickable.
 */
const EXPORT_FAILURES = ['timeout', 'tooBig', 'failed'] as const;
export type ExportFailure = (typeof EXPORT_FAILURES)[number];

export interface MockupView {
  id: string;
  title: string;
  description?: string;
  message?: string;
  device: MockupDevice;
  size: MockupSize;
  revision: number;
  chosen: boolean;
  comment: string;
  /**
   * `seq` of the last `setFeedback` that the extension got from this tab (0 = none). When it is the
   * last one of the panel, the panel takes the choice and the comment of the extension.
   */
  feedbackSeq: number;
  /** Designs in the set. */
  designCount: number;
  canSend: boolean;
}

export interface FrameDesign {
  id: string;
  srcdoc: string;
  size: MockupSize;
}

/** `png` is base64. A missing `png` or `svg` means that this export failed. */
export interface ZipItem {
  id: string;
  size: MockupSize;
  png?: string;
  svg?: string;
}

export type MockupToWebview =
  | { type: 'state'; view: MockupView }
  | { type: 'content'; revision: number; srcdoc: string }
  | { type: 'exportLibrary'; source: string }
  | { type: 'zipDesigns'; designs: FrameDesign[] };

export type MockupFromWebview =
  | { type: 'ready' }
  | { type: 'setFeedback'; chosen: boolean; comment: string; seq: number }
  | { type: 'sendFeedback' }
  | { type: 'requestExportLibrary' }
  | { type: 'requestZipDesigns' }
  | { type: 'save'; format: SavedFormat; data: string }
  | { type: 'saveHtml' }
  | { type: 'saveZip'; items: ZipItem[] }
  | { type: 'sendToFigma'; html: string }
  | { type: 'figmaCopied' }
  | { type: 'exportFailed'; format: ExportFormat; reason: ExportFailure };

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}

function isSide(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_SIDE;
}

function isZipItem(value: unknown): value is ZipItem {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const item = value as Record<string, unknown>;
  const size = item['size'] as Record<string, unknown> | null | undefined;
  return (
    isText(item['id'], 100) &&
    typeof size === 'object' &&
    size !== null &&
    isSide(size['width']) &&
    isSide(size['height']) &&
    (item['png'] === undefined || isText(item['png'], MAX_BASE64_LENGTH)) &&
    (item['svg'] === undefined || isText(item['svg'], MAX_EXPORT_BYTES))
  );
}

/** Checks a message of the WebView. The WebView is not trusted. */
export function isMockupMessage(value: unknown): value is MockupFromWebview {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const message = value as Record<string, unknown>;
  switch (message['type']) {
    case 'ready':
    case 'sendFeedback':
    case 'requestExportLibrary':
    case 'requestZipDesigns':
    case 'saveHtml':
    case 'figmaCopied':
      return true;
    case 'setFeedback':
      return (
        typeof message['chosen'] === 'boolean' &&
        isText(message['comment'], MAX_COMMENT_LENGTH) &&
        Number.isInteger(message['seq']) &&
        (message['seq'] as number) > 0
      );
    case 'save': {
      const format = message['format'];
      const isPng = format === 'pngScreen' || format === 'pngFull';
      return (
        isOneOf(SAVED_FORMATS, format) &&
        isText(message['data'], isPng ? MAX_BASE64_LENGTH : MAX_EXPORT_BYTES)
      );
    }
    case 'saveZip': {
      const items: unknown = message['items'];
      return Array.isArray(items) && items.length <= MAX_SET_DESIGNS && items.every(isZipItem);
    }
    case 'sendToFigma':
      return isText(message['html'], MAX_EXPORT_BYTES);
    case 'exportFailed':
      return (
        isOneOf(EXPORT_FORMATS, message['format']) && isOneOf(EXPORT_FAILURES, message['reason'])
      );
    default:
      return false;
  }
}

/** All texts of the mockup WebView (translated by the extension). */
export const MOCKUP_STRINGS = [
  'Design Mockup',
  'Message from the Agent',
  'The agent updated this design.',
  'Device',
  'Smartphone',
  'Tablet',
  'Desktop',
  'Custom',
  'Rotate',
  'Fit',
  '100%',
  'Reload',
  'Export',
  'Exporting...',
  'Cancel',
  'PNG (Screen)',
  'PNG (Full Page)',
  'SVG',
  'HTML',
  'ZIP (All Designs)',
  'Copy for Figma',
  'HTML for Figma',
  'Send to Figma with Agent',
  'Links to other pages do not work in a mockup.',
  'Choose this design',
  'Comment',
  'What should the agent change?',
  'Send Feedback',
  'Send Feedback for All {0} Designs',
] as const;

export type MockupString = (typeof MOCKUP_STRINGS)[number];
