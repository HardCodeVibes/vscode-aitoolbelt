// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { schemaText } from '../../src/webview/api/schemaText';

describe('schemaText', () => {
  it('writes an object with its parts', () => {
    const schema = {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', format: 'uuid', description: 'The\n id' },
        currency: { enum: ['EUR', 'USD'] },
        items: { type: 'array', items: { properties: { count: { type: ['integer', 'null'] } } } },
      },
    };
    expect(schemaText(schema)).toBe(
      [
        '{',
        '  "id": string (uuid)  // The id',
        '  "currency"?: "EUR" | "USD"',
        '  "items"?: {',
        '    "count"?: integer | null',
        '  }[]',
        '}',
      ].join('\n'),
    );
  });

  it.each([
    [{}, 'any'],
    // The second visit of a circular schema.
    [{ title: 'Node' }, 'Node'],
    [{ oneOf: [{ type: 'string' }, { type: 'number' }] }, 'string | number'],
    [{ allOf: [{ title: 'A' }, { title: 'B' }], nullable: true }, 'A & B | null'],
    [{ type: 'array', items: { type: ['string', 'null'] } }, '(string | null)[]'],
    [{ type: 'object', additionalProperties: { type: 'string' } }, '{\n  [key]: string\n}'],
    [{ const: 1 }, '1'],
  ])('%j', (schema, text) => {
    expect(schemaText(schema)).toBe(text);
  });

  it('cuts a very long one', () => {
    const properties = Object.fromEntries(
      Array.from({ length: 900 }, (_, i) => ['p' + String(i), {}]),
    );
    expect(schemaText({ properties }).split('\n')).toHaveLength(401);
  });
});
