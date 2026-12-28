// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The results of earlier steps, and "${steps.login.body.token}" in a request. The values are only
 * data for buildRequest, which encodes them and never reads them as a template. Pure.
 */

import { raw } from '../api/data';
import { kindOf, wholeText } from '../api/responseView';
import type { ApiResponse } from '../api/types';
import { API_PLACEHOLDER_TYPES, parseTemplate } from '../prompts/template';
import type { Json } from './types';

/** Result of a step for later steps. */
export type StepResult =
  { status: number; headers: Record<string, string>; body: Json; durationMs: number } | Json;

const PREFIX = 'steps.';
const LIST_PLACE = /^(?:0|[1-9]\d*)$/;

/** Such a name is the value of a step and never a field. */
export function isStepName(name: string): boolean {
  return name.startsWith(PREFIX);
}

/** The "steps." names in a request, with their parts. */
function stepNamesOf(text: string): { name: string; id: string; path: string[] }[] {
  return parseTemplate(text, API_PLACEHOLDER_TYPES).placeholders.flatMap(({ name }) => {
    const [id = '', ...path] = name.slice(PREFIX.length).split('.');
    return isStepName(name) ? [{ name, id, path }] : [];
  });
}

/** The id of the first step in a request that is not in "known". */
export function unknownStepOf(text: string, known: ReadonlySet<string>): string | undefined {
  return stepNamesOf(text).find(({ id }) => !known.has(id))?.id;
}

/** The own value. The length of a list or a text is no value of the data. */
function childOf(value: unknown, key: string): unknown {
  return Array.isArray(value) && !LIST_PLACE.test(key) ? undefined : raw(value, key);
}

/**
 * All "steps." names in a request -> their text, for the values of buildRequest. "missing" is the id
 * of an unknown step, or the first part of its result that is not there, for example "body.token".
 */
export function stepValues(
  text: string,
  results: ReadonlyMap<string, StepResult>,
): { ok: true; values: Record<string, string> } | { ok: false; name: string; missing: string } {
  const values: Record<string, string> = {};
  for (const { name, id, path } of stepNamesOf(text)) {
    let value: unknown = results.get(id);
    if (value === undefined) {
      return { ok: false, name, missing: id };
    }
    for (const [index, key] of path.entries()) {
      value = childOf(value, key);
      if (value === undefined) {
        return { ok: false, name, missing: path.slice(0, index + 1).join('.') };
      }
    }
    values[name] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  return { ok: true, values };
}

/** The body is read as JSON when its type says so. A body that is no text is null. */
function bodyOf({ headers, body }: ApiResponse, contentType: string): Json {
  if (body.length === 0) {
    return '';
  }
  const text = wholeText(headers, body);
  if (text === undefined) {
    return null;
  }
  if (kindOf(contentType) === 'json') {
    try {
      return JSON.parse(text) as Json;
    } catch {
      // The type is wrong. It stays a text.
    }
  }
  return text;
}

/** The names of headers get small letters. Several values with one name are joined with ", ". */
export function toStepResult(response: ApiResponse): StepResult {
  const headers = new Map<string, string>();
  for (const [name, value] of response.headers) {
    const key = name.toLowerCase();
    const before = headers.get(key);
    headers.set(key, before === undefined ? value : before + ', ' + value);
  }
  return {
    status: response.status,
    headers: Object.fromEntries(headers),
    body: bodyOf(response, headers.get('content-type') ?? ''),
    durationMs: response.durationMs,
  };
}
