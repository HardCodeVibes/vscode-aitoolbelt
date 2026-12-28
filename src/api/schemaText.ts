// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: schemas as short types for agents, for example "{productId: string, quantity?: int>=1}".
// The schemas come from a file of a stranger. refs.ts limits their size and depth.

import { type Data, isData, own } from './data';
import type { Schema } from './types';

export type NameOf = (schema: Schema) => string | undefined;

const MAX_ENUM_VALUES = 20;
const MAX_LITERAL_LENGTH = 60;
/** Names of fields that need no quotes. */
const PLAIN_NAME = /^[\p{L}\p{N}_$@.-]+$/u;

/** One line without characters that nobody can see: they could fake a line or hide a text. */
export function oneLine(text: string): string {
  return text
    .replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\u{2800}]/gu, '')
    .trim();
}

export function cut(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '...' : text;
}

interface Type {
  text: string;
  /** It has "|" or "&" on its top level, so it needs brackets inside of other types. */
  isJoined: boolean;
}

const single = (text: string): Type => ({ text, isJoined: false });
const ANY = single('any');
const inBrackets = ({ text, isJoined }: Type): string => (isJoined ? '(' + text + ')' : text);

function joined(types: readonly Type[], separator: string): Type | undefined {
  return types.length > 1
    ? { text: types.map(inBrackets).join(separator), isJoined: true }
    : types[0];
}

/** What is the same for all parts of a schema. */
interface View {
  nameOf: NameOf;
  /** Of each object. */
  maxFields: number;
}

/**
 * The type of a schema on one line. After so many levels of objects, a schema is only its name, or
 * "object" without one. An object with too many fields shows the required ones first.
 */
export function schemaText(
  schema: Schema,
  nameOf: NameOf,
  levels = 3,
  maxFields = Infinity,
): string {
  return oneLine((typeOf(schema, { nameOf, maxFields }, levels, []) ?? ANY).text);
}

/** undefined: the schema says nothing about the type. "required" comes from the allOf around it. */
function typeOf(
  schema: unknown,
  view: View,
  levels: number,
  required: readonly unknown[],
): Type | undefined {
  if (!isData(schema)) {
    return undefined;
  }
  const name = view.nameOf(schema);
  const type =
    name !== undefined && levels === 0
      ? single(name)
      : // Without a type, it is the end of a circle or a schema that only has a name.
        (fullType(schema, view, levels, required) ??
        (name === undefined ? undefined : single(name)));
  return type && isNullable(schema) && type.text !== 'null'
    ? { text: inBracketsForNull(type) + '|null', isJoined: true }
    : type;
}

/** "a"|"b"|null needs no brackets, A & B does. */
const inBracketsForNull = (type: Type): string =>
  type.text.includes(' & ') ? inBrackets(type) : type.text;

function fullType(
  schema: Data,
  view: View,
  levels: number,
  outerRequired: readonly unknown[],
): Type | undefined {
  const parts = listOf(own(schema, 'allOf'));
  const required = [
    ...outerRequired,
    ...[schema, ...parts].flatMap((part) => listOf(own(part, 'required'))),
  ];
  const all = [
    ownType(schema, view, levels, required),
    ...parts.map((part) => typeOf(part, view, levels, required)),
    ...['oneOf', 'anyOf'].map((key) => {
      const choices = listOf(own(schema, key)).map((choice) =>
        typeOf(choice, view, levels, required),
      );
      // Choices that only have other rules, for example "required", say nothing about the type.
      return choices.some((choice) => choice !== undefined)
        ? joined(
            choices.map((choice) => choice ?? ANY),
            ' | ',
          )
        : undefined;
    }),
  ].filter((type) => type !== undefined);
  // "type: object" beside allOf says nothing new.
  const useful = all.filter(({ text }) => text !== 'object');
  return joined(useful.length > 0 ? useful : all.slice(0, 1), ' & ');
}

/** The type without allOf, oneOf and anyOf. */
function ownType(
  schema: Data,
  view: View,
  levels: number,
  required: readonly unknown[],
): Type | undefined {
  const values = Object.hasOwn(schema, 'const') ? [schema['const']] : listOf(own(schema, 'enum'));
  if (values.length > 0) {
    return enumType(values.filter((value) => value !== null || !isNullable(schema)));
  }
  const types = typeNames(schema).map((name) => {
    switch (name) {
      case 'object':
        return objectType(schema, view, levels, required);
      case 'array':
        return single(inBrackets(typeOf(own(schema, 'items'), view, levels, []) ?? ANY) + '[]');
      case 'integer':
        return single('int' + limitsOf(schema));
      case 'number':
        return single(name + limitsOf(schema));
      case 'string': {
        const format = own(schema, 'format');
        return single(typeof format === 'string' ? name + '(' + format + ')' : name);
      }
      default:
        return single(name);
    }
  });
  return joined(types, '|');
}

/** The types without "null" beside another one: isNullable() knows it. */
function typeNames(schema: Data): string[] {
  const type = own(schema, 'type');
  const names = (Array.isArray(type) ? type : [type]).filter((name) => typeof name === 'string');
  if (names.length > 0) {
    return names.length > 1 ? names.filter((name) => name !== 'null') : names;
  }
  if (isData(own(schema, 'properties')) || isData(own(schema, 'additionalProperties'))) {
    return ['object'];
  }
  return isData(own(schema, 'items')) ? ['array'] : [];
}

function isNullable(schema: Data): boolean {
  const type = own(schema, 'type');
  return own(schema, 'nullable') === true || (Array.isArray(type) && type.includes('null'));
}

function enumType(values: readonly unknown[]): Type | undefined {
  const shown = values
    .slice(0, MAX_ENUM_VALUES)
    .map((value) => single(cut(JSON.stringify(value), MAX_LITERAL_LENGTH)));
  return joined(values.length > shown.length ? [...shown, single('...')] : shown, '|');
}

function objectType(schema: Data, view: View, levels: number, required: readonly unknown[]): Type {
  const properties = own(schema, 'properties');
  const others = own(schema, 'additionalProperties');
  if (levels === 0) {
    return single('object');
  }
  const typeText = (value: unknown): string => (typeOf(value, view, levels - 1, []) ?? ANY).text;
  const all = Object.entries(isData(properties) ? properties : {});
  const needed = new Set(required);
  const count = all.length + (isData(others) ? 1 : 0);
  const more = count - view.maxFields;
  const isNeeded = ([name]: [string, unknown]): boolean => needed.has(name);
  const shown =
    more > 0
      ? [...all.filter(isNeeded), ...all.filter((field) => !isNeeded(field))].slice(
          0,
          view.maxFields,
        )
      : all;
  const fields = shown.map(
    ([name, value]) =>
      (PLAIN_NAME.test(name) ? name : JSON.stringify(name)) +
      (needed.has(name) ? ': ' : '?: ') +
      typeText(value),
  );
  if (more > 0) {
    fields.push('... ' + String(count - shown.length) + ' more fields');
  } else if (isData(others)) {
    fields.push('[key]: ' + typeText(others));
  }
  return single(fields.length > 0 ? '{' + fields.join(', ') + '}' : 'object');
}

/** For example ">=1<=100". OpenAPI 3.0 has true for "exclusive", newer files have the number. */
function limitsOf(schema: Data): string {
  const limit = (key: string, exclusiveKey: string, sign: string): string => {
    const value = own(schema, key);
    const exclusive = own(schema, exclusiveKey);
    if (typeof exclusive === 'number') {
      return sign + String(exclusive);
    }
    return typeof value === 'number' ? sign + (exclusive === true ? '' : '=') + String(value) : '';
  };
  return limit('minimum', 'exclusiveMinimum', '>') + limit('maximum', 'exclusiveMaximum', '<');
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
