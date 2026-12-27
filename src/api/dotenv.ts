// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: reads .env files like the npm package "dotenv". A scanner and not one big regular expression:
// the time stays short for big files with open quotes.

/** Name and "=", from the start of a line. ":" with a space works too. */
const START = /[^\S\n]*(?:export[^\S\n]+)?([\w.-]+)(?:[^\S\n]*=|:(?=\s))[^\S\n]*/y;
/** After a closing quote: only a comment. */
const END = /[^\S\n]*(?:#.*)?$/my;
const TEMPLATES = new Set(['example', 'sample', 'template', 'dist']);

export function parseDotenv(text: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  const source = text.replace(/^\u{feff}/u, '').replace(/\r\n?/g, '\n');
  let line = 0;
  while (line < source.length) {
    START.lastIndex = line;
    const name = START.exec(source)?.[1];
    let end = lineEnd(source, line);
    if (name !== undefined) {
      const start = START.lastIndex;
      const close = closingQuote(source, start);
      if (close !== undefined) {
        end = lineEnd(source, close);
      }
      const value =
        close === undefined
          ? (source.slice(start, end).split('#', 1)[0] ?? '').trim()
          : source.slice(start, close + 1);
      values.set(name, unquote(value));
    }
    line = end + 1;
  }
  return values;
}

function lineEnd(source: string, from: number): number {
  const end = source.indexOf('\n', from);
  return end < 0 ? source.length : end;
}

/** The place of the quote that ends the value. undefined: the value is not in quotes. */
function closingQuote(source: string, start: number): number | undefined {
  const quote = source.charAt(start);
  if (!/^["'`]$/.test(quote)) {
    return undefined;
  }
  // A quote after a "\" ends the value only when no other one does, as in 'C:\dir\'.
  const escaped: number[] = [];
  let index = source.indexOf(quote, start + 1);
  while (index >= 0 && source.charAt(index - 1) === '\\') {
    escaped.push(index);
    index = source.indexOf(quote, index + 1);
  }
  if (index >= 0) {
    escaped.push(index);
  }
  return escaped.reverse().find((place) => {
    END.lastIndex = place + 1;
    return END.test(source);
  });
}

function unquote(value: string): string {
  const text = value.replace(/^(["'`])(.*)\1$/s, '$2');
  return value.startsWith('"') ? text.replaceAll('\\n', '\n').replaceAll('\\r', '\r') : text;
}

/** The name of the environment of a file. '' = Default. undefined = the file is no environment. */
export function environmentOf(fileName: string): string | undefined {
  if (fileName === '.env') {
    return '';
  }
  const name = /^\.env\.(.+)$/s.exec(fileName)?.[1];
  return name === undefined || TEMPLATES.has(name.toLowerCase()) ? undefined : name;
}
