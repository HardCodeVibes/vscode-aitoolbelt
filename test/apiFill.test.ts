// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fillRequest, type RequestServer, serverText } from '../src/api/fill';
import { readOpenApi } from '../src/api/openapi';
import { MAX_SAMPLE_VALUES, Sampler } from '../src/api/sample';
import type { ApiBody, ApiOperation, ApiParameter, Schema } from '../src/api/types';
import { API_PLACEHOLDER_TYPES, collectFields, parseTemplate } from '../src/prompts/template';

const FIXTURES = join(__dirname, 'fixtures', 'api');
const SERVER = serverOf('https://a.b');

function serverOf(url: string, typed = false): RequestServer {
  return { url, typed };
}

function operation(changes: Partial<ApiOperation> = {}, method = 'GET', path = '/p'): ApiOperation {
  return {
    endpoint: { id: method + ' ' + path, method, path, title: '', tags: [], deprecated: false },
    description: '',
    parameters: [],
    responses: [],
    security: [],
    problems: [],
    ...changes,
  };
}

function parameter(changes: Partial<ApiParameter>): ApiParameter {
  return { name: 'q', in: 'query', required: true, schema: { type: 'string' }, ...changes };
}

function fillParameters(...parameters: Partial<ApiParameter>[]): string {
  return fillRequest(operation({ parameters: parameters.map(parameter) }), SERVER);
}

function fillBody(body: Partial<ApiBody>, changes: Partial<ApiOperation> = {}): string {
  const full = { contentType: 'application/json', schema: {}, ...body };
  return fillRequest(operation({ body: full, ...changes }, 'POST'), SERVER);
}

/** The body of a filled request. */
function bodyOf(body: Partial<ApiBody>, changes: Partial<ApiOperation> = {}): string {
  const text = fillBody(body, changes);
  return text.slice(text.indexOf('\n\n') + 2);
}

describe('fillRequest', () => {
  it('fills an endpoint of a file', async () => {
    const text = await readFile(join(FIXTURES, 'shop-3.1.yaml'), 'utf8');
    const result = await readOpenApi(text, 'shop-3.1.yaml', (path) =>
      readFile(join(FIXTURES, path), 'utf8'),
    );
    const addItem = result.ok
      ? await result.document.operation('POST /carts/{cartId}/items')
      : undefined;
    expect(addItem && fillRequest(addItem, serverOf('https://api.shop.example/v2'))).toBe(
      [
        'POST https://api.shop.example/v2/carts/${cartId}/items',
        'Authorization: Bearer ${token:secret}',
        'Content-Type: application/json',
        'Accept: application/json',
        '',
        '{',
        '  "productId": "${productId}",',
        '  "quantity": 2',
        '}',
      ].join('\n'),
    );
  });

  it.each([
    [undefined, '${baseUrl}/p'],
    ['', '${baseUrl}/p'],
    ['/', '${baseUrl}/p'],
    ['/v2', '${baseUrl}/v2/p'],
    ['./v2/', '${baseUrl}/v2/p'],
    ['https://a.b/', 'https://a.b/p'],
    ['//a.b/v1', 'https://a.b/v1/p'],
    ['https://{region}.a.b', 'https://${region}.a.b/p'],
    ['{scheme}://a.b', '${scheme}://a.b/p'],
    ['{baseUrl}/v1', '${baseUrl}/v1/p'],
    ['/{version}', '${baseUrl}/${version}/p'],
  ])('starts with ${baseUrl} without a server or with a relative one: %s', (server, address) => {
    expect(fillRequest(operation(), server === undefined ? undefined : serverOf(server))).toBe(
      'GET ' + address,
    );
  });

  it.each([
    ['${BASE_URL:dotenv}/v2/', '${BASE_URL:dotenv}/v2/p'],
    [' https://${host}/a b?x#y ', 'https://${host}/a%20b/p'],
    ["${B:env:'https://a.b?x#y/'}/v2?z", "${B:env:'https://a.b?x#y/'}/v2/p"],
    ['/v2', '${baseUrl}/v2/p'],
    ['https://a.b/{x}', 'https://a.b/{x}/p'],
    ['https://a.b/${x', 'https://a.b/%24{x/p'],
    ['https://a.b/$${x}', 'https://a.b/%24{x}/p'],
  ])('keeps the placeholders of a server that the user typed: %s', (server, address) => {
    expect(fillRequest(operation(), serverOf(server, true))).toBe('GET ' + address);
  });

  it('never uses a name of a typed server for another value', () => {
    const text = fillRequest(
      operation({ security: [{ kind: 'bearer' }] }, 'GET', '/{id}'),
      serverOf('https://${id:env}/${token}', true),
    );
    expect(text).toBe(
      'GET https://${id:env}/${token}/${id_2}\nAuthorization: Bearer ${token_2:secret}',
    );
    const parsed = parseTemplate(text, API_PLACEHOLDER_TYPES);
    expect([...parsed.errors, ...collectFields(parsed).errors]).toEqual([]);
  });

  it('gives the text of a server for buildRequest', () => {
    expect(serverText(serverOf('https://{r}.a.b/${x}/'))).toBe('https://${r}.a.b/%24${x}');
    expect(serverText(serverOf('${B:dotenv}/', true))).toBe('${B:dotenv}');
  });

  it('gives two different names two placeholders, and the same name one', () => {
    expect(fillParameters({ name: 'a b' }, { name: 'a_b' }, { name: 'a b', in: 'header' })).toBe(
      'GET https://a.b/p?a%20b=${a_b}&a_b=${a_b_2}',
    );
    expect(fillParameters({ name: 'a' }, { name: 'a', in: 'cookie' })).toBe(
      'GET https://a.b/p?a=${a}\nCookie: a=${a}',
    );
    const parameters = ['token', 'token_2', 'token'].map((name) => parameter({ name }));
    const text = fillRequest(operation({ parameters, security: [{ kind: 'bearer' }] }), SERVER);
    expect(text).toBe(
      'GET https://a.b/p?token=${token_2}&token_2=${token_2_2}&token=${token_2}\n' +
        'Authorization: Bearer ${token:secret}',
    );
  });

  it('writes a needed Authorization header as a secret, and leaves out headers of the sender', () => {
    const names = ['authorization', 'Host', 'content-length', 'Transfer-Encoding'];
    const parameters = names.map((name) => ({ name, in: 'header' as const, example: 'x' }));
    expect(fillParameters(...parameters)).toBe('GET https://a.b/p\nauthorization: ${token:secret}');
    const withLogin = operation({
      parameters: parameters.map(parameter),
      security: [{ kind: 'basic' }],
    });
    expect(fillRequest(withLogin, SERVER)).toBe(
      'GET https://a.b/p\nAuthorization: Basic ${user}:${password:secret}',
    );
  });

  it('does not use "." or ".." as example of a path parameter', () => {
    const parameters = ['.', '..', '...'].map((example, index) =>
      parameter({ name: 'p' + String(index), in: 'path', example }),
    );
    expect(fillRequest(operation({ parameters }, 'GET', '/{p0}/{p1}/{p2}'), SERVER)).toBe(
      'GET https://a.b/${p0}/${p1}/...',
    );
  });

  it('adds needed query parameters, and optional ones only with an example', () => {
    expect(
      fillParameters(
        { name: 'page', required: false, example: 1 },
        { name: 'limit', required: false, schema: { type: 'integer', examples: [20] } },
        { name: 'search', required: false },
        { name: 'sort', required: false, schema: { default: 'name', enum: ['name'] } },
      ),
    ).toBe('GET https://a.b/p?page=1&limit=20');
    expect(fillParameters({}, { name: 'n', schema: { type: 'integer' } })).toBe(
      'GET https://a.b/p?q=${q}&n=${n}',
    );
    expect(fillParameters({ schema: { enum: ['x', 'y'] } })).toBe('GET https://a.b/p?q=x');
  });

  it('encodes examples in the query, but no placeholders', () => {
    expect(fillParameters({ name: 'a b', example: 'ä &=#\n${x}' }, { name: 'c d' })).toBe(
      'GET https://a.b/p?a%20b=%C3%A4%20%26%3D%23%0A%24%7Bx%7D&c%20d=${c_d}',
    );
    expect(fillParameters({ example: '\u{d800}' })).toBe('GET https://a.b/p?q=%EF%BF%BD');
  });

  it('repeats a query parameter for a list, and writes an object as JSON', () => {
    expect(fillParameters({ example: ['a', 'b&c'] })).toBe('GET https://a.b/p?q=a&q=b%26c');
    expect(fillParameters({ example: { a: 1 } })).toBe('GET https://a.b/p?q=%7B%22a%22%3A1%7D');
  });

  it('uses the example of a path parameter, else a placeholder', () => {
    const parameters = [
      parameter({ name: 'a', in: 'path', example: 'x/1' }),
      parameter({ name: 'b', in: 'path', schema: { type: 'integer' } }),
      parameter({ name: 'e', in: 'path', example: '' }),
    ];
    expect(fillRequest(operation({ parameters }, 'GET', '/{a}/{b}/{c}/{e}'), SERVER)).toBe(
      'GET https://a.b/x%2F1/${b}/${c}/${e}',
    );
  });

  it('writes needed headers and cookies', () => {
    expect(
      fillParameters(
        { name: 'X-A', in: 'header', example: 'one' },
        { name: 'X-B', in: 'header' },
        { name: 'X-C', in: 'header', required: false, example: 'no' },
        { name: 'c1', in: 'cookie', example: 'a;b' },
        { name: 'c2', in: 'cookie' },
      ),
    ).toBe('GET https://a.b/p\nX-A: one\nX-B: ${X-B}\nCookie: c1=a%3Bb; c2=${c2}');
  });

  it('writes API keys', () => {
    const withKey = (place: 'header' | 'query' | 'cookie', name: string) =>
      fillRequest(operation({ security: [{ kind: 'apiKey', in: place, name }] }), SERVER);
    expect(withKey('header', 'X-Key')).toBe('GET https://a.b/p\nX-Key: ${apiKey:secret}');
    expect(withKey('query', 'key')).toBe('GET https://a.b/p?key=${apiKey:secret}');
    expect(withKey('cookie', 'sid')).toBe('GET https://a.b/p\nCookie: sid=${apiKey:secret}');
  });

  it('gives two API keys two names, and writes one Cookie header', () => {
    const text = fillRequest(
      operation({
        security: [
          { kind: 'apiKey', in: 'header', name: 'X-App' },
          { kind: 'apiKey', in: 'cookie', name: 'sid' },
        ],
        parameters: [parameter({ name: 'c', in: 'cookie' })],
      }),
      SERVER,
    );
    expect(text).toBe(
      'GET https://a.b/p\nX-App: ${apiKey:secret}\nCookie: sid=${apiKey_2:secret}; c=${c}',
    );
  });

  it('writes basic, and only one Authorization header', () => {
    expect(
      fillRequest(operation({ security: [{ kind: 'basic' }, { kind: 'bearer' }] }), SERVER),
    ).toBe('GET https://a.b/p\nAuthorization: Basic ${user}:${password:secret}');
  });

  it('never uses the name of a login for another value', () => {
    const schema = { properties: { user: {}, password: {} } };
    const body = bodyOf({ schema }, { security: [{ kind: 'basic' }] });
    expect(JSON.parse(body)).toEqual({ user: '${user_2}', password: '${password_2}' });
  });

  it('keeps ${ of an example as text', () => {
    const schema = { properties: { a: { example: 'a ${b}' }, 'k${x}': { example: 1 } } };
    expect(bodyOf({ schema })).toBe('{\n  "a": "a $${b}",\n  "k$${x}": 1\n}');
    expect(fillParameters({ name: 'X', in: 'header', example: 'a ${b}' })).toContain('X: a $${b}');
    expect(fillBody({ contentType: "a/b; ${x:script:'y.js'}" })).toContain(
      "Content-Type: a/b; $${x:script:'y.js'}",
    );
  });

  it('GET has no body, and a form body is a=1&b=${b}', () => {
    const schema = { properties: { a: { example: 1 }, b: {} } };
    const body = { contentType: 'application/json', schema };
    expect(fillRequest(operation({ body }), SERVER)).toBe('GET https://a.b/p');
    const form = 'application/x-www-form-urlencoded';
    expect(fillBody({ contentType: form, schema })).toBe(
      'POST https://a.b/p\nContent-Type: ' + form + '\n\na=1&b=${b}',
    );
    expect(bodyOf({ contentType: form, example: { a: ['x y', '${z}'] } })).toBe(
      'a=x%20y&a=%24%7Bz%7D',
    );
  });

  it('leaves the body of other types empty, except with a text as example', () => {
    expect(fillBody({ contentType: 'application/xml', schema: { example: 'x' } })).toBe(
      'POST https://a.b/p\nContent-Type: application/xml',
    );
    expect(bodyOf({ contentType: 'text/plain', example: 'hi' })).toBe('hi');
    expect(fillBody({ contentType: '*/*' })).toBe('POST https://a.b/p');
  });

  it('writes numbers that JavaScript cannot hold without quotes', () => {
    const long = '12345678901234567890';
    const schema = {
      properties: {
        a: { type: 'integer', example: long },
        b: { type: ['number', 'null'], default: long },
        c: { type: 'string', example: long },
        d: { type: 'integer', example: '1, "x": 2' },
      },
    };
    expect(bodyOf({ schema })).toBe(
      '{\n  "a": ' +
        long +
        ',\n  "b": ' +
        long +
        ',\n  "c": "' +
        long +
        '",\n  "d": "1, \\"x\\": 2"\n}',
    );
    expect(bodyOf({ schema, example: { a: long, c: long } })).toBe(
      '{\n  "a": ' + long + ',\n  "c": "' + long + '"\n}',
    );
  });

  it('writes JSON like JSON.stringify, also a JSON text as example', () => {
    const example = { a: [], b: {}, c: [1, [null, true]], 'd"': 'x"\n' };
    expect(bodyOf({ example })).toBe(JSON.stringify(example, null, 2));
    expect(bodyOf({ example: '{"a":1}' })).toBe('{"a":1}');
    expect(bodyOf({ example: '{"a":1}', schema: { type: 'string' } })).toBe('"{\\"a\\":1}"');
  });

  it('takes the type of the first 2xx response for Accept', () => {
    const responses = [
      { status: '404', description: '', contentType: 'text/html' },
      { status: '200', description: '', contentType: 'text/csv' },
    ];
    expect(fillRequest(operation({ responses }), SERVER)).toBe(
      'GET https://a.b/p\nAccept: text/csv',
    );
  });

  it('never makes a new line in the head', () => {
    const bad = 'x\r\nEvil: 1\u{2028}\u{85}y';
    const text = fillRequest(
      operation(
        {
          security: [
            { kind: 'apiKey', in: 'header', name: bad },
            { kind: 'apiKey', in: 'cookie', name: bad },
            { kind: 'apiKey', in: 'query', name: bad },
          ],
          parameters: [
            parameter({ name: bad, in: 'path' }),
            parameter({ name: bad }),
            parameter({ name: bad, in: 'header' }),
            parameter({ name: 'X-Ok', in: 'header', example: bad }),
            parameter({ name: 'c', in: 'cookie', example: bad }),
          ],
          body: { contentType: bad, schema: {} },
          responses: [{ status: '200', description: '', contentType: bad }],
        },
        'POST',
        '/a\nb/{' + bad + '}',
      ),
      serverOf('https://a.b/' + bad),
    );
    expect(text.split(/[\r\n\u{85}\u{2028}\u{2029}]/u).map((line) => line.split(' ')[0])).toEqual([
      'POST',
      'Content-Type:',
      'Accept:',
      'X-Ok:',
      'Cookie:',
    ]);
    expect(text.split('\n')[0]).toMatch(/^POST \S+$/);
  });

  it('makes no placeholder from a ${ in the path or the server', () => {
    const path = "/$batch/${a}/${b:file:'c'}/$";
    const parsed = parseTemplate(
      fillRequest(operation({}, 'GET', path), serverOf("https://a.b/${e:env:'f'")),
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.placeholders.map(({ name, type }) => [name, type])).toEqual([
      ['a', 'text'],
      ['b_file__c_', 'text'],
    ]);
  });

  it('makes names that the parser of placeholders knows', () => {
    const names = ['a:b}c', 'WORKSPACE_NAME', '__proto__', 'größe', 'filter[x]'];
    const text = fillParameters(...names.map((name) => ({ name })));
    const parsed = parseTemplate(text);
    expect(parsed.errors).toEqual([]);
    expect(collectFields(parsed).fields).toEqual(
      ['a_b_c', 'WORKSPACE_NAME_', '__proto___', 'größe', 'filter_x_'].map((name) => ({
        name,
        type: 'text',
      })),
    );
  });
});

const sampleOf = (schema: Schema, name = 'value'): unknown => new Sampler().sample(schema, name);

describe('Sampler', () => {
  it('example, examples[0], default, const, enum[0], then the type', () => {
    const schema: Schema = { type: 'string' };
    const steps: [string, unknown, unknown][] = [
      ['enum', ['e', 'f'], 'e'],
      ['const', 'c', 'c'],
      ['default', 'd', 'd'],
      ['examples', ['x', 'y'], 'x'],
      ['example', 'z', 'z'],
    ];
    expect(sampleOf(schema, 'n')).toBe('${n}');
    for (const [key, value, expected] of steps) {
      schema[key] = value;
      expect(sampleOf(schema, 'n')).toBe(expected);
    }
    expect(sampleOf({ type: 'integer', example: null })).toBeNull();
  });

  it('string "${name}", number 0, boolean false, array with one entry, date-time', () => {
    expect(sampleOf({ type: 'string' }, 'a b')).toBe('${a_b}');
    expect(sampleOf({ type: 'string' })).toBe('${value}');
    expect(sampleOf({ type: 'number' })).toBe(0);
    expect(sampleOf({ type: 'integer' })).toBe(0);
    expect(sampleOf({ type: 'boolean' })).toBe(false);
    expect(sampleOf({ type: 'null' })).toBeNull();
    expect(sampleOf({ type: ['null', 'integer'] })).toBe(0);
    expect(sampleOf({ type: 'array', items: { type: 'integer' } })).toEqual([0]);
    expect(sampleOf({ type: 'array' })).toEqual([]);
    expect(sampleOf({ type: 'string', format: 'date-time' })).toBe('2026-01-01T00:00:00Z');
    expect(sampleOf({ type: 'string', format: 'date' })).toBe('2026-01-01');
  });

  it('only needed properties, all if none is needed, never readOnly', () => {
    const number = { type: 'integer' };
    const properties = { id: { ...number, readOnly: true }, a: number, b: number };
    expect(sampleOf({ required: ['id', 'b'], properties })).toEqual({ b: 0 });
    expect(sampleOf({ required: ['id'], properties })).toEqual({ a: 0, b: 0 });
    expect(sampleOf({ type: 'object', properties })).toEqual({ a: 0, b: 0 });
  });

  it('allOf merged, first of oneOf and anyOf', () => {
    const a = { properties: { a: { type: 'integer' } }, required: ['a'] };
    const b = { properties: { b: { type: 'boolean' }, c: {} }, required: ['b'] };
    expect(sampleOf({ allOf: [a, b] })).toEqual({ a: 0, b: false });
    expect(sampleOf({ oneOf: [a, b] })).toEqual({ a: 0 });
    expect(sampleOf({ anyOf: [b, a] })).toEqual({ b: false });
    expect(sampleOf({ ...a, oneOf: [b] })).toEqual({ a: 0, b: false });
    const described = { properties: { a: { description: 'text' } } };
    expect(sampleOf({ allOf: [a, described] })).toEqual({ a: 0 });
  });

  it('adds the example of one part of allOf to the other parts', () => {
    const a = { properties: { a: { type: 'integer' }, x: {} }, required: ['a'], example: { a: 5 } };
    const b = { properties: { b: { type: 'boolean' } }, required: ['b'] };
    expect(sampleOf({ allOf: [a, b] })).toEqual({ a: 5, b: false });
    expect(sampleOf({ allOf: [a] })).toEqual({ a: 5 });
  });

  it('stops after 5 levels', () => {
    let schema: Schema = { type: 'integer' };
    for (let i = 0; i < 8; i++) {
      schema = { properties: { x: schema } };
    }
    expect(sampleOf(schema)).toEqual({ x: { x: { x: { x: { x: {} } } } } });
  });

  it('stays small and fast for big schemas and examples', () => {
    let wide: Schema = { type: 'integer' };
    let example: unknown = 'x'.repeat(1000);
    for (let i = 0; i < 5; i++) {
      const [schema, value] = [wide, example];
      const names = Array.from({ length: 50 }, (_, index) => 'p' + String(index));
      wide = { properties: Object.fromEntries(names.map((name) => [name, schema])) };
      example = names.map(() => value);
    }
    const count = (value: unknown): number =>
      typeof value === 'object' && value !== null
        ? Object.values(value).reduce((sum: number, child) => sum + count(child), 1)
        : 1;
    const start = performance.now();
    expect(count(sampleOf(wide))).toBeLessThanOrEqual(MAX_SAMPLE_VALUES);
    expect(count(sampleOf({ example }))).toBeLessThanOrEqual(MAX_SAMPLE_VALUES);
    const text = fillParameters(...Array.from({ length: 5000 }, () => ({ example })));
    expect(text.length).toBeLessThan(10_000_000);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
