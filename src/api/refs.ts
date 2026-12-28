// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: resolves the $ref values of OpenAPI files, in the file and in other files.
import { posix } from 'node:path';

import {
  type Data,
  isData,
  own,
  plainList,
  plainValue,
  raw,
  type TextMode,
  textModeOf,
  textOf,
} from './data';
import { parseText } from './parse';
import type { Schema } from './types';

export type ReadRef = (relativePath: string) => Promise<string | undefined>;

export interface SourceFile {
  /** Relative to the folder of the main file, with "/". */
  path: string;
  root: unknown;
}

/** An object and the file that has it. A $ref in the object is relative to this file. */
export interface Located {
  value: Data;
  file: SourceFile;
}

interface Target {
  /** File and pointer. Two spellings of the same target have the same ID. */
  id: string;
  name: string;
  value: unknown;
  file: SourceFile;
}

/** Limits for one endpoint. Few references can make billions of values. */
const MAX_VALUES = 200_000;
/** The limit for the list of all endpoints. 30,000 endpoints need about 300,000. */
const MAX_LIST_VALUES = 1_000_000;
/** References that only point to the next reference. */
const MAX_HOPS = 20;
const MAX_SCHEMA_VALUES = 20_000;
const MAX_SCHEMA_DEPTH = 200;
/** References that are part of the way to another reference. */
const MAX_POINTER_HOPS = 20;

/**
 * IDs of targets whose last part is the name of a schema: a definition, or a file with schemas. Not for
 * example "#/paths/~1a/get/responses/200/content/application~1json/schema".
 */
const NAMED_TARGET = /#(?:|\/[^/]+|.*\/(?:schemas|definitions|\$defs)\/[^/]+)$/;

const TOO_BIG = 'This endpoint is very big. Some parts of its schemas are not shown.';

const SCHEMA_KEYS = new Set([
  'additionalItems',
  'additionalProperties',
  'allOf',
  'anyOf',
  'contains',
  'contentSchema',
  'else',
  'if',
  'items',
  'not',
  'oneOf',
  'prefixItems',
  'propertyNames',
  'then',
  'unevaluatedItems',
  'unevaluatedProperties',
]);
const SCHEMA_MAP_KEYS = new Set(['dependentSchemas', 'patternProperties', 'properties']);
/** Only targets of references. The result has the referenced schemas in their places. */
const DEFINITION_KEYS = new Set(['$defs', 'definitions']);

/** Texts of a schema. The parser may have read them as numbers. */
const TEXT_KEYS = new Set(['$comment', 'description', 'format', 'pattern', 'title']);
/** Values that belong to the type of the schema. */
const VALUE_KEYS = new Set(['const', 'default', 'example']);
const VALUE_LIST_KEYS = new Set(['enum', 'examples']);

/** How much work is left. Readers can share one. */
export class Budget {
  constructor(private left: number) {}

  static forList(): Budget {
    return new Budget(MAX_LIST_VALUES);
  }

  /** false: nothing is left. */
  spend(count: number): boolean {
    this.left -= count;
    return !this.isUsedUp;
  }

  get isUsedUp(): boolean {
    return this.left < 0;
  }
}

/** The files of one document. Each file is read once. */
export class RefFiles {
  /** The references are put in place, so the names of the schemas would get lost. */
  readonly schemaNames = new WeakMap<Schema, string>();
  private readonly files = new Map<string, Promise<SourceFile | { problem: string }>>();

  constructor(
    readonly main: SourceFile,
    private readonly readRef: ReadRef,
  ) {
    this.files.set(main.path, Promise.resolve(main));
  }

  load(path: string): Promise<SourceFile | { problem: string }> {
    let file = this.files.get(path);
    if (!file) {
      file = this.read(path);
      this.files.set(path, file);
    }
    return file;
  }

  private async read(path: string): Promise<SourceFile | { problem: string }> {
    let text: string | undefined;
    try {
      text = await this.readRef(path);
    } catch {
      // The caller shows the same problem as for a missing file.
    }
    if (text === undefined) {
      return { problem: `This file cannot be read: ${path}` };
    }
    const result = parseText(text, path);
    if (result.ok) {
      return { path, root: result.value };
    }
    if (result.reason === 'tooBig') {
      return { problem: `This file is bigger than 20 MB: ${path}` };
    }
    const place = result.line === undefined ? '' : ` in line ${result.line}`;
    return { problem: `This file has an error${place}: ${path}` };
  }
}

/** Resolves references, for example of one endpoint, collects the problems and watches the limits. */
export class RefReader {
  private readonly found = new Set<string>();
  private schemaValues = 0;

  constructor(
    private readonly files: RefFiles,
    private readonly budget = new Budget(MAX_VALUES),
  ) {}

  get problems(): string[] {
    return [...this.found];
  }

  addProblem(problem: string): void {
    this.found.add(problem);
  }

  /** Follows the $ref of an object that is no schema. undefined: no object, or a problem. */
  async follow(start: unknown, startFile: SourceFile): Promise<Located | undefined> {
    let value = start;
    let file = startFile;
    const beside: Data = {};
    const visited = new Set<string>();
    while (isData(value)) {
      const ref = own(value, '$ref');
      if (typeof ref !== 'string') {
        // The caller reads all keys, and many references can point to the same big object.
        if (!this.budget.spend(1 + Object.keys(value).length)) {
          this.addProblem(TOO_BIG);
          return undefined;
        }
        return { value: visited.size === 0 ? value : { ...value, ...beside }, file };
      }
      if (visited.size === MAX_HOPS) {
        this.addProblem(`This reference has more than ${MAX_HOPS} steps: ${firstRef(start)}`);
        return undefined;
      }
      const target = await this.resolve(ref, file);
      if (!target) {
        return undefined;
      }
      if (visited.has(target.id)) {
        this.addProblem(`This reference points to itself: ${ref}`);
        return undefined;
      }
      visited.add(target.id);
      // OpenAPI 3.1 allows these two keys beside a $ref. The first one wins.
      for (const key of ['summary', 'description']) {
        const text = raw(value, key);
        if (text !== undefined) {
          beside[key] ??= text;
        }
      }
      ({ value, file } = target);
    }
    return undefined;
  }

  /** The schema with all references in place. A circle ends as { title: name }. */
  async schema(value: unknown, file: SourceFile): Promise<Schema> {
    this.schemaValues = MAX_SCHEMA_VALUES;
    const result = await this.expand(value, file, []);
    return isData(result) ? result : {};
  }

  private async expand(
    value: unknown,
    file: SourceFile,
    trail: readonly string[],
    depth = 0,
  ): Promise<unknown> {
    if (!isData(value)) {
      return plainValue(value);
    }
    if (depth > MAX_SCHEMA_DEPTH) {
      this.addProblem(TOO_BIG);
      return {};
    }
    if (!this.spend(1)) {
      return {};
    }
    const ref = own(value, '$ref');
    if (typeof ref !== 'string') {
      return this.expandKeys(value, file, trail, depth, schemaTextMode(value));
    }
    const target = await this.resolve(ref, file);
    let result: unknown = {};
    let name: string | undefined;
    if (target) {
      const isCircle = trail.includes(target.id);
      name = isCircle || NAMED_TARGET.test(target.id) ? target.name : undefined;
      result = isCircle
        ? { title: target.name }
        : await this.expand(target.value, target.file, [...trail, target.id], depth + 1);
    }
    const base = isData(result) ? result : {};
    const mode = schemaTextMode(value) ?? schemaTextMode(base);
    const beside = await this.expandKeys(value, file, trail, depth, mode, '$ref');
    if (Object.keys(beside).length === 0) {
      return this.named(result, name);
    }
    // References with keys beside them can copy the same big schema again and again.
    return this.named(this.spend(mergeSize(base)) ? mergeSchemas(base, beside) : beside, name);
  }

  /** Each result of a reference is a new object, so a name never reaches another schema. */
  private named(schema: unknown, name: string | undefined): unknown {
    if (name !== undefined && isData(schema)) {
      this.files.schemaNames.set(schema, name);
    }
    return schema;
  }

  private async expandKeys(
    value: Data,
    file: SourceFile,
    trail: readonly string[],
    depth: number,
    mode: TextMode,
    skippedKey?: string,
  ): Promise<Data> {
    const result: Data = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === '__proto__' || key === skippedKey || DEFINITION_KEYS.has(key)) {
        continue;
      }
      if (!this.spend(1)) {
        break;
      }
      if (SCHEMA_MAP_KEYS.has(key) && isData(child)) {
        const map: Data = {};
        for (const [name, schema] of Object.entries(child)) {
          if (name === '__proto__') {
            continue;
          }
          if (!this.spend(1)) {
            break;
          }
          map[name] = await this.expand(schema, file, trail, depth + 1);
        }
        result[key] = map;
      } else if (SCHEMA_KEYS.has(key) && Array.isArray(child)) {
        const list: unknown[] = [];
        for (const schema of child) {
          if (!this.spend(1)) {
            break;
          }
          list.push(await this.expand(schema, file, trail, depth + 1));
        }
        result[key] = list;
      } else {
        result[key] = SCHEMA_KEYS.has(key)
          ? await this.expand(child, file, trail, depth + 1)
          : schemaValue(key, child, mode);
      }
    }
    return result;
  }

  /** false: a limit is reached. */
  private spend(count: number): boolean {
    this.schemaValues -= count;
    if (this.budget.spend(count) && this.schemaValues >= 0) {
      return true;
    }
    this.addProblem(TOO_BIG);
    return false;
  }

  private async resolve(ref: string, file: SourceFile, hops = 0): Promise<Target | undefined> {
    // Long pointers cost time too.
    if (!this.budget.spend(1 + Math.floor(ref.length / 100))) {
      this.addProblem(TOO_BIG);
      return undefined;
    }
    const hash = ref.indexOf('#');
    const filePart = hash < 0 ? ref : ref.slice(0, hash);
    const targetFile = filePart === '' ? file : await this.loadFile(ref, filePart, file);
    if (!targetFile) {
      return undefined;
    }
    const tokens = pointerTokens(hash < 0 ? '' : ref.slice(hash + 1));
    if (!tokens) {
      this.addProblem(`This reference is not found: ${ref}`);
      return undefined;
    }
    return this.walk(ref, targetFile, tokens, hops);
  }

  private async loadFile(
    ref: string,
    filePart: string,
    from: SourceFile,
  ): Promise<SourceFile | undefined> {
    if (/^(?:https?:)?\/\//i.test(filePart)) {
      this.addProblem(`This address on the web is not read: ${ref}`);
      return undefined;
    }
    // The path check of the caller must see "..\" as a step up, too.
    const path = decode(filePart).replaceAll('\\', '/');
    if (/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(path)) {
      this.addProblem(`This reference is not supported: ${ref}`);
      return undefined;
    }
    const file = await this.files.load(posix.join(posix.dirname(from.path), path));
    if ('problem' in file) {
      this.addProblem(file.problem);
      return undefined;
    }
    return file;
  }

  /** Goes down the pointer. References on the way are followed. */
  private async walk(
    ref: string,
    startFile: SourceFile,
    tokens: readonly string[],
    hops: number,
  ): Promise<Target | undefined> {
    let file = startFile;
    let value = startFile.root;
    let id = file.path + '#';
    for (const token of tokens) {
      let next = own(value, token);
      const through = own(value, '$ref');
      if (next === undefined && typeof through === 'string' && hops < MAX_POINTER_HOPS) {
        const target = await this.resolve(through, file, hops + 1);
        if (!target) {
          return undefined; // resolve() has added the problem.
        }
        ({ file, id } = target);
        next = own(target.value, token);
      }
      if (next === undefined) {
        this.addProblem(`This reference is not found: ${ref}`);
        return undefined;
      }
      value = next;
      id += '/' + token.replaceAll('~', '~0').replaceAll('/', '~1');
    }
    const name = tokens.at(-1) ?? posix.basename(file.path, posix.extname(file.path));
    return { id, name, value, file };
  }
}

/** The parts of a JSON pointer. undefined: it is no pointer. */
function pointerTokens(fragment: string): string[] | undefined {
  const pointer = decode(fragment);
  if (pointer === '') {
    return [];
  }
  if (!pointer.startsWith('/')) {
    return undefined;
  }
  // The order is important: "~01" is "~1" and not "/".
  return pointer
    .slice(1)
    .split('/')
    .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function firstRef(value: unknown): string {
  return textOf(raw(value, '$ref'));
}

/** How the values of a schema are read, for example its "default" and the "example" beside it. */
export function schemaTextMode(schema: Data): TextMode {
  return textModeOf(own(schema, 'type'), own(schema, 'nullable') === true);
}

/** A part of a schema that is data and no schema. A $ref in it is only text. */
function schemaValue(key: string, node: unknown, mode: TextMode): unknown {
  if (TEXT_KEYS.has(key)) {
    return plainValue(node, '');
  }
  if (key === 'required' && Array.isArray(node)) {
    return plainList(node, '');
  }
  if (VALUE_LIST_KEYS.has(key) && Array.isArray(node)) {
    return plainList(node, mode);
  }
  return plainValue(node, VALUE_KEYS.has(key) ? mode : undefined);
}

/** How many values mergeSchemas() copies. */
function mergeSize(schema: Data): number {
  const required = schema['required'];
  return (
    Object.keys(schema).length +
    (isData(schema['properties']) ? Object.keys(schema['properties']).length : 0) +
    (Array.isArray(required) ? required.length : 0)
  );
}

/** Keys beside a $ref add to the schema. Its own properties must not get lost. */
function mergeSchemas(base: Data, beside: Data): Data {
  const merged = { ...base, ...beside };
  if (isData(base['properties']) && isData(beside['properties'])) {
    merged['properties'] = { ...base['properties'], ...beside['properties'] };
  }
  const lists: unknown[] = [base['required'], beside['required']];
  if (lists.every((list) => Array.isArray(list))) {
    merged['required'] = [...new Set<unknown>(lists.flat())];
  }
  return merged;
}
