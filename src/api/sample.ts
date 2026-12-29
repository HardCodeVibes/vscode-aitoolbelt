// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: example values of a schema, as text of a template: "${name}" is a placeholder, and a "${" of
// an example is "$${". The schemas are untrusted, so there are limits for depth and size.
import { CONSTANT_NAMES } from '../prompts/template';
import { type Data, isData, own } from './data';
import type { Schema } from './types';

/** One request has at most so many values. A long text counts as more than one. */
export const MAX_SAMPLE_VALUES = 20_000;
const CHARACTERS_PER_VALUE = 100;
/** Levels of objects and lists that come from the type. */
const MAX_DEPTH = 5;
/** Examples are data of the user and may be deeper. */
const MAX_EXAMPLE_DEPTH = 100;

/** Names that cannot be a placeholder of the type "text". "__proto__" cannot be a key of the values. */
const RESERVED_NAMES: readonly string[] = [...CONSTANT_NAMES, '__proto__'];
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i;

/** A number that JavaScript cannot hold, as it is written. */
export class NumberText {
  constructor(readonly text: string) {}
}

/** Several schemas that count as one, for example the parts of "allOf". */
type Schemas = readonly unknown[];

/** The parts of a schema that a sample needs. The last part with a key wins. */
interface Flat {
  /** Values of simple keys. */
  keys: Map<string, unknown>;
  properties: Map<string, unknown[]>;
  required: Set<string>;
  items: Schemas | undefined;
  /** How many parts have properties. */
  sources: number;
}

/** The order is the order of their use. */
const EXAMPLE_KEYS = ['example', 'examples'];
const VALUE_KEYS = [...EXAMPLE_KEYS, 'default', 'const', 'enum'];
const LIST_KEYS = new Set(['examples', 'enum']);
const SIMPLE_KEYS = [
  ...VALUE_KEYS,
  'type',
  'format',
  'readOnly',
  'contentMediaType',
  'contentEncoding',
];

export interface FormField {
  /** As in the file, not escaped. */
  name: string;
  isFile: boolean;
  /** Converted for a template. Not there for a file. */
  value?: unknown;
}

export function escapeTemplate(text: string): string {
  return text.replaceAll('${', () => '$${');
}

/** A name that the parser of placeholders reads as it is. */
export function placeholderName(name: string): string {
  const safe = name.replace(/[^\p{L}\p{N}_.-]/gu, '_') || 'value';
  return RESERVED_NAMES.includes(safe) ? safe + '_' : safe;
}

/** Makes the samples of one request. They share the limit. */
export class Sampler {
  private left = MAX_SAMPLE_VALUES;
  private readonly flats = new WeakMap<Schemas, Flat>();

  constructor(
    private readonly placeholder = (name: string) => '${' + placeholderName(name) + '}',
  ) {}

  /** The example of the schema, else a value that fits its type. undefined: the limit is reached. */
  sample(schema: Schema, name: string): unknown {
    return this.build([schema], name, 0);
  }

  /** The given example, else the one of the schema. undefined: there is none, or it is too big. */
  example(schema: Schema, given: unknown, onlyExamples = false): unknown {
    const schemas = [schema];
    const value = given === undefined ? this.valueOf(schemas, onlyExamples) : given;
    return value === undefined ? undefined : this.convert(value, schemas, 0);
  }

  /** The fields of a form. An example that is an object gives the names. */
  formFields(schema: Schema, example: unknown): FormField[] {
    const schemas = [schema];
    const flat = this.flat(schemas);
    const given = [example, this.valueOf(schemas)].find(isData);
    const choice: [string, Schemas, unknown?][] = given
      ? Object.entries(given).map(([name, value]) => [name, flat.properties.get(name) ?? [], value])
      : this.chosenProperties(flat);
    const fields: FormField[] = [];
    for (const [name, parts, value] of choice) {
      if (this.left === 0) {
        break;
      }
      if (!this.spend(name)) {
        continue;
      }
      if (this.areFile(parts)) {
        fields.push({ name, isFile: true });
        continue;
      }
      const converted =
        value === undefined ? this.build(parts, name, 1) : this.convert(value, parts, 1);
      if (converted !== undefined) {
        fields.push({ name, isFile: false, value: converted });
      }
    }
    return fields;
  }

  /** The value is the content of a file. A list counts by its items. */
  isFile(schema: Schema): boolean {
    return this.areFile([schema]);
  }

  private areFile(schemas: Schemas): boolean {
    const flat = this.flat(schemas);
    const { keys, items } = flat;
    const type = typeOf(flat);
    if (type === 'array') {
      return items !== undefined && this.areFile(items);
    }
    return (
      (type === 'string' && keys.get('format') === 'binary') ||
      ((type === 'string' || type === undefined) &&
        keys.has('contentMediaType') &&
        !keys.has('contentEncoding'))
    );
  }

  /** false: nothing is left for this text. */
  spend(text = ''): boolean {
    const cost = 1 + Math.floor(text.length / CHARACTERS_PER_VALUE);
    const isEnough = cost <= this.left;
    // A refused text costs too. Else a long list of them would take forever.
    this.left -= isEnough ? cost : Math.min(1, this.left);
    return isEnough;
  }

  private valueOf(schemas: Schemas, onlyExamples = false): unknown {
    const { keys } = this.flat(schemas);
    return (onlyExamples ? EXAMPLE_KEYS : VALUE_KEYS)
      .map((key) => keys.get(key))
      .find((value) => value !== undefined);
  }

  private build(schemas: Schemas, name: string, depth: number): unknown {
    if (!this.spend(name)) {
      return undefined;
    }
    const value = this.valueOf(schemas);
    const converted = value === undefined ? undefined : this.convert(value, schemas, 0);
    if (converted !== undefined) {
      return converted;
    }
    const flat = this.flat(schemas);
    switch (typeOf(flat)) {
      case 'object':
        return depth < MAX_DEPTH ? this.buildObject(flat, depth) : {};
      case 'array': {
        const entry =
          flat.items && depth < MAX_DEPTH ? this.build(flat.items, name, depth + 1) : undefined;
        return entry === undefined ? [] : [entry];
      }
      case 'integer':
      case 'number':
        return 0;
      case 'boolean':
        return false;
      case 'null':
        return null;
      default:
        break;
    }
    switch (flat.keys.get('format')) {
      case 'date-time':
        return '2026-01-01T00:00:00Z';
      case 'date':
        return '2026-01-01';
      default:
        return this.placeholder(name);
    }
  }

  /** The needed properties, else all that can be written. */
  private chosenProperties(flat: Flat): [string, Schemas][] {
    const writable = [...flat.properties].filter(
      ([, schemas]) => this.flat(schemas).keys.get('readOnly') !== true,
    );
    const needed = writable.filter(([name]) => flat.required.has(name));
    return needed.length > 0 ? needed : writable;
  }

  private buildObject(flat: Flat, depth: number): Data {
    const entries: [string, unknown][] = [];
    for (const [name, schemas] of this.chosenProperties(flat)) {
      if (this.left === 0) {
        break;
      }
      const value = this.build(schemas, name, depth + 1);
      if (value !== undefined) {
        entries.push([escapeTemplate(name), value]);
      }
    }
    return Object.fromEntries(entries);
  }

  /** An example as text of a template. Values that are too much are left out. */
  private convert(value: unknown, schemas: Schemas, depth: number): unknown {
    if (depth > MAX_EXAMPLE_DEPTH || !this.spend(typeof value === 'string' ? value : '')) {
      return undefined;
    }
    if (typeof value === 'string') {
      return JSON_NUMBER.test(value) && isNumber(this.flat(schemas))
        ? new NumberText(value)
        : escapeTemplate(value);
    }
    if (Array.isArray(value)) {
      const items = this.flat(schemas).items ?? [];
      const list: unknown[] = [];
      for (const entry of value) {
        if (this.left === 0) {
          break;
        }
        const converted = this.convert(entry, items, depth + 1);
        if (converted !== undefined) {
          list.push(converted);
        }
      }
      return list;
    }
    if (!isData(value)) {
      return value;
    }
    const { properties } = this.flat(schemas);
    const entries: [string, unknown][] = [];
    for (const [key, child] of Object.entries(value)) {
      if (this.left === 0) {
        break;
      }
      const converted = this.spend(key)
        ? this.convert(child, properties.get(key) ?? [], depth + 1)
        : undefined;
      if (converted !== undefined) {
        entries.push([escapeTemplate(key), converted]);
      }
    }
    return Object.fromEntries(entries);
  }

  private flat(schemas: Schemas): Flat {
    let flat = this.flats.get(schemas);
    if (!flat) {
      flat = {
        keys: new Map(),
        properties: new Map(),
        required: new Set(),
        items: undefined,
        sources: 0,
      };
      this.flats.set(schemas, flat);
      for (const schema of schemas) {
        this.collect(schema, flat);
      }
    }
    return flat;
  }

  /** Goes down without a limit for the depth: refs.ts only gives schemas with at most 200 levels. */
  private collect(schema: unknown, flat: Flat): void {
    if (!isData(schema) || !this.spend()) {
      return;
    }
    const sourcesBefore = flat.sources;
    const parts = [
      ...listOf(own(schema, 'allOf')),
      ...listOf(own(schema, 'oneOf')).slice(0, 1),
      ...listOf(own(schema, 'anyOf')).slice(0, 1),
    ];
    for (const part of parts) {
      this.collect(part, flat);
    }
    const properties = own(schema, 'properties');
    if (isData(properties)) {
      flat.sources++;
      for (const [name, property] of Object.entries(properties)) {
        addProperty(flat, name, property);
      }
    }
    for (const name of listOf(own(schema, 'required'))) {
      if (this.left === 0) {
        break;
      }
      // Only names of properties are of use. So a long list that is used often stays cheap.
      if (typeof name === 'string' && this.spend(name)) {
        flat.required.add(name);
      }
    }
    if (flat.sources - sourcesBefore > 1) {
      this.splitExample(flat);
    }
    for (const key of SIMPLE_KEYS) {
      const value = own(schema, key);
      const first = LIST_KEYS.has(key) ? listOf(value)[0] : value;
      if (first !== undefined) {
        flat.keys.set(key, first);
      }
    }
    const items = own(schema, 'items');
    if (isData(items)) {
      flat.items = [items];
    }
  }

  /** The example of one part does not have the properties of the others. So each property gets its own. */
  private splitExample(flat: Flat): void {
    const key = VALUE_KEYS.find((name) => flat.keys.has(name));
    const example = key === undefined ? undefined : flat.keys.get(key);
    if (!isData(example)) {
      return;
    }
    for (const name of VALUE_KEYS) {
      flat.keys.delete(name);
    }
    for (const [name, value] of Object.entries(example)) {
      if (!this.spend(name)) {
        break;
      }
      addProperty(flat, name, { example: value });
      if (flat.required.size > 0) {
        flat.required.add(name);
      }
    }
  }
}

function addProperty(flat: Flat, name: string, schema: unknown): void {
  const schemas = flat.properties.get(name);
  if (schemas) {
    schemas.push(schema);
  } else {
    flat.properties.set(name, [schema]);
  }
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function typesOf(flat: Flat): unknown[] {
  const type = flat.keys.get('type');
  return Array.isArray(type) ? type : [type];
}

function typeOf(flat: Flat): unknown {
  const types = typesOf(flat);
  const type = types.find((name) => name !== 'null') ?? types[0];
  if (type !== undefined) {
    return type;
  }
  return flat.properties.size > 0 ? 'object' : flat.items ? 'array' : undefined;
}

function isNumber(flat: Flat): boolean {
  const types = typesOf(flat);
  return !types.includes('string') && (types.includes('integer') || types.includes('number'));
}
