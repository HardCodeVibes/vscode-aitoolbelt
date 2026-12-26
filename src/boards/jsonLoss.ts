// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Finds what JSON.parse and JSON.stringify cannot write back as it was. Pure: no vscode import. */

import { hasHiddenCharacters } from '../bridge/checks';

/**
 * Deeper JSON makes JSON.stringify fail. A chain of 500 replies, the most that the limits allow,
 * needs about 1,000 levels.
 */
const MAX_DEPTH = 1100;
/** A longer key is not shown in a message. */
const MAX_SHOWN_KEY = 50;

/** Strings, numbers and punctuation. true, false, null and blank space are not needed. */
const TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d[\d.eE+-]*|[{}[\]:,]/g;

/** One form for all ways to write a number, without the sign: "1.50e1" and "15" are both "15e0". */
function decimalForm(number: string): string | undefined {
  const parts = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(number);
  if (!parts) {
    return undefined; // Infinity
  }
  const [, whole = '', fraction = '', power = '0'] = parts;
  const digits = (whole + fraction).replace(/^0+/, '');
  // A loop: the regular expression /0+$/ is very slow for some long numbers.
  let length = digits.length;
  while (digits[length - 1] === '0') {
    length--;
  }
  const exponent = Number(power) - fraction.length + digits.length - length;
  return length === 0 ? '0' : `${digits.slice(0, length)}e${exponent}`;
}

function keepsValue(number: string): boolean {
  return decimalForm(number) === decimalForm(String(Number(number)));
}

/**
 * What a write of the board would change or remove, or undefined. "text" must be valid JSON. Without
 * "nameKeys" the answer has no text of the file.
 */
export function lossProblem(text: string, nameKeys = true): string | undefined {
  // One entry per open object or list. A list has no keys.
  const open: (Set<string> | undefined)[] = [];
  let atKey = false;
  const line = (index: number) => text.slice(0, index).split('\n').length;
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    const first = token.charAt(0);
    if (first === '{' || first === '[') {
      atKey = first === '{';
      open.push(atKey ? new Set() : undefined);
      if (open.length > MAX_DEPTH) {
        return `The file is nested deeper than ${MAX_DEPTH} levels.`;
      }
    } else if (first === '}' || first === ']') {
      open.pop();
      atKey = false;
    } else if (first === ',') {
      atKey = open.at(-1) !== undefined;
    } else if (first === '"') {
      const keys = atKey ? open.at(-1) : undefined;
      if (keys) {
        const key = JSON.parse(token) as string;
        if (keys.has(key)) {
          const shown = nameKeys && key.length <= MAX_SHOWN_KEY && !hasHiddenCharacters(key);
          const name = shown ? `the key "${key}"` : 'a key';
          return `Line ${line(index)}: ${name} is there twice in one object.`;
        }
        keys.add(key);
        atKey = false;
      }
    } else if (first !== ':' && !keepsValue(token)) {
      return `Line ${line(index)}: a number cannot be saved without a change of its value.`;
    }
  }
  return undefined;
}
