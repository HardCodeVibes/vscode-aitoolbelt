// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the messages between the extension and the Worker of a script, and their checks.
// Data of a script is always JSON text in an own field ("json"). So it can never change the kind or
// the id of its message. The extension reads all messages as if a stranger wrote them.

import { type Json, SCRIPT_LIMITS, type ScriptLanguage } from '../types';

/** What the Worker gets when it starts (as JSON text). */
export interface WorkerInput {
  language: ScriptLanguage;
  script: string;
  /** "steps", "values" and "secrets" of the job, as JSON text. Only the engine reads it, see CallAnswer. */
  input: string;
  /** The WebAssembly file of the engine. */
  wasmFile: string;
}

/** Answer of the extension to a call. */
export interface CallAnswer {
  id: number;
  /** The call failed, and "json" is the text of the error. */
  failed: boolean;
  /**
   * JSON text as UTF-8, outside of the JavaScript memory. The Worker does not read it, only the
   * engine does. A server can send data that needs much memory as text or as objects. When the
   * JavaScript memory of a Worker is full, Node.js can end the whole process, and that is the
   * extension host.
   */
  json: Uint8Array<ArrayBuffer>;
}

export type ScriptCall =
  | {
      name: 'request';
      method: string;
      address: string;
      options: { headers?: Record<string, string>; body?: Json };
    }
  | { name: 'debug'; key: string; value: Json }
  | { name: 'log'; text: string }
  | { name: 'sleep'; ms: number }
  | { name: 'hash'; algorithm: string; text: string; encoding: 'hex' | 'base64' }
  | {
      name: 'hmac';
      algorithm: string;
      key: string | { secret: string };
      text: string;
      encoding: 'hex' | 'base64';
    };

/** The start of a message with the text of an error of the engine itself. */
export const ENGINE_STOPPED = 'The script engine stopped:';

/** Messages without data of a script, only with texts. */
export type EndMessage =
  | { type: 'failed'; message: string; line?: number }
  | { type: 'broken'; message: string }
  | { type: 'tooBig' };

/** The engine read the answer to this call, so the answer needs no memory any more. */
interface ReadMessage {
  type: 'read';
  id: number;
}

/** What the Worker sends. */
export type WorkerMessage =
  /** "json" is a ScriptCall. */
  | { type: 'call'; id: number; json: string }
  /** "json" is the result. */
  | { type: 'done'; json: string }
  | ReadMessage
  | EndMessage;

/** A message after all checks. */
export type CheckedMessage =
  | { type: 'call'; id: number; call: ScriptCall }
  | { type: 'done'; value: Json }
  | ReadMessage
  | EndMessage;

/** Lists and objects inside of each other in the data of a script. */
const MAX_LEVELS = 100;

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEncoding(value: unknown): value is 'hex' | 'base64' {
  return value === 'hex' || value === 'base64';
}

function readOptions(
  value: unknown,
): Extract<ScriptCall, { name: 'request' }>['options'] | undefined {
  if (!isFields(value)) {
    return undefined;
  }
  const { headers, body } = value;
  if (headers !== undefined) {
    if (!isFields(headers) || Object.values(headers).some((text) => typeof text !== 'string')) {
      return undefined;
    }
  }
  return {
    ...(headers === undefined ? {} : { headers: headers as Record<string, string> }),
    // It comes from JSON.parse.
    ...(body === undefined ? {} : { body: body as Json }),
  };
}

function readKey(value: unknown): string | { secret: string } | undefined {
  if (typeof value === 'string') {
    return value;
  }
  return isFields(value) && typeof value['secret'] === 'string'
    ? { secret: value['secret'] }
    : undefined;
}

/** Only the known parts of a call, or undefined. */
function readCall(value: unknown): ScriptCall | undefined {
  if (!isFields(value)) {
    return undefined;
  }
  const { name, method, address, key, text, ms, algorithm, encoding } = value;
  switch (name) {
    case 'request': {
      const options = readOptions(value['options']);
      return typeof method === 'string' && typeof address === 'string' && options !== undefined
        ? { name, method, address, options }
        : undefined;
    }
    case 'debug':
      return typeof key === 'string' && value['value'] !== undefined
        ? { name, key, value: value['value'] as Json }
        : undefined;
    case 'log':
      return typeof text === 'string' ? { name, text } : undefined;
    case 'sleep':
      return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? { name, ms } : undefined;
    case 'hash':
      return typeof algorithm === 'string' && typeof text === 'string' && isEncoding(encoding)
        ? { name, algorithm, text, encoding }
        : undefined;
    case 'hmac': {
      const hmacKey = readKey(key);
      return typeof algorithm === 'string' &&
        typeof text === 'string' &&
        isEncoding(encoding) &&
        hmacKey !== undefined
        ? { name, algorithm, key: hmacKey, text, encoding }
        : undefined;
    }
    default:
      return undefined;
  }
}

/** Without recursion: this is for data that would be too deep for JSON.stringify. */
function hasTooManyLevels(value: Json): boolean {
  let level: Json[] = [value];
  for (let depth = 0; depth <= MAX_LEVELS; depth++) {
    const next: Json[] = [];
    let hasData = false;
    for (const item of level) {
      if (typeof item === 'object' && item !== null) {
        hasData = true;
        for (const child of Object.values(item)) {
          next.push(child);
        }
      }
    }
    if (!hasData) {
      return false;
    }
    level = next;
  }
  return true;
}

/** The data that a script made itself. */
function dataOf(message: CheckedMessage | undefined): Json {
  if (message?.type === 'done') {
    return message.value;
  }
  if (message?.type !== 'call') {
    return null;
  }
  const { call } = message;
  if (call.name === 'debug') {
    return call.value;
  }
  return call.name === 'request' ? (call.options.body ?? null) : null;
}

function readData(type: 'call' | 'done', id: unknown, json: unknown): CheckedMessage | undefined {
  if (typeof json !== 'string') {
    return undefined;
  }
  // Checked before the text is read: a big text would block the extension.
  if (Buffer.byteLength(json) > SCRIPT_LIMITS.resultBytes) {
    return { type: 'tooBig' };
  }
  let data: Json;
  try {
    data = JSON.parse(json) as Json;
  } catch {
    return undefined;
  }
  if (type === 'done') {
    return { type, value: data };
  }
  const call = readCall(data);
  return Number.isSafeInteger(id) && call !== undefined
    ? { type, id: id as number, call }
    : undefined;
}

function readFields({ type, id, json, message, line }: Fields): CheckedMessage | undefined {
  switch (type) {
    case 'call':
    case 'done':
      return readData(type, id, json);
    case 'read':
      return Number.isSafeInteger(id) ? { type, id: id as number } : undefined;
    case 'failed':
    case 'broken': {
      if (typeof message !== 'string') {
        return undefined;
      }
      const text = message.slice(0, SCRIPT_LIMITS.errorLength);
      return type === 'failed' && Number.isSafeInteger(line) && (line as number) > 0
        ? { type, message: text, line: line as number }
        : { type, message: text };
    }
    case 'tooBig':
      return { type };
    default:
      return undefined;
  }
}

/** A checked message of the Worker, or undefined when its shape is wrong. */
export function readWorkerMessage(message: unknown): CheckedMessage | undefined {
  const known = isFields(message) ? readFields(message) : undefined;
  return hasTooManyLevels(dataOf(known))
    ? { type: 'broken', message: 'The script gave data with more than 100 levels.' }
    : known;
}
