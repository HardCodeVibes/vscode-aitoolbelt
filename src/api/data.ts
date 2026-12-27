// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: the plain data of a file, and access to it. YAML and JSON read "1.10" as the number 1.1. Only
// the reader knows if a place is a text or a number, so such values keep both forms until then.

export type Data = Record<string, unknown>;

/** A value whose written text says more than the value, for example 1.10, 0x10, True or ~. */
export class Written {
  constructor(
    readonly value: string | number | boolean | null,
    readonly text: string,
  ) {}
}

export function isData(value: unknown): value is Data {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Written)
  );
}

/** A value, or a Written if its text would get lost. */
export function keepWritten(value: number | boolean | null, text: string): unknown {
  // A number that JavaScript cannot hold, like 12345678901234567890, stays a text.
  const safe = typeof value === 'number' && !isSameNumber(value, text) ? text : value;
  return String(safe) === text ? safe : new Written(safe, text);
}

function isSameNumber(value: number, text: string): boolean {
  if (!Number.isFinite(value)) {
    return false;
  }
  if (/^0[xo]/i.test(text)) {
    return BigInt(text) === BigInt(value);
  }
  return normalNumber(text) === normalNumber(String(value));
}

/** The same text for all ways to write a number: 1.10, 1.1 and 11e-1. */
function normalNumber(text: string): string {
  const [, whole = '', fraction = '', exponent = '0'] =
    /^[+-]?(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text) ?? [];
  const digits = whole + fraction;
  let start = 0;
  let end = digits.length;
  while (start < end && digits[start] === '0') {
    start++;
  }
  while (end > start && digits[end - 1] === '0') {
    end--;
  }
  if (start === end) {
    return '0';
  }
  const power = Number(exponent) - fraction.length + digits.length - end;
  return `${text.startsWith('-') ? '-' : ''}${digits.slice(start, end)}e${power}`;
}

/** The own value of a key as it is in the data. Names like "constructor" never reach the prototype. */
export function raw(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? (value as Data)[key]
    : undefined;
}

/** The own value of a key. */
export function own(value: unknown, key: string): unknown {
  const found = raw(value, key);
  return found instanceof Written ? found.value : found;
}

/** A text as it is written in the file. Everything that is no text, number or boolean is "". */
export function textOf(node: unknown): string {
  const value = node instanceof Written ? (node.value === null ? '' : node.text) : node;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

export function textAt(value: unknown, key: string): string {
  return textOf(raw(value, key));
}

/**
 * How the values beside a schema are read. undefined: as normal data. Else the schema has the type
 * "string", and only the named other types stay what they are.
 */
export type TextMode = string | undefined;

export function textModeOf(type: unknown, nullable: boolean): TextMode {
  const types: unknown[] = Array.isArray(type) ? type : [type];
  if (!types.includes('string')) {
    return undefined;
  }
  return ['null', 'boolean', 'integer', 'number']
    .filter((name) => types.includes(name) || (name === 'null' && nullable))
    .join(' ');
}

/** The final value of an example, a default and the like. */
export function plainValue(node: unknown, mode?: TextMode): unknown {
  const value = node instanceof Written ? node.value : node;
  if (typeof value === 'object' && value !== null) {
    return plainTree(value);
  }
  if (mode === undefined || value === undefined || isKept(value, mode.split(' '))) {
    return value;
  }
  if (!(node instanceof Written)) {
    return value === null ? 'null' : textOf(value);
  }
  // "default:" without a value is no text.
  return node.text === '' ? null : node.text;
}

function isKept(value: unknown, types: readonly string[]): boolean {
  if (typeof value === 'number') {
    return types.includes('number') || (types.includes('integer') && Number.isInteger(value));
  }
  return types.includes(value === null ? 'null' : typeof value);
}

/** Results for the same list or object. Aliases and references can use one very often. */
const lists = new Map<TextMode, WeakMap<object, unknown[]>>();
const trees = new WeakMap<object, unknown>();

/** plainValue() for each entry. */
export function plainList(list: unknown[], mode: TextMode): unknown[] {
  let cache = lists.get(mode);
  if (!cache) {
    cache = new WeakMap();
    lists.set(mode, cache);
  }
  let result = cache.get(list);
  if (!result) {
    result = list.map((node) => plainValue(node, mode));
    cache.set(list, result);
  }
  return result;
}

function plainTree(tree: object): unknown {
  let result = trees.get(tree);
  if (result === undefined) {
    result = Array.isArray(tree)
      ? plainList(tree, undefined)
      : Object.fromEntries(Object.entries(tree).map(([key, node]) => [key, plainValue(node)]));
    trees.set(tree, result);
  }
  return result;
}
