// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Requests and answers in JSON, for the internal and the public server. No vscode. */

import type * as http from 'node:http';

import { base64Length, decodeImage } from '../images/base64';
import { cleanForPaste } from '../prompts/send';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_INPUT_LENGTH,
  type CloseKind,
  type RemoteError,
  type TerminalKey,
} from './types';

export const MAX_BODY_BYTES = 64 * 1024;
/** Time for a small body. The server gives a big one more. */
const BODY_TIMEOUT_MS = 60_000;
/** A text with pictures as Base64. */
export const MAX_IMAGES_BODY_BYTES = MAX_IMAGES * base64Length(MAX_IMAGE_BYTES) + MAX_BODY_BYTES;
/** The same limits as in `files.ts`. */
const MAX_PATH_LENGTH = 4096;
const MAX_QUERY_LENGTH = 200;
const MAX_ID_LENGTH = 200;
/** A version of a screen has about 30 characters. */
const MAX_VERSION_LENGTH = 100;

/** Ends a request with this status. The code is for the program that asked, not for the user. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
  }
}

export const badRequest = (): RequestError => new RequestError(400, 'bad-request');

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

/** Other errors can have paths or names in their text, so that text is not sent. */
export function sendError(res: http.ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const { status, code, retryAfterSeconds } =
    error instanceof RequestError ? error : new RequestError(500, 'failed');
  if (retryAfterSeconds !== undefined) {
    res.setHeader('Retry-After', retryAfterSeconds);
  }
  if (status === 413 || status === 408) {
    // The rest of the body is not read.
    res.setHeader('Connection', 'close');
  }
  sendJson(res, status, { error: code });
}

/** Always settles, also when the connection ends at any moment. */
function readBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const body = new Promise<string>((resolve, reject) => {
    if (req.destroyed) {
      reject(badRequest()); // No event would come any more.
      return;
    }
    if (maxBytes <= MAX_BODY_BYTES) {
      timer = setTimeout(() => {
        req.pause();
        reject(new RequestError(408, 'too-slow'));
      }, BODY_TIMEOUT_MS);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.pause();
        reject(new RequestError(413, 'too-large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
    req.on('close', () => {
      reject(badRequest()); // After "end", this does nothing.
    });
  });
  return body.finally(() => {
    clearTimeout(timer);
  });
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The body must be one JSON object. */
export async function readObject(
  req: http.IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const text = await readBody(req, maxBytes);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw badRequest();
  }
  if (!isObject(value)) {
    throw badRequest();
  }
  return value;
}

export function isText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

export const isId = (value: unknown): value is string => isText(value, MAX_ID_LENGTH);
export const isPath = (value: unknown): value is string => isText(value, MAX_PATH_LENGTH);
export const isQuery = (value: unknown): value is string => isText(value, MAX_QUERY_LENGTH);

/** Index in the folders of a window. */
export const isFolderIndex = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

const CLOSE_KINDS: readonly unknown[] = [
  'saved',
  'unsaved',
  'untitled',
  'terminal',
  'other',
] satisfies CloseKind[];

export const isCloseKind = (value: unknown): value is CloseKind => CLOSE_KINDS.includes(value);

export const isScreenVersion = (value: unknown): value is string =>
  isText(value, MAX_VERSION_LENGTH);

/** A text with something to type: control characters are never typed. */
export const isInputText = (value: unknown): value is string =>
  isText(value, MAX_INPUT_LENGTH) && cleanForPaste(value).trim() !== '';

const isImage = (value: unknown): value is string =>
  typeof value === 'string' && decodeImage(value, MAX_IMAGE_BYTES) !== undefined;

/** A text for a terminal, and pictures as Base64. With a picture, the text can be empty. */
export function readMessage({ text, images = [] }: Record<string, unknown>): {
  text: string;
  images: string[];
} {
  if (!Array.isArray(images) || images.length > MAX_IMAGES || !images.every(isImage)) {
    throw new RequestError(422, 'no-image' satisfies RemoteError);
  }
  if (!isInputText(text) && (images.length === 0 || !isText(text, MAX_INPUT_LENGTH))) {
    throw badRequest();
  }
  return { text, images };
}

const TERMINAL_KEYS: readonly unknown[] = [
  'escape',
  'tab',
  'up',
  'down',
  'enter',
  'interrupt',
] satisfies TerminalKey[];

export const isTerminalKey = (value: unknown): value is TerminalKey =>
  TERMINAL_KEYS.includes(value);
