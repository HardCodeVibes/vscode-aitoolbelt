// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/** Pure: a schema as a short text, like a type of TypeScript. */

import type { Schema } from '../../api/types';

const MAX_LINES = 400;
const MAX_DESCRIPTION = 120;

const isObject = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
const union = (parts: string[]): string => [...new Set(parts)].join(' | ');

export function schemaText(schema: Schema): string {
  const lines = typeOf(schema, 0).split('\n');
  return (lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), '...'] : lines).join('\n');
}

function typeOf(schema: unknown, depth: number): string {
  if (!isObject(schema)) {
    return schema === false ? 'never' : 'any';
  }
  const nullable = schema['nullable'] === true ? ['null'] : [];
  if (Array.isArray(schema['enum'])) {
    return union([...schema['enum'].map((value) => JSON.stringify(value)), ...nullable]);
  }
  if ('const' in schema) {
    return JSON.stringify(schema['const']);
  }
  for (const [key, sign] of [
    ['oneOf', ' | '],
    ['anyOf', ' | '],
    ['allOf', ' & '],
  ] as const) {
    const parts = listOf(schema[key]).map((part) => typeOf(part, depth));
    if (parts.length > 0) {
      const own = isObject(schema['properties']) ? [objectText(schema, depth)] : [];
      return union([[...new Set([...parts, ...own])].join(sign), ...nullable]);
    }
  }
  const { type } = schema;
  const types = (Array.isArray(type) ? listOf(type) : [type]).filter(
    (name): name is string => typeof name === 'string',
  );
  const names = types.length > 0 ? types : [guessType(schema)];
  return union([...names.map((name) => namedType(name, schema, depth)), ...nullable]);
}

function guessType(schema: Schema): string {
  if (isObject(schema['properties'])) {
    return 'object';
  }
  if (isObject(schema['items'])) {
    return 'array';
  }
  // The second visit of a circular schema has only its name.
  return typeof schema['title'] === 'string' ? schema['title'] : 'any';
}

function namedType(name: string, schema: Schema, depth: number): string {
  if (name === 'array') {
    const item = typeOf(schema['items'], depth);
    return (/ [|&] /.test(item) && !item.startsWith('{') ? '(' + item + ')' : item) + '[]';
  }
  if (name === 'object') {
    return objectText(schema, depth);
  }
  const { format } = schema;
  return typeof format === 'string' && format !== '' ? name + ' (' + format + ')' : name;
}

function objectText(schema: Schema, depth: number): string {
  const required = new Set(listOf(schema['required']));
  const properties = isObject(schema['properties']) ? Object.entries(schema['properties']) : [];
  const more = schema['additionalProperties'];
  const members: [name: string, value: unknown][] = [
    ...properties.map(([name, value]): [string, unknown] => [
      JSON.stringify(name) + (required.has(name) ? '' : '?'),
      value,
    ]),
    ...(isObject(more) ? [['[key]', more] as [string, unknown]] : []),
  ];
  if (members.length === 0) {
    return 'object';
  }
  const indent = '  '.repeat(depth);
  const lines = members.map(
    ([name, value]) => indent + '  ' + name + ': ' + typeOf(value, depth + 1) + commentOf(value),
  );
  return ['{', ...lines, indent + '}'].join('\n');
}

function commentOf(schema: unknown): string {
  const text = isObject(schema) ? schema['description'] : undefined;
  if (typeof text !== 'string' || text.trim() === '') {
    return '';
  }
  const line = text.trim().replace(/\s+/g, ' ');
  return '  // ' + (line.length > MAX_DESCRIPTION ? line.slice(0, MAX_DESCRIPTION) + '...' : line);
}
