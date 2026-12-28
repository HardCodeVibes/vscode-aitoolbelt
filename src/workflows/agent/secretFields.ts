// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * Pure: finds fields with a name that looks like a secret in any text, and hides their values. The text can
 * be a whole request or body, a line of a log, or JSON that is cut or inside of another JSON text. So it is
 * not parsed as a whole, and all other characters stay as they are.
 */

import type { Json } from '../types';
import { looksSecret } from './secretNames';

/** What an agent sees instead of a hidden value. */
export const HIDDEN = '(hidden)';

/** Gets each value that is hidden. */
export type FoundSecret = (name: string, value: Json) => void;

/** "name": or 'name': (Python). In a JSON text inside of another one, there are backslashes before each quote. */
const JSON_NAME = /(\\{0,8})(["'])([^"'\\\n]{1,100})\1\2\s*:\s*/g;
const JSON_NUMBER = /-?\d[\d.eE+-]*/y;
const JSON_QUOTE = /(\\{0,8})["']/y;
const XML_FIELD = /<([\w.:-]{1,100})((?:\s[^<>]{0,1000})?)>([^<]+)(?=<\/)/g;
/** A header, or a line of YAML. */
const LINE_FIELD = /^([ \t]*(?:-[ \t]+)?)([!#$%&'*+.^_`|~\w-]{1,100})(:[ \t]*)(\S.*)$/gm;
/** The start of a field of a form, an address or a connection text, also with a quote before its value. */
const FORM_NAME = /(?:^|[?&;#\s"'])([^=&?;#\s"'\\]{1,100})=(?:\\{0,8}["'])?/gm;
/** A ";" or "'" is a part of the value, but not at its end or before the next field. */
const FORM_VALUE = /(?:[^&\s#"\\<;']|[;'](?![;'\s"\\<&#),\]}]|$|[^=&?;#\s"'\\]{1,100}=))+/y;
/** Signs after an address in a sentence. */
const SENTENCE_END = /[.,:!)\]}>]+$/;
/** So often an address can be encoded inside of other ones. */
const MAX_ENCODINGS = 3;
/** The login of an address, for example "sam:pw" in "https://sam:pw@host". */
const ADDRESS_LOGIN = /\b([a-z][a-z\d+.-]{0,20}:\/\/)([^\s/?#"'\\<>]+)@/gi;
/** The user name of a login, also as a placeholder: the ":" in "${user:secret}" does not end it. */
const LOGIN_USER = /^(?:\$\{[^{}]*\}|(?!\$\{[^{}]*\})[^:])*:/;
/**
 * A JWT, wherever it is in the text. The first check needs a "." after the word. Without it, a long word with
 * many "eyJ" would take too long.
 */
const JWT = /(?<![\w-])(?=[\w-]+\.[\w-]+\.)([\w-]*?)(eyJ[\w-]+\.[\w-]+\.[\w-]*(?:\.[\w-]+){0,2})/g;

/** In a line of text, "pass: 12 tests" is the result of a test. */
const NO_LINE_SECRET = /^pass$/i;

export function hideSecretFields(text: string, found: FoundSecret = () => undefined): string {
  return hideFields(text, found, true);
}

/** Without "withEncoded", encoded values are not decoded: a decoded text must not start the same work again. */
function hideFields(text: string, found: FoundSecret, withEncoded: boolean): string {
  const hide = (all: string, before: string, name: string, between: string, raw: string) => {
    if (!looksSecret(name)) {
      return all;
    }
    found(name, raw);
    return before + name + between + HIDDEN;
  };
  const withoutTokens = text
    .replace(JWT, (_, before: string, token: string) => {
      found('jwt', token);
      return before + HIDDEN;
    })
    .replace(ADDRESS_LOGIN, (_, scheme: string, login: string) => {
      found('password', decodeText(login.replace(LOGIN_USER, '')));
      return scheme + HIDDEN + '@';
    });
  const withoutFields = hideJsonFields(withoutTokens, found)
    .replace(XML_FIELD, (all: string, name: string, attributes: string, raw: string) =>
      hide(all, '<', name, attributes + '>', raw),
    )
    .replace(LINE_FIELD, (all: string, start: string, name: string, colon: string, raw: string) =>
      NO_LINE_SECRET.test(name) ? all : hide(all, start, name, colon, raw),
    );
  return hideFormFields(withoutFields, found, withEncoded);
}

/** The value of a normal field is searched too: it can be an address with own fields. */
function hideFormFields(text: string, found: FoundSecret, withEncoded: boolean): string {
  const parts: string[] = [];
  let last = 0;
  /** Encoded fields are searched up to here. */
  let decodedTo = 0;
  FORM_NAME.lastIndex = 0;
  // Decoding searches other texts with the same expressions, so the places are kept here.
  for (let match = FORM_NAME.exec(text); match; match = FORM_NAME.exec(text)) {
    const [, name = ''] = match;
    const start = FORM_NAME.lastIndex;
    const isSecret = looksSecret(name);
    let next = start;
    if (isSecret || start >= decodedTo) {
      FORM_VALUE.lastIndex = start;
      const raw = FORM_VALUE.exec(text)?.[0] ?? '';
      const end = start + raw.length;
      if (raw !== '' && isSecret) {
        const value = decodeFormValue(raw);
        found(name, value);
        found(name, value.replace(SENTENCE_END, ''));
      }
      if (raw !== '' && (isSecret || (withEncoded && hasEncodedField(raw, found)))) {
        parts.push(text.slice(last, start), HIDDEN);
        last = end;
        next = end;
      }
      decodedTo = end;
    }
    FORM_NAME.lastIndex = next;
  }
  return parts.join('') + text.slice(last);
}

/** For example an address with a token as the value of "next". */
function hasEncodedField(raw: string, found: FoundSecret): boolean {
  let text = raw;
  for (let count = 0; count < MAX_ENCODINGS && text.includes('%'); count++) {
    const decoded = decodeFormValue(text);
    if (decoded === text) {
      return false;
    }
    text = decoded;
    if (hideFields(text, found, false) !== text) {
      return true;
    }
  }
  return false;
}

function decodeText(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The value of a field of a form or an address as it is meant. */
export function decodeFormValue(raw: string): string {
  return decodeText(raw.replaceAll('+', ' '));
}

function hideJsonFields(text: string, found: FoundSecret): string {
  const parts: string[] = [];
  let last = 0;
  JSON_NAME.lastIndex = 0;
  for (let match = JSON_NAME.exec(text); match; match = JSON_NAME.exec(text)) {
    const [, escape = '', quote = '', name = ''] = match;
    const start = JSON_NAME.lastIndex;
    const end = looksSecret(name) ? endOfValue(text, start, escape.length) : undefined;
    if (end !== undefined) {
      const raw = text.slice(start, end);
      found(name, readValue(raw, escape.length));
      parts.push(text.slice(last, start), escape + quote + HIDDEN + escape + quote);
      last = end;
      JSON_NAME.lastIndex = end;
    }
  }
  return parts.join('') + text.slice(last);
}

/** A raw JSON value. A number stays a text: a long one would change. No JSON: the text without its quotes. */
function readValue(raw: string, backslashes: number): Json {
  try {
    let text = raw;
    // Each JSON text around this one makes 1, 3 or 7 backslashes out of 0, 1 or 3.
    for (let left = backslashes; left > 0; left = (left - 1) / 2) {
      text = JSON.parse('"' + text + '"') as string;
    }
    const value = JSON.parse(text) as Json;
    return typeof value === 'number' ? raw : value;
  } catch {
    return raw.replace(/^\\*["']|\\*["']$/g, '');
  }
}

/** undefined: true, false, null, or no value. They stay. */
function endOfValue(text: string, start: number, backslashes: number): number | undefined {
  JSON_QUOTE.lastIndex = start;
  const quote = JSON_QUOTE.exec(text);
  if (quote?.[1]?.length === backslashes) {
    return endOfText(text, JSON_QUOTE.lastIndex, backslashes);
  }
  if (text[start] === '{' || text[start] === '[') {
    return endOfBrackets(text, start, backslashes);
  }
  JSON_NUMBER.lastIndex = start;
  return JSON_NUMBER.test(text) ? JSON_NUMBER.lastIndex : undefined;
}

/** "start" is after the first quote. A text that is cut ends with the whole text, or with the text around it. */
function endOfText(text: string, start: number, backslashes: number): number {
  const quote = text.charAt(start - 1);
  for (let at = text.indexOf(quote, start); at >= 0; at = text.indexOf(quote, at + 1)) {
    const before = backslashesBefore(text, at, start);
    if (before < backslashes) {
      return at - before;
    }
    // More backslashes: they belong to the text, or the quote does.
    if (before % (2 * (backslashes + 1)) === backslashes) {
      return at + 1;
    }
  }
  return text.length;
}

/** Counts open brackets. Brackets inside of texts do not count. */
function endOfBrackets(text: string, start: number, backslashes: number): number {
  const mark = /["'[\]{}]/g;
  mark.lastIndex = start;
  let open = 0;
  for (let match = mark.exec(text); match; match = mark.exec(text)) {
    const [char] = match;
    if (char === '{' || char === '[') {
      open++;
    } else if (char === '}' || char === ']') {
      open--;
      if (open === 0) {
        return mark.lastIndex;
      }
    } else {
      const before = backslashesBefore(text, match.index, start);
      if (before < backslashes) {
        return match.index - before;
      }
      mark.lastIndex = endOfText(text, mark.lastIndex, backslashes);
    }
  }
  return text.length;
}

function backslashesBefore(text: string, at: number, start: number): number {
  let first = at;
  while (first > start && text[first - 1] === '\\') {
    first--;
  }
  return at - first;
}
