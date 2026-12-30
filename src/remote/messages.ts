// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Requests and answers in JSON, for the internal and the public server. No vscode. */

import type * as http from 'node:http';

import type { CloseKind } from './types';

const MAX_BODY_BYTES = 64 * 1024;
/** The same limits as in `files.ts`. */
const MAX_PATH_LENGTH = 4096;
const MAX_QUERY_LENGTH = 200;
const MAX_ID_LENGTH = 200;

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
  if (status === 413) {
    // The rest of the body is not read.
    res.setHeader('Connection', 'close');
  }
  sendJson(res, status, { error: code });
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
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
  });
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The body must be one JSON object. */
export async function readObject(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBody(req);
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
