// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { readOpenApi } from '../src/api/openapi';
import { schemaText } from '../src/api/schemaText';
import type { Schema } from '../src/api/types';

const text = (schema: Schema): string => schemaText(schema, () => undefined);

/** The text of the schema of a response, with the names of the file. */
async function inFile(schema: unknown, schemas: Record<string, unknown>, levels?: number) {
  const api = {
    openapi: '3.1.0',
    paths: {
      '/a': { get: { responses: { 200: { content: { 'application/json': { schema } } } } } },
    },
    components: { schemas },
  };
  const read = await readOpenApi(JSON.stringify(api), 'api.json', () => Promise.resolve(undefined));
  if (!read.ok) {
    throw new Error(read.message);
  }
  const operation = await read.document.operation('GET /a');
  return schemaText(operation?.responses[0]?.schema ?? {}, read.document.nameOf, levels);
}
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });

describe('schemaText', () => {
  it('writes objects with required and optional fields', () => {
    expect(
      text({
        type: 'object',
        required: ['productId'],
        properties: { productId: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } },
      }),
    ).toBe('{productId: string, quantity?: int>=1}');
  });

  it.each<[Schema, string]>([
    [{ enum: ['open', 'paid'] }, '"open"|"paid"'],
    [{ const: 'open' }, '"open"'],
    [{ type: 'string', format: 'date-time' }, 'string(date-time)'],
    [{ type: 'string', nullable: true }, 'string|null'],
    [{ type: ['string', 'null'] }, 'string|null'],
    [{ type: 'string', nullable: true, enum: ['a', null, 'b'] }, '"a"|"b"|null'],
    [{ type: 'null' }, 'null'],
    [{ type: ['string', 'integer'] }, 'string|int'],
    [{ type: 'integer', format: 'int64', minimum: 1, maximum: 9 }, 'int>=1<=9'],
    [{ type: 'number', exclusiveMinimum: 0 }, 'number>0'],
    [{ type: 'number', minimum: 0, exclusiveMinimum: true }, 'number>0'],
    [{ type: 'boolean' }, 'boolean'],
    [{ type: 'array', items: { type: 'string' } }, 'string[]'],
    [{ type: 'array', items: { enum: ['a', 'b'] } }, '("a"|"b")[]'],
    [{ type: 'array' }, 'any[]'],
    [{ type: 'object' }, 'object'],
    [{ type: 'object', additionalProperties: { type: 'integer' } }, '{[key]: int}'],
    [{ properties: { a: { type: 'string' } } }, '{a?: string}'],
    [{}, 'any'],
    [{ description: 'No type' }, 'any'],
  ])('%j is %s', (schema, expected) => {
    expect(text(schema)).toBe(expected);
  });

  it('shows the first 20 values of a long enum', () => {
    const shown = text({ enum: Array.from({ length: 30 }, (_, index) => index) });
    expect(shown).toMatch(/^0\|1\|.*\|19\|\.\.\.$/);
  });

  it('joins allOf, oneOf and anyOf', async () => {
    const schemas = { A: { type: 'object' }, B: { type: 'object' } };
    const parts = [ref('A'), ref('B')];
    expect(await inFile({ allOf: parts }, schemas, 0)).toBe('A & B');
    expect(await inFile({ oneOf: parts }, schemas, 0)).toBe('A | B');
    expect(await inFile({ anyOf: parts }, schemas, 0)).toBe('A | B');
    expect(await inFile({ type: 'array', items: { oneOf: parts } }, schemas, 0)).toBe('(A | B)[]');
  });

  it('leaves out the parts of allOf that say nothing, and uses their "required"', () => {
    const base = { type: 'object', properties: { id: { type: 'string' } } };
    expect(
      text({ type: 'object', allOf: [base, { description: 'x' }, { required: ['id'] }] }),
    ).toBe('{id: string}');
  });

  it('leaves out choices that say nothing about the type', () => {
    const choices = [{ required: ['a'] }, { required: ['b'] }];
    const properties = { a: { type: 'string' }, b: { type: 'string' } };
    expect(text({ properties, anyOf: choices })).toBe('{a?: string, b?: string}');
    expect(text({ oneOf: choices })).toBe('any');
    expect(text({ oneOf: [{ type: 'string' }, {}] })).toBe('string | any');
  });

  it('shows the first fields of a wide object, the required ones first', () => {
    const schema = {
      required: ['c'],
      properties: { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' } },
      additionalProperties: { type: 'integer' },
    };
    expect(schemaText(schema, () => undefined, 1, 2)).toBe(
      '{c: string, a?: string, ... 2 more fields}',
    );
    expect(schemaText(schema, () => undefined, 1, 4)).toBe(
      '{a?: string, b?: string, c: string, [key]: int}',
    );
  });

  it('shows three levels, then the name or "object"', async () => {
    const object = (properties: object) => ({ type: 'object', properties });
    const deep = object({ x: { type: 'string' } });
    const third = object({ c: ref('Deep'), d: deep, e: { type: 'array', items: ref('Deep') } });
    const schema = object({ a: object({ b: third }) });
    expect(await inFile(schema, { Deep: deep })).toBe(
      '{a?: {b?: {c?: Deep, d?: object, e?: Deep[]}}}',
    );
  });

  it('ends with the name when a schema points to itself', async () => {
    const node = {
      type: 'object',
      properties: {
        value: { type: 'string' },
        next: ref('Node'),
        all: { type: 'array', items: ref('Node') },
      },
    };
    expect(await inFile(ref('Node'), { Node: node })).toBe(
      '{value?: string, next?: Node, all?: Node[]}',
    );
  });

  it('uses the name of the outer reference, also with a text beside it', async () => {
    const schemas = { Outer: ref('Inner'), Inner: { type: 'string' } };
    expect(await inFile(ref('Outer'), schemas, 0)).toBe('Outer');
    expect(await inFile({ ...ref('Outer'), description: 'x' }, schemas, 0)).toBe('Outer');
  });

  it('takes no name from a reference to a place that is no definition', async () => {
    const schemas = { A: { type: 'object', properties: { list: { items: { type: 'object' } } } } };
    const place = { $ref: '#/components/schemas/A/properties/list/items' };
    expect(await inFile(place, schemas, 0)).toBe('object');
  });

  it('is one line without invisible characters', () => {
    const shown = text({
      properties: { 'a\nb': { type: 'string' }, 'c\u{202e}': { type: 'x\u{2028}y' } },
    });
    expect(shown).toBe('{"a\\nb"?: string, "c"?: x y}');
  });
});
