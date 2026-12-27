// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: turns the text of a JSON or YAML file into plain data. The files are untrusted input, so
// depth and aliases have limits, and the result never has a circle.
import {
  type Alias,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  Lexer,
  LineCounter,
  type Node,
  parseDocument,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml';

import { type Data, isData, keepWritten } from './data';
import { MAX_OPENAPI_BYTES } from './types';

export type ParseResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'syntax' | 'tooBig'; message: string; line?: number };

const MAX_DEPTH = 500;
/** So many values may come from aliases in addition to the written values. */
const MAX_ALIAS_VALUES = 1_000_000;
/** The nodes of a YAML file need about 300 bytes of memory per token. */
const MAX_YAML_TOKENS = 8_000_000;
/** Smaller texts cannot use too much memory, so they are not checked. */
const MIN_CHECKED_LENGTH = 1_000_000;
const TOO_DEEP = 'The file has too many levels.';

/** Reads a file. Values that are not the same as their written text are of the class Written. */
export function parseText(text: string, fileName: string): ParseResult {
  if (Buffer.byteLength(text) > MAX_OPENAPI_BYTES) {
    return { ok: false, reason: 'tooBig', message: 'The file is bigger than 20 MB.' };
  }
  return fileName.toLowerCase().endsWith('.json') ? parseJson(text) : parseYaml(text);
}

function syntaxError(message: string, line?: number): ParseResult {
  return { ok: false, reason: 'syntax', message, ...(line === undefined ? {} : { line }) };
}

// ---- JSON ----

function parseJson(raw: string): ParseResult {
  // Only the end and a byte order mark are cut, so that the lines stay right.
  const text = raw.trimEnd().replace(/^\u{feff}/u, '');
  if (text === '') {
    return { ok: true, value: undefined };
  }
  let value: unknown;
  try {
    value = JSON.parse(text, keepNumber);
  } catch (error) {
    if (error instanceof RangeError) {
      return syntaxError(TOO_DEEP);
    }
    const offset = jsonErrorOffset(text);
    return syntaxError(
      error instanceof Error ? error.message : String(error),
      offset === undefined ? undefined : text.slice(0, offset).split('\n').length,
    );
  }
  return isTooDeep(value) ? syntaxError(TOO_DEEP) : { ok: true, value };
}

/** A reviver for JSON.parse. The type of its third argument is not in the library of TypeScript yet. */
function keepNumber(_key: string, value: unknown, context?: { source?: string }): unknown {
  return typeof value === 'number' && context?.source !== undefined
    ? keepWritten(value, context.source)
    : value;
}

/** Goes level by level, because a recursion could run out of stack. */
function isTooDeep(root: unknown): boolean {
  let level = [root];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) {
      return true;
    }
    const next: unknown[] = [];
    for (const value of level) {
      if (typeof value === 'object' && value !== null) {
        for (const child of Object.values(value)) {
          if (typeof child === 'object' && child !== null) {
            next.push(child);
          }
        }
      }
    }
    level = next;
  }
  return false;
}

const JSON_SPACE = /[ \t\r\n]*/y;
const JSON_STRING = /"(?:[^"\\\r\n\t]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
const JSON_ATOM = /(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?![\w.+-])/y;

/**
 * Where the first error of a broken JSON text is. JSON.parse names the position only in some of
 * its messages, so this reads the tokens again.
 */
function jsonErrorOffset(text: string): number | undefined {
  let offset = 0;
  const match = (expression: RegExp): boolean => {
    expression.lastIndex = offset;
    const found = expression.test(text);
    if (found) {
      offset = expression.lastIndex;
    }
    return found;
  };
  const open: string[] = [];
  let expected: 'value' | 'valueOrEnd' | 'key' | 'keyOrEnd' | 'colon' | 'commaOrEnd' = 'value';
  try {
    for (;;) {
      match(JSON_SPACE);
      const char = text[offset];
      if (char === undefined) {
        return offset;
      }
      const end = open.at(-1);
      if (expected === 'commaOrEnd' && end === undefined) {
        return offset;
      }
      if (char === end && expected !== 'value' && expected !== 'key' && expected !== 'colon') {
        open.pop();
        offset++;
        expected = 'commaOrEnd';
      } else if (expected === 'commaOrEnd') {
        if (char !== ',') {
          return offset;
        }
        offset++;
        expected = end === '}' ? 'key' : 'value';
      } else if (expected === 'colon') {
        if (char !== ':') {
          return offset;
        }
        offset++;
        expected = 'value';
      } else if (expected === 'key' || expected === 'keyOrEnd') {
        if (!match(JSON_STRING)) {
          return offset;
        }
        expected = 'colon';
      } else if (char === '{' || char === '[') {
        open.push(char === '{' ? '}' : ']');
        offset++;
        expected = char === '{' ? 'keyOrEnd' : 'valueOrEnd';
      } else if (match(JSON_STRING) || match(JSON_ATOM)) {
        expected = 'commaOrEnd';
      } else {
        return offset;
      }
    }
  } catch {
    // A very long string can be too much for the regular expression. The line is only a help.
    return undefined;
  }
}

// ---- YAML ----

class YamlProblem extends Error {
  constructor(
    message: string,
    readonly offset?: number,
  ) {
    super(message);
  }
}

/**
 * Counts the tokens without keeping them. The parser keeps all of them, and a file of 20 MB that is
 * full of "[" would use more memory than the extension has.
 */
function checkYamlTokens(text: string): ParseResult | undefined {
  let tokens = 0;
  let openBrackets = 0;
  let marksInLine = 0;
  for (const token of new Lexer().lex(text)) {
    if (token === '[' || token === '{') {
      openBrackets++;
    } else if (token === ']' || token === '}') {
      openBrackets--;
    } else if (token === '-' || token === '?') {
      marksInLine++; // "- - - x" are three lists in one line.
    } else if (token.endsWith('\n')) {
      marksInLine = 0;
    }
    if (openBrackets > MAX_DEPTH || marksInLine > MAX_DEPTH) {
      return syntaxError(TOO_DEEP);
    }
    if (++tokens > MAX_YAML_TOKENS) {
      return { ok: false, reason: 'tooBig', message: 'The file has too many values.' };
    }
  }
  return undefined;
}

/**
 * The package "yaml" makes an Error object for each problem of the text and cannot stop at the first
 * one. Most of the time went into their stack traces, and nobody reads them. "run" must not wait for
 * anything, because the limit is there for all code.
 */
function withoutStackTraces<T>(run: () => T): T {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  try {
    return run();
  } finally {
    Error.stackTraceLimit = limit;
  }
}

function parseYaml(text: string): ParseResult {
  const tooMuch = text.length < MIN_CHECKED_LENGTH ? undefined : checkYamlTokens(text);
  if (tooMuch) {
    return tooMuch;
  }
  const lineCounter = new LineCounter();
  const lineOf = (offset: number | undefined) =>
    offset === undefined ? undefined : lineCounter.linePos(offset).line;
  try {
    const document = withoutStackTraces(() =>
      parseDocument(text, {
        lineCounter,
        logLevel: 'silent',
        prettyErrors: false,
        schema: 'core',
        // The check compares each key with each other key, and that is slow for big files.
        uniqueKeys: false,
      }),
    );
    const error = document.errors[0];
    if (error) {
      // The package "yaml" also reports a full stack as an error of the text.
      const isStackFull = error.message.includes('call stack');
      return syntaxError(isStackFull ? TOO_DEEP : error.message, lineOf(error.pos[0]));
    }
    return { ok: true, value: new YamlReader().read(document.contents) };
  } catch (error) {
    if (error instanceof YamlProblem) {
      return syntaxError(error.message, lineOf(error.offset));
    }
    if (error instanceof RangeError) {
      return syntaxError(TOO_DEEP);
    }
    return syntaxError(error instanceof Error ? error.message : String(error));
  }
}

interface Anchor {
  node: Node;
  value: unknown;
  /** How many values it has, aliases included. */
  size: number;
  /** How many levels are below it, aliases included. */
  height: number;
}

/**
 * Makes plain data from the nodes of the package "yaml". Its own toJS() makes numbers from all keys
 * and refuses files that use one harmless alias more than 100 times.
 */
class YamlReader {
  /** "open" = the value is not complete, so an alias to it would make a circle. */
  private readonly anchors = new Map<string, Anchor | 'open'>();
  private size = 0;
  private aliasSize = 0;
  /** The deepest level so far, in the file or since the last anchor. */
  private deepest = 0;

  read(node: unknown): unknown {
    return this.value(node, 0);
  }

  private value(node: unknown, depth: number): unknown {
    if (isAlias(node)) {
      const anchor = this.target(node);
      this.addAliasSize(anchor.size, node);
      this.enter(depth + anchor.height, node);
      return anchor.value;
    }
    if (!isScalar(node) && !isMap(node) && !isSeq(node)) {
      return null;
    }
    this.enter(depth, node);
    this.size++;
    if (node.anchor === undefined) {
      return this.content(node, depth);
    }
    const start = this.size - 1;
    const deepest = this.deepest;
    this.deepest = depth;
    this.anchors.set(node.anchor, 'open');
    const value = this.content(node, depth);
    const height = this.deepest - depth;
    this.anchors.set(node.anchor, { node, value, size: this.size - start, height });
    this.deepest = Math.max(deepest, this.deepest);
    return value;
  }

  private content(node: Scalar | YAMLMap | YAMLSeq, depth: number): unknown {
    if (isScalar(node)) {
      return scalarValue(node);
    }
    return isMap(node)
      ? this.map(node, depth)
      : node.items.map((item) => this.value(item, depth + 1));
  }

  private enter(depth: number, node: Node): void {
    if (depth > MAX_DEPTH) {
      throw new YamlProblem(TOO_DEEP, node.range?.[0]);
    }
    this.deepest = Math.max(this.deepest, depth);
  }

  private map(node: YAMLMap, depth: number): Data {
    const data: Data = {};
    const merged: Data[] = [];
    for (const pair of node.items) {
      const isMerge = isScalar(pair.key) && pair.key.value === '<<' && pair.key.type === 'PLAIN';
      if (isMerge) {
        const value = this.value(pair.value, depth + 1);
        merged.push(...(Array.isArray(value) ? value : [value]).filter(isData));
        continue;
      }
      const key = this.key(pair.key);
      if (key !== undefined && key !== '__proto__') {
        data[key] = this.value(pair.value, depth + 1);
      }
    }
    for (const source of merged) {
      for (const [key, value] of Object.entries(source)) {
        this.addAliasSize(1, node);
        if (!Object.hasOwn(data, key)) {
          data[key] = value;
        }
      }
    }
    return data;
  }

  /** undefined: the key is a list or a map. OpenAPI has no such keys. */
  private key(node: unknown): string | undefined {
    const scalar = isAlias(node) ? this.target(node).node : node;
    if (scalar === null) {
      return '';
    }
    if (!isScalar(scalar)) {
      return undefined;
    }
    if (isScalar(node) && node.anchor !== undefined) {
      this.anchors.set(node.anchor, { node, value: scalarValue(node), size: 1, height: 0 });
    }
    return writtenText(scalar);
  }

  private target(alias: Alias): Anchor {
    const anchor = this.anchors.get(alias.source);
    if (anchor === undefined || anchor === 'open') {
      const reason = anchor === 'open' ? 'points to itself' : 'has no anchor';
      throw new YamlProblem(`The alias *${alias.source} ${reason}.`, alias.range?.[0]);
    }
    return anchor;
  }

  /** Stops files that are small, but get huge with their aliases ("billion laughs"). */
  private addAliasSize(size: number, node: Node): void {
    this.size += size;
    this.aliasSize += size;
    if (this.aliasSize > MAX_ALIAS_VALUES) {
      throw new YamlProblem('The aliases of the file make too many values.', node.range?.[0]);
    }
  }
}

function writtenText(scalar: Scalar): string {
  return typeof scalar.value === 'string' ? scalar.value : (scalar.source ?? '');
}

function scalarValue(scalar: Scalar): unknown {
  const { value } = scalar;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return keepWritten(value, writtenText(scalar));
  }
  // Tags like !!binary make objects. Their text is enough here.
  return writtenText(scalar);
}
