// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The JSON reader of MicroPython needs very long for a long text: with twice the length, it needs four
// times as long (5 MB: 18 seconds). So long texts are taken out of the JSON. The driver reads them in one
// piece and puts them back. This code works only with bytes: the JavaScript memory of the Worker is small.

/** Shorter texts stay in the JSON. */
const LONG_BYTES = 16 * 1024;
/** Long texts at a deeper place, or below a longer key, stay in the JSON. So the places stay small. */
const MAX_DEPTH = 64;
const MAX_KEY_BYTES = 256;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COLON = 0x3a;
const COMMA = 0x2c;
const LIST = 0x5b;
const LIST_END = 0x5d;
const MAP = 0x7b;
const MAP_END = 0x7d;
const LETTER_U = 0x75;
/** Stands for half a character, which UTF-8 cannot have. */
const REPLACEMENT = '\u{fffd}';

/** One-letter escapes of JSON. All others stand for the same character. */
const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

export interface SplitJson {
  /** The JSON, with "" at the place of each long text. */
  json: Uint8Array;
  /** JSON: a list of [keys and indexes that lead to the text, number of characters]. */
  places: Uint8Array;
  /** All long texts one after the other, as UTF-8. */
  texts: Uint8Array;
}

/** The place of the quote that ends the text. "start" is the first byte of the text. */
function endOfText(json: Uint8Array, start: number): number {
  let at = start;
  while (at < json.length && json[at] !== QUOTE) {
    at += json[at] === BACKSLASH ? 2 : 1;
  }
  return at;
}

/** The character of an escape. "at" is the place after the backslash. */
function escaped(json: Buffer, at: number): { text: string; bytes: number } {
  if (json[at] !== LETTER_U) {
    const letter = String.fromCharCode(json[at] ?? 0);
    return { text: ESCAPES[letter] ?? letter, bytes: 1 };
  }
  // JSON.stringify writes only control characters and halves of characters like this.
  const code = parseInt(json.toString('latin1', at + 1, at + 5), 16);
  return { text: code < 0x80 ? String.fromCharCode(code) : REPLACEMENT, bytes: 5 };
}

/** "json" must come from JSON.stringify without spaces. */
export function splitLongTexts(json: Uint8Array): SplitJson {
  const source = Buffer.from(json.buffer, json.byteOffset, json.length);
  const rest: Buffer[] = [];
  const texts: Buffer[] = [];
  const places: string[] = [];
  /** For each open list or map: the index, or the key as JSON. undefined: the key is too long. */
  const path: (number | string | undefined)[] = [];
  let depth = 0;
  let copied = 0;

  const take = (start: number, end: number): void => {
    const text = Buffer.allocUnsafe(end - start);
    let size = 0;
    let characters = 0;
    for (let at = start; at < end; at++) {
      const byte = source[at] ?? 0;
      if (byte === BACKSLASH) {
        const { text: character, bytes } = escaped(source, at + 1);
        at += bytes;
        size += text.write(character, size);
        characters++;
        continue;
      }
      text[size++] = byte;
      // The other bytes of a character in UTF-8 start with the bits 10.
      if ((byte & 0xc0) !== 0x80) {
        characters++;
      }
    }
    texts.push(text.subarray(0, size));
    places.push(`[[${path.join(',')}],${String(characters)}]`);
    rest.push(source.subarray(copied, start));
    copied = end;
  };

  for (let at = 0; at < source.length; at++) {
    switch (source[at]) {
      case QUOTE: {
        const start = at + 1;
        at = endOfText(source, start);
        if (source[at + 1] === COLON) {
          if (depth <= MAX_DEPTH) {
            path[depth - 1] =
              at - start > MAX_KEY_BYTES ? undefined : source.toString('utf8', start - 1, at + 1);
          }
        } else if (at - start > LONG_BYTES && depth <= MAX_DEPTH && !path.includes(undefined)) {
          take(start, at);
        }
        break;
      }
      case LIST:
      case MAP:
        if (++depth <= MAX_DEPTH) {
          path.push(0);
        }
        break;
      case LIST_END:
      case MAP_END:
        if (depth-- <= MAX_DEPTH) {
          path.pop();
        }
        break;
      case COMMA: {
        // In a map, the next key replaces this.
        const index = path[depth - 1];
        if (depth <= MAX_DEPTH && typeof index === 'number') {
          path[depth - 1] = index + 1;
        }
        break;
      }
    }
  }
  rest.push(source.subarray(copied));
  return {
    json: texts.length === 0 ? json : Buffer.concat(rest),
    places: Buffer.from(`[${places.join(',')}]`),
    texts: Buffer.concat(texts),
  };
}
