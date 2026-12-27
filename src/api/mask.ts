// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: replaces secret values by the text of their placeholders, before something is stored or shown.
import { isUtf8 } from 'node:buffer';

import {
  type Areas,
  type Encode,
  findValue,
  SearchedText,
  TooMuchWorkError,
  type Work,
} from './findValue';
import { isSecretText } from './hidden';
import { charsetOf, codingsOf, kindOf, mediaType } from './responseView';
import type { ApiResponse, HiddenValue } from './types';

/** A placeholder inside of a longer text. */
const PLACEHOLDER = /\$\{[^{}]*\}/g;
/** The id of a placeholder in the text. It stays. */
const KEPT = -1;
/** The steps for each search, and for each character of its texts. Normal texts need nearly none. */
const MIN_WORK = 5_000_000;
const WORK_PER_CHAR = 1;
/** It stands for a whole text when the search for values takes too long. So no value is stored. */
export const ALL_HIDDEN = '***';

/** Places in a text, in their order. They do not overlap. "ids" are places in a list of texts. */
interface Ranges extends Areas {
  ids: number[];
}

/**
 * Also finds values that are percent-encoded, or escaped for JSON or HTML, completely or in part. Every
 * character of a value is hidden, also where two values overlap. Placeholders in the text stay.
 */
export function maskText(
  text: string,
  hidden: readonly HiddenValue[],
  work = workFor(text.length),
): string {
  return withLimit(ALL_HIDDEN, () =>
    replaceText(text, findHidden(text, hidden, TEXT_CHARSETS, work), shownTexts(hidden, work)),
  );
}

function workFor(size: number): Work {
  return { left: MIN_WORK + size * WORK_PER_CHAR };
}

function withLimit<T>(tooLong: T, mask: () => T): T {
  try {
    return mask();
  } catch (error) {
    if (error instanceof TooMuchWorkError) {
      return tooLong;
    }
    throw error;
  }
}

/** Returns a new response. A body that is no text is not changed. */
export function maskResponse(response: ApiResponse, hidden: readonly HiddenValue[]): ApiResponse {
  const type = response.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  // undefined: the body is still packed.
  const body =
    codingsOf(response.headers) === undefined
      ? response.body
      : withLimit(hiddenBody(type, response.body), () =>
          maskBody(response.body, type, hidden, workFor(response.body.length)),
        );
  const oldLength = String(response.body.length);
  // One limit for all of them: a response can have many headers.
  const texts = [response.url, response.statusText, ...response.headers.flat()];
  const work = workFor(texts.join('').length);
  return {
    ...response,
    url: maskText(response.url, hidden, work),
    statusText: maskText(response.statusText, hidden, work),
    headers: response.headers.map(([name, value]) =>
      body !== response.body && /^content-length$/i.test(name) && value === oldLength
        ? [name, String(body.length)]
        : [maskText(name, hidden, work), maskText(value, hidden, work)],
    ),
    body,
  };
}

/** For a body that is too much work. In UTF-16, the marks at the start name the charset without the type. */
function hiddenBody(contentType: string, body: Uint8Array): Uint8Array {
  const charset = charsetOf(contentType, body);
  return Uint8Array.from(
    charset?.startsWith('utf-16') === true
      ? utf16Bytes('\u{feff}' + ALL_HIDDEN, charset === 'utf-16be')
      : Buffer.from(ALL_HIDDEN),
  );
}

/**
 * What is written for each value. The placeholder of a login can have normal text, for example
 * "${user:env}:text". A value in this text is replaced by placeholders only, so no value comes back.
 */
function shownTexts(hidden: readonly HiddenValue[], work: Work): string[] {
  const names = hidden.map(
    ({ placeholder }) => placeholder.match(PLACEHOLDER)?.join('') ?? ALL_HIDDEN,
  );
  return hidden.map(({ placeholder }) =>
    replaceText(placeholder, findHidden(placeholder, hidden, TEXT_CHARSETS, work), names),
  );
}

function replaceText(
  text: string,
  { starts, ends, ids }: Ranges,
  replacements: readonly string[],
): string {
  const parts: string[] = [];
  let last = 0;
  starts.forEach((start, index) => {
    parts.push(text.slice(last, start), replacements[ids[index] ?? 0] ?? '');
    last = ends[index] ?? start;
  });
  return parts.join('') + text.slice(last);
}

/** The result is the same object when nothing is hidden. */
function maskBody(
  body: Uint8Array,
  contentType: string,
  hidden: readonly HiddenValue[],
  work: Work,
): Uint8Array {
  const data = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const declared = charsetOf(contentType, data);
  const isUtf16 = declared?.startsWith('utf-16') === true;
  const byteCharset = (isUtf16 ? undefined : declared) ?? (isUtf8(data) ? 'utf-8' : undefined);
  const hasNul = data.includes(0);
  if (isBinary(contentType, declared ?? byteCharset, hasNul && !isUtf16)) {
    return body;
  }
  const texts = shownTexts(hidden, work);
  const encode = encoderOf(byteCharset ?? 'windows-1252', hidden);
  // One character per byte, so the places in the text are the places in the body. The charset can be wrong,
  // so UTF-8 and Latin-1 are always searched too.
  const charsets = [encode, utf8Bytes, latin1Byte];
  let ranges = findHidden(data.toString('latin1'), hidden, charsets, work);
  const replacements: Uint8Array[] = texts.map((text) =>
    Buffer.from(Array.from(text, (char) => encode(char) ?? '?').join(''), 'latin1'),
  );
  if (hasNul || isUtf16) {
    for (const isBig of [false, true]) {
      // A text can start at an odd place, for example after a part with another charset.
      for (const offset of [0, 1]) {
        const found = findHidden(utf16Text(data, offset, isBig), hidden, TEXT_CHARSETS, work);
        const firstId = replacements.length;
        // "a" with small and big bytes is often found twice, one byte apart. The bytes are the same then.
        ranges = merge(
          ranges,
          {
            starts: found.starts.map((place) => offset + 2 * place),
            ends: found.ends.map((place) => offset + 2 * place),
            ids: found.ids.map((id) => firstId + id),
          },
          2,
        );
        replacements.push(...texts.map((text) => utf16Bytes(text, isBig)));
      }
    }
  }
  return ranges.starts.length === 0 ? body : replaceBytes(data, ranges, replacements);
}

/** Every two bytes are one character, also when they are no valid text. */
function utf16Text(data: Buffer, offset: number, isBig: boolean): string {
  const even = data.subarray(offset, data.length - ((data.length - offset) % 2));
  return (isBig ? Buffer.from(even).swap16() : even).toString('utf16le');
}

function utf16Bytes(text: string, isBig: boolean): Buffer {
  const bytes = Buffer.from(text, 'utf16le');
  return isBig ? bytes.swap16() : bytes;
}

function replaceBytes(
  data: Uint8Array,
  { starts, ends, ids }: Ranges,
  replacements: readonly Uint8Array[],
): Uint8Array {
  const size = starts.reduce(
    (sum, start, index) =>
      sum + (replacements[ids[index] ?? 0]?.length ?? 0) - ((ends[index] ?? start) - start),
    data.length,
  );
  const result = new Uint8Array(size);
  let from = 0;
  let to = 0;
  const add = (part: Uint8Array) => {
    result.set(part, to);
    to += part.length;
  };
  starts.forEach((start, index) => {
    add(data.subarray(from, start));
    add(replacements[ids[index] ?? 0] ?? new Uint8Array());
    from = ends[index] ?? start;
  });
  add(data.subarray(from));
  return result;
}

/** As the view shows it. But text types are always text, also with a NUL byte. */
function isBinary(contentType: string, charset: string | undefined, hasNul: boolean): boolean {
  const kind = kindOf(contentType);
  if (kind !== 'text') {
    return kind === 'binary';
  }
  return !mediaType(contentType).startsWith('text/') && (charset === undefined || hasNul);
}

function utf8Bytes(text: string): string {
  return Buffer.from(text, 'utf8').toString('latin1');
}

function latin1Byte(char: string): string | undefined {
  return char <= '\xff' ? char : undefined;
}

/** For a text that is not bytes. UTF-8: a percent-encoded character is written as its bytes. */
const TEXT_CHARSETS: readonly Encode[] = [(char) => char, utf8Bytes];

/** Writes a character as bytes. undefined: the charset does not have it. */
function encoderOf(
  charset: string,
  hidden: readonly HiddenValue[],
): (char: string) => string | undefined {
  if (charset === 'utf-8') {
    return utf8Bytes;
  }
  const isAscii = hidden.every(({ placeholder, value }) =>
    /^[\0-\x7f]*$/.test(placeholder + value),
  );
  const table = isAscii ? undefined : tableOf(charset);
  return (char) => (char <= '\x7f' ? char : table?.get(char));
}

/** Node.js can only read these charsets, so all characters with one or two bytes are read once. */
function tableOf(charset: string): Map<string, string> {
  const codes: string[] = [];
  for (let first = 0x80; first <= 0xff; first++) {
    codes.push(String.fromCharCode(first));
    for (let second = 0x30; second <= 0xfe; second++) {
      codes.push(String.fromCharCode(first, second));
    }
  }
  const chars = new TextDecoder(charset)
    .decode(Buffer.from(codes.join('\n'), 'latin1'))
    .split('\n');
  const table = new Map<string, string>();
  codes.forEach((code, index) => {
    const char = chars[index] ?? '';
    if (Array.from(char).length === 1 && char !== '\u{fffd}' && !table.has(char)) {
      table.set(char, code);
    }
  });
  return table;
}

/** "charsets" are the ways to write a value into this text. */
function findHidden(
  text: string,
  hidden: readonly HiddenValue[],
  charsets: readonly Encode[],
  work: Work,
): Ranges {
  let ranges: Ranges = { starts: [], ends: [], ids: [] };
  // First the placeholders in the text: a value can be a part of one, for example the password "secret".
  for (const placeholder of new Set(
    hidden.flatMap((item) => item.placeholder.match(PLACEHOLDER) ?? []),
  )) {
    ranges = merge(ranges, findText(text, encodeText(placeholder, charsets[0]) ?? placeholder));
  }
  const searchedText = new SearchedText(text);
  const values = hidden
    // A server can remove the spaces around a value.
    .flatMap(({ value }, id) =>
      [...new Set([value, value.trim()])].map((part) => ({ value: part, id })),
    )
    .filter(({ value }) => isSecretText(value))
    .sort((a, b) => b.value.length - a.value.length);
  for (const { value, id } of values) {
    const searched = new Set<string>();
    for (const encode of charsets) {
      const written = encodeText(value, encode);
      if (written !== undefined && !searched.has(written)) {
        searched.add(written);
        const { starts, ends } = findValue(searchedText, value, encode, work);
        ranges = merge(ranges, { starts, ends, ids: starts.map(() => id) });
      }
    }
  }
  const isHidden = (_: number, index: number) => ranges.ids[index] !== KEPT;
  return {
    starts: ranges.starts.filter(isHidden),
    ends: ranges.ends.filter(isHidden),
    ids: ranges.ids.filter(isHidden),
  };
}

/** undefined: the charset does not have all characters. */
function encodeText(text: string, encode: Encode | undefined): string | undefined {
  const chars = Array.from(text, (char) => encode?.(char));
  return chars.includes(undefined) ? undefined : chars.join('');
}

function findText(text: string, part: string): Ranges {
  const found: Ranges = { starts: [], ends: [], ids: [] };
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) {
    push(found, at, at + part.length, KEPT);
  }
  return found;
}

function push({ starts, ends, ids }: Ranges, start: number, end: number, id: number): void {
  starts.push(start);
  ends.push(end);
  ids.push(id);
}

/** Adds the parts of "found" that are not in "ranges". Parts under "minSize" are left out. */
function merge(ranges: Ranges, found: Ranges, minSize = 1): Ranges {
  if (found.starts.length === 0) {
    return ranges;
  }
  const result: Ranges = { starts: [], ends: [], ids: [] };
  const { starts, ends, ids } = ranges;
  let next = 0;
  let last = 0;
  const addOld = () => {
    last = ends[next] ?? last;
    push(result, starts[next] ?? 0, last, ids[next] ?? 0);
    next++;
  };
  found.starts.forEach((start, index) => {
    const end = found.ends[index] ?? start;
    const id = found.ids[index] ?? 0;
    while ((starts[next] ?? Infinity) <= start) {
      addOld();
    }
    let from = Math.max(start, last);
    while ((starts[next] ?? Infinity) < end) {
      const oldStart = starts[next] ?? 0;
      if (from + minSize <= oldStart) {
        push(result, from, oldStart, id);
      }
      addOld();
      from = last;
    }
    if (from + minSize <= end) {
      push(result, from, end, id);
    }
  });
  while (next < starts.length) {
    addOld();
  }
  return result;
}
