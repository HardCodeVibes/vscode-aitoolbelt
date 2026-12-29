// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { type ReadApiResult, readOpenApi } from '../src/api/openapi';
import { type ApiInfo, type ApiOperation, MAX_OPENAPI_BYTES } from '../src/api/types';

const FIXTURES = join(__dirname, 'fixtures', 'api');

type Files = Record<string, string>;

function read(text: string, files: Files = {}, fileName = 'api.yaml'): Promise<ReadApiResult> {
  return readOpenApi(text, fileName, (path) =>
    Promise.resolve(Object.hasOwn(files, path) ? files[path] : undefined),
  );
}

async function documentOf(text: string, files: Files = {}, fileName = 'api.yaml') {
  const result = await read(text, files, fileName);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.document;
}

async function infoOf(text: string): Promise<ApiInfo> {
  return (await documentOf(text)).info;
}

async function operationOf(text: string, id: string, files: Files = {}): Promise<ApiOperation> {
  const operation = await (await documentOf(text, files)).operation(id);
  if (!operation) {
    throw new Error('no operation ' + id);
  }
  return operation;
}

async function fixture(name: string) {
  const text = await readFile(join(FIXTURES, name), 'utf8');
  const result = await readOpenApi(text, name, (path) => readFile(join(FIXTURES, path), 'utf8'));
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.document;
}

/** A file with one endpoint "GET /a" whose answer has the given schema. */
function withSchema(schema: string, components = '{}'): string {
  return [
    'openapi: 3.1.0',
    'info: { title: T, version: "1" }',
    'paths:',
    '  /a:',
    '    get:',
    '      responses:',
    '        200:',
    '          description: ok',
    '          content: { application/json: { schema: ' + schema + ' } }',
    'components:',
    '  schemas: ' + components,
  ].join('\n');
}

describe('fixtures', () => {
  it.each(['shop-3.1.yaml', 'shop-3.0.json', 'shop-2.0.yaml'])(
    'lists the 9 endpoints of %s in the order of the file',
    async (name) => {
      const { info } = await fixture(name);
      expect(info.endpoints.map((endpoint) => endpoint.id)).toEqual([
        'GET /products',
        'GET /products/{id}',
        'POST /carts',
        'GET /carts/{cartId}',
        'POST /carts/{cartId}/items',
        'DELETE /carts/{cartId}/items/{itemId}',
        'GET /orders',
        'POST /orders',
        'PATCH /orders/{orderId}',
      ]);
      expect(info).toMatchObject({ title: 'Shop API', version: '2.4.0' });
      expect(info.servers[0]?.url).toBe('https://api.shop.example/v2');
      expect(info.endpoints[4]).toEqual({
        id: 'POST /carts/{cartId}/items',
        method: 'POST',
        path: '/carts/{cartId}/items',
        title: 'Add an item to a cart',
        tags: ['Carts'],
        operationId: 'addItem',
        deprecated: false,
      });
    },
  );

  it.each([
    ['shop-3.1.yaml', 'OpenAPI 3.1'],
    ['shop-3.0.json', 'OpenAPI 3.0'],
    ['shop-2.0.yaml', 'Swagger 2.0'],
  ])('names the format of %s', async (name, spec) => {
    expect((await fixture(name)).info.spec).toBe(spec);
  });

  it.each(['shop-3.1.yaml', 'shop-3.0.json', 'shop-2.0.yaml'])(
    'reads every operation of %s without problems',
    async (name) => {
      const document = await fixture(name);
      for (const { id } of document.info.endpoints) {
        expect((await document.operation(id))?.problems, id).toEqual([]);
      }
      const addItem = await document.operation('POST /carts/{cartId}/items');
      expect(addItem?.parameters).toEqual([
        { name: 'cartId', in: 'path', required: true, schema: { type: 'string' } },
      ]);
      expect(addItem?.body).toMatchObject({
        contentType: 'application/json',
        schema: { required: ['productId', 'quantity'], properties: { quantity: { example: 2 } } },
      });
    },
  );

  it('goes from the other file back to the main file, without a call of readRef', async () => {
    const text = await readFile(join(FIXTURES, 'shop-3.1.yaml'), 'utf8');
    const readRef = vi.fn((path: string) => readFile(join(FIXTURES, path), 'utf8'));
    const result = await readOpenApi(text, 'shop-3.1.yaml', readRef);
    const operation = result.ok
      ? await result.document.operation('POST /carts/{cartId}/items')
      : undefined;
    expect(operation?.responses[0]?.schema).toMatchObject({
      allOf: [{}, { properties: { currency: { type: 'string', enum: ['EUR', 'USD'] } } }],
    });
    expect(readRef.mock.calls).toEqual([['parts/item.yaml']]);
  });
});

describe('info and endpoints', () => {
  it('keeps values that YAML reads as numbers or dates', async () => {
    const text =
      'openapi: 3.1.0\ninfo: { title: 2024-01-01, version: 1.0 }\n' +
      'paths: { /a: { get: { responses: { 200: { description: ok } } } } }';
    expect(await infoOf(text)).toMatchObject({ title: '2024-01-01', version: '1.0' });
    expect((await operationOf(text, 'GET /a')).responses).toEqual([
      { status: '200', description: 'ok' },
    ]);
  });

  it('puts defaults into server variables', async () => {
    const info = await infoOf(
      [
        'openapi: 3.0.0',
        'servers:',
        '  - url: https://{env}.x.y',
        '    variables: { env: { default: test } }',
        '  - url: https://x.y/{version}/{other}',
        '    variables: { version: { default: 1.0 } }',
        '  - url: /v2',
      ].join('\n'),
    );
    expect(info.servers).toEqual([
      { url: 'https://test.x.y' },
      { url: 'https://x.y/1.0/{other}' },
      { url: '/v2' },
    ]);
  });

  it('takes the title from the summary, else the operationId, else nothing', async () => {
    const info = await infoOf(
      'openapi: 3.0.0\npaths: { /a: { get: { summary: S, operationId: o }, put: { operationId: p, deprecated: true }, post: {} } }',
    );
    expect(info.endpoints.map((endpoint) => endpoint.title)).toEqual(['S', 'p', '']);
    expect(info.endpoints.map((endpoint) => endpoint.deprecated)).toEqual([false, true, false]);
    expect(info.servers).toEqual([]);
  });

  it('reads QUERY and additionalOperations of 3.2, and skips webhooks and x- keys', async () => {
    const info = await infoOf(
      [
        'openapi: 3.2.0',
        'paths:',
        '  x-note: { get: {} }',
        '  /a:',
        '    x-get: {}',
        '    query: { summary: Q }',
        '    additionalOperations:',
        '      copy: {}',
        '      "BAD NAME": {}',
        'webhooks: { hook: { post: {} } }',
      ].join('\n'),
    );
    expect(info.endpoints.map((endpoint) => endpoint.id)).toEqual(['QUERY /a', 'COPY /a']);
  });

  it('reads a path item of another file', async () => {
    const text = 'openapi: 3.0.0\npaths: { /a: { $ref: paths/a.yaml } }';
    const files = {
      'paths/a.yaml': 'get: { parameters: [{ $ref: "../parts/p.yaml#/P" }] }',
      'parts/p.yaml': 'P: { name: q, in: query, schema: { $ref: s.yaml } }',
      'parts/s.yaml': 'type: integer',
    };
    const operation = await operationOf(text, 'GET /a', files);
    expect(operation.parameters).toEqual([
      { name: 'q', in: 'query', required: false, schema: { type: 'integer' } },
    ]);
    expect(operation.problems).toEqual([]);
  });

  it('names the paths and methods that cannot be read', async () => {
    const info = await infoOf(
      [
        'openapi: 3.0.0',
        'paths:',
        '  /web: { $ref: "https://x.y/a.yaml" }',
        '  /gone: { $ref: gone.yaml }',
        '  /a: { get: {}, put: { $ref: "#/none" } }',
      ].join('\n'),
    );
    expect(info.endpoints.map((endpoint) => endpoint.id)).toEqual(['GET /a']);
    expect(info.problems).toEqual([
      '/web is not in the list. This address on the web is not read: https://x.y/a.yaml',
      '/gone is not in the list. This file cannot be read: gone.yaml',
      'PUT /a is not in the list. This reference is not found: #/none',
    ]);
    expect((await infoOf('openapi: 3.0.0\npaths: { /a: { get: {} } }')).problems).toEqual([]);
  });

  it('returns undefined for an unknown endpoint', async () => {
    const document = await documentOf('openapi: 3.0.0\npaths: { /a: { get: {} } }');
    expect(await document.operation('GET /b')).toBeUndefined();
    expect(await document.operation('__proto__')).toBeUndefined();
  });

  it('reads merge keys and aliases of YAML', async () => {
    const operation = await operationOf(
      [
        'openapi: 3.0.0',
        'x-base: &base { description: Base, responses: { 200: { description: ok } } }',
        'paths: { /a: { get: { <<: *base, summary: S } } }',
      ].join('\n'),
      'GET /a',
    );
    expect(operation).toMatchObject({ description: 'Base', responses: [{ status: '200' }] });
  });
});

describe('$ref', () => {
  it('reads a $ref in the file, in another file, and JSON pointer escapes ~1 and ~0', async () => {
    const operation = await operationOf(
      withSchema(
        '{ type: object, properties: { a: { $ref: "#/components/schemas/A" }, b: { $ref: "parts/b.yaml#/B" }, c: { $ref: "#/components/schemas/x~1y~0z" }, d: { $ref: "#/components/schemas/with%20space" } } }',
        '{ A: { type: string }, x/y~z: { type: boolean }, with space: { type: number } }',
      ),
      'GET /a',
      { 'parts/b.yaml': 'B: { type: integer }' },
    );
    expect(operation.responses[0]?.schema).toEqual({
      type: 'object',
      properties: {
        a: { type: 'string' },
        b: { type: 'integer' },
        c: { type: 'boolean' },
        d: { type: 'number' },
      },
    });
    expect(operation.problems).toEqual([]);
  });

  it('stops at the second visit of a circular $ref', async () => {
    const operation = await operationOf(
      withSchema(
        '{ $ref: "#/components/schemas/Node" }',
        '{ Node: { type: object, properties: { next: { $ref: "#/components/schemas/Node" } } } }',
      ),
      'GET /a',
    );
    expect(operation.responses[0]?.schema).toEqual({
      type: 'object',
      properties: { next: { title: 'Node' } },
    });
  });

  it('stops when references only point to each other', async () => {
    const text = [
      'openapi: 3.0.0',
      'paths: { /a: { get: { parameters: [{ $ref: "#/components/parameters/A" }] } }, /b: { $ref: "#/paths/~1b" } }',
      'components: { parameters: { A: { $ref: "#/components/parameters/B" }, B: { $ref: "#/components/parameters/A" } } }',
    ].join('\n');
    const operation = await operationOf(text, 'GET /a');
    expect(operation.parameters).toEqual([]);
    expect(operation.problems).toEqual([
      'This reference points to itself: #/components/parameters/A',
    ]);
  });

  it('does not read a web address', async () => {
    const readRef = vi.fn(() => Promise.resolve('type: string'));
    const result = await readOpenApi(
      withSchema('{ $ref: "https://x.y/a.yaml" }'),
      'api.yaml',
      readRef,
    );
    const operation = result.ok ? await result.document.operation('GET /a') : undefined;
    expect(readRef).not.toHaveBeenCalled();
    expect(operation?.problems).toEqual([
      'This address on the web is not read: https://x.y/a.yaml',
    ]);
  });

  it.each([
    ['none.yaml#/A', 'This file cannot be read: none.yaml'],
    ['bad.yaml', 'This file has an error in line 2: bad.yaml'],
    ['#/components/schemas/None', 'This reference is not found: #/components/schemas/None'],
    ['#/components/constructor', 'This reference is not found: #/components/constructor'],
    ['/etc/passwd', 'This reference is not supported: /etc/passwd'],
    ['file:///etc/passwd', 'This reference is not supported: file:///etc/passwd'],
    ['C:/a.yaml', 'This reference is not supported: C:/a.yaml'],
  ])('says the problem of %s', async (ref, problem) => {
    const operation = await operationOf(withSchema(JSON.stringify({ $ref: ref })), 'GET /a', {
      'bad.yaml': 'a: 1\nb: [',
    });
    expect(operation.problems).toEqual([problem]);
  });

  it('says a problem when readRef fails', async () => {
    const result = await readOpenApi(withSchema('{ $ref: a.yaml }'), 'api.yaml', () =>
      Promise.reject(new Error('no access')),
    );
    const operation = result.ok ? await result.document.operation('GET /a') : undefined;
    expect(operation?.problems).toEqual(['This file cannot be read: a.yaml']);
  });

  it('keeps $ref in examples, and reads properties with the names of keywords', async () => {
    const operation = await operationOf(
      withSchema(
        '{ example: { $ref: "#/x" }, properties: { example: { $ref: "#/components/schemas/A" }, $ref: { type: string } } }',
        '{ A: { type: string } }',
      ),
      'GET /a',
    );
    expect(operation.responses[0]?.schema).toEqual({
      example: { $ref: '#/x' },
      properties: { example: { type: 'string' }, $ref: { type: 'string' } },
    });
    expect(operation.problems).toEqual([]);
  });

  it('merges keys beside a $ref', async () => {
    const operation = await operationOf(
      withSchema(
        '{ $ref: "#/components/schemas/A", description: Mine, properties: { b: { type: number } } }',
        '{ A: { description: A, type: object, properties: { a: { type: string } } } }',
      ),
      'GET /a',
    );
    expect(operation.responses[0]?.schema).toEqual({
      description: 'Mine',
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' } },
    });
  });
});

describe('operation', () => {
  it('merges parameters of the path and the operation, the operation wins', async () => {
    const operation = await operationOf(
      [
        'openapi: 3.0.0',
        'paths:',
        '  /a/{id}:',
        '    parameters:',
        '      - { name: id, in: path, schema: { type: string } }',
        '      - { name: q, in: query, schema: { type: string }, description: path }',
        '    get:',
        '      parameters:',
        '        - { name: q, in: query, required: true, schema: { type: integer }, example: 0 }',
        '        - { name: q, in: header, schema: { type: string } }',
        '        - { name: Accept, in: header, schema: { type: string } }',
      ].join('\n'),
      'GET /a/{id}',
    );
    expect(operation.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'q', in: 'query', required: true, schema: { type: 'integer' }, example: 0 },
      { name: 'q', in: 'header', required: false, schema: { type: 'string' } },
    ]);
  });

  it('security: [] of an operation turns off the security of the file', async () => {
    const text = [
      'openapi: 3.0.0',
      'security: [{ key: [], basic: [] }, { token: [] }]',
      'paths: { /a: { get: { security: [] }, put: {}, post: { security: [{ token: [] }] } } }',
      'components:',
      '  securitySchemes:',
      '    key: { type: apiKey, in: cookie, name: sid }',
      '    basic: { type: http, scheme: Basic }',
      '    token: { type: oauth2 }',
    ].join('\n');
    expect((await operationOf(text, 'GET /a')).security).toEqual([]);
    expect((await operationOf(text, 'PUT /a')).security).toEqual([
      { kind: 'apiKey', in: 'cookie', name: 'sid' },
      { kind: 'basic' },
    ]);
    expect((await operationOf(text, 'POST /a')).security).toEqual([{ kind: 'bearer' }]);
  });

  it('prefers JSON, then a form, and reads named examples', async () => {
    const text = (types: string) =>
      'openapi: 3.0.0\npaths: { /a: { post: { requestBody: { content: ' +
      types +
      ' } } } }\ncomponents: { examples: { E: { value: { a: 1 } } } }';
    const json = await operationOf(
      text(
        '{ text/xml: {}, application/x-www-form-urlencoded: {}, application/hal+json: { schema: { type: object }, examples: { e: { $ref: "#/components/examples/E" } } } }',
      ),
      'POST /a',
    );
    expect(json.body).toEqual({
      contentType: 'application/hal+json',
      schema: { type: 'object' },
      example: { a: 1 },
    });
    const form = await operationOf(text('{ text/xml: {}, multipart/form-data: {} }'), 'POST /a');
    expect(form.body).toEqual({ contentType: 'multipart/form-data', schema: {} });
  });

  it('names the content type of an answer: JSON, else the first one', async () => {
    const operation = await operationOf(
      [
        'openapi: 3.0.0',
        'paths:',
        '  /a:',
        '    get:',
        '      responses:',
        '        200: { content: { text/xml: {}, application/json: { schema: { type: string } } } }',
        '        400: { content: { text/plain: {}, application/x-www-form-urlencoded: {} } }',
        '        204: { description: empty }',
      ].join('\n'),
      'GET /a',
    );
    expect(operation.responses).toEqual([
      {
        status: '200',
        description: '',
        contentType: 'application/json',
        schema: { type: 'string' },
      },
      { status: '204', description: 'empty' },
      { status: '400', description: '', contentType: 'text/plain' },
    ]);
  });

  it('takes the content type of an answer from produces in Swagger 2.0', async () => {
    const answer = '{ responses: { 200: { schema: { type: string } }, 204: {} }';
    const text = [
      'swagger: "2.0"',
      'produces: [text/xml, application/json]',
      'paths: { /a: { get: ' +
        answer +
        ' }, put: ' +
        answer +
        ', produces: [text/csv, text/xml] } } }',
    ].join('\n');
    const typesOf = async (source: string, id: string) =>
      (await operationOf(source, id)).responses.map((response) => response.contentType);
    expect(await typesOf(text, 'GET /a')).toEqual(['application/json', undefined]);
    expect(await typesOf(text, 'PUT /a')).toEqual(['text/csv', undefined]);
    const without = await operationOf(text.replace(/^produces.*\n/m, ''), 'GET /a');
    expect(without.responses[0]).toEqual({
      status: '200',
      description: '',
      schema: { type: 'string' },
    });
  });

  it('changes forms, answers and logins of Swagger 2.0', async () => {
    const operation = await operationOf(
      [
        'swagger: 2.0',
        'basePath: /v1',
        'security: [{ login: [] }]',
        'securityDefinitions: { login: { type: basic } }',
        'paths:',
        '  /a:',
        '    post:',
        '      parameters:',
        '        - { name: n, in: formData, type: string, required: true }',
        '        - { name: f, in: formData, type: file }',
        '        - { name: q, in: query, type: array, items: { type: string } }',
        '      responses: { 200: { description: ok, schema: { $ref: "#/definitions/A" } } }',
        'definitions: { A: { type: string } }',
      ].join('\n'),
      'POST /a',
    );
    expect(operation).toMatchObject({
      security: [{ kind: 'basic' }],
      responses: [{ status: '200', description: 'ok', schema: { type: 'string' } }],
    });
    expect(operation.parameters).toEqual([
      {
        name: 'q',
        in: 'query',
        required: false,
        schema: { type: 'array', items: { type: 'string' } },
      },
    ]);
    expect(operation.body).toEqual({
      contentType: 'multipart/form-data',
      required: true,
      schema: {
        type: 'object',
        required: ['n'],
        properties: { n: { type: 'string' }, f: { type: 'string', format: 'binary' } },
      },
    });
  });

  /** "POST /a" with a form. */
  function withForm(content: string, others = ''): string {
    return (
      'openapi: 3.1.0\npaths: { /a: { post: { requestBody: { content: { ' +
      others +
      'multipart/form-data: { ' +
      content +
      ' } } } } } }'
    );
  }

  it('reads the media types of form fields', async () => {
    const schema = 'schema: { properties: { meta: { type: object }, photo: {} } }';
    const encoding = (entries: string) => withForm(schema + ', encoding: { ' + entries + ' }');
    const { body } = await operationOf(
      encoding(
        [
          'meta: { contentType: application/vnd.a+json }',
          'photo: { contentType: "image/png, image/jpeg" }',
          'any: { contentType: image/* }',
          'charset: { contentType: text/plain; charset=utf-8 }',
          'none: { style: form }',
          'bad: 1',
        ].join(', '),
      ),
      'POST /a',
    );
    expect(body?.encoding).toEqual({ meta: 'application/vnd.a+json' });
    const without = await operationOf(encoding('photo: { contentType: image/* }'), 'POST /a');
    expect(without.body).not.toHaveProperty('encoding');
  });

  it('still takes JSON before a form with files', async () => {
    const form = 'schema: { properties: { "a=b": {} } }, encoding: { a: { contentType: a/b } }';
    const { body, problems } = await operationOf(
      withForm(form, 'application/json: {}, '),
      'POST /a',
    );
    expect(body).toEqual({ contentType: 'application/json', schema: {} });
    expect(problems).toEqual([]);
  });

  it('names form fields that cannot be sent', async () => {
    const problem = 'This form field has a name that cannot be sent: ';
    const names = '{ "a=b": {}, "c\\nd": { type: string, format: binary }, "": {}, ok: {} }';
    const operation = await operationOf(
      withForm('schema: { allOf: [{ properties: ' + names + ' }] }'),
      'POST /a',
    );
    expect(operation.problems).toEqual([problem + 'a=b', problem + 'c\nd', problem + '(no name)']);
    const example = await operationOf(withForm('example: { "x=y": 1 }'), 'POST /a');
    expect(example.problems).toEqual([problem + 'x=y']);
  });

  it('keeps the address of Swagger 2.0 relative without a host', async () => {
    expect((await infoOf('swagger: "2.0"\nbasePath: /v1\npaths: {}')).servers).toEqual([
      { url: '/v1' },
    ]);
    expect((await infoOf('swagger: "2.0"\npaths: {}')).servers).toEqual([]);
  });
});

describe('files that cannot be read', () => {
  it('says the line of a syntax error', async () => {
    expect(await read('openapi: 3.1.0\ninfo: [')).toMatchObject({
      ok: false,
      reason: 'syntax',
      line: 2,
    });
  });

  it('says the line of the first of many errors, and keeps the limit for stack traces', async () => {
    const limit = Error.stackTraceLimit;
    const text = 'openapi: 3.1.0\ninfo: {}\n' + 'a: ]\n'.repeat(20_000);
    expect(await read(text)).toMatchObject({ ok: false, reason: 'syntax', line: 3 });
    expect(Error.stackTraceLimit).toBe(limit);
  });

  it.each([
    ['{\n  "openapi": "3.0.0",\n  "info": {},\n}', 4],
    ['{\n  "openapi": "3.0.0"\n  "info": {}\n}', 3],
    ['{\n  "openapi": "3.0.0",\n  "info": {', 3],
    ['{ "openapi": "3.0.0" }\n}', 2],
    ["{\n  'openapi': 1 }", 2],
  ])('says the line of a JSON error %j', async (text, line) => {
    expect(await read(text, {}, 'api.JSON')).toMatchObject({ ok: false, reason: 'syntax', line });
  });

  it.each(['', 'null', '[]', 'name: x', 'openapi: 4.0.0'])('%j is not OpenAPI', async (text) => {
    expect(await read(text)).toMatchObject({ ok: false, reason: 'notOpenApi' });
  });

  it('an empty JSON file is not OpenAPI', async () => {
    expect(await read(' \n', {}, 'a.json')).toMatchObject({ ok: false, reason: 'notOpenApi' });
  });

  it('refuses a YAML alias bomb', async () => {
    const lines = ['openapi: 3.1.0', 'a0: &a0 [x, x, x, x, x, x, x, x, x, x]'];
    for (let i = 1; i < 10; i++) {
      const aliases = Array(10)
        .fill('*a' + String(i - 1))
        .join(', ');
      lines.push('a' + String(i) + ': &a' + String(i) + ' [' + aliases + ']');
    }
    expect(await read(lines.join('\n'))).toMatchObject({ ok: false, reason: 'syntax' });
  });

  it('refuses an alias inside of its own value, and an unknown alias', async () => {
    expect(await read('openapi: 3.1.0\na: &a { b: *a }')).toMatchObject({
      reason: 'syntax',
      line: 2,
    });
    expect(await read('openapi: 3.1.0\na: *none')).toMatchObject({ reason: 'syntax', line: 2 });
  });

  it('allows many uses of a small alias', async () => {
    const text =
      'openapi: 3.1.0\nx-t: &t { type: string }\nx-l: [' + Array(2000).fill('*t').join(', ') + ']';
    expect(await read(text)).toMatchObject({ ok: true });
  });

  it('refuses a file over the limit', async () => {
    const text = 'openapi: 3.1.0\n#' + 'x'.repeat(MAX_OPENAPI_BYTES);
    expect(await read(text)).toMatchObject({ ok: false, reason: 'tooBig' });
  });
});

describe('hostile files', () => {
  it('does not change objects with __proto__', async () => {
    expect(await read('__proto__: { openapi: 3.1.0 }')).toMatchObject({ reason: 'notOpenApi' });
    const schema =
      '{ "__proto__": { "polluted": true }, "properties": { "__proto__": { "polluted": true } } }';
    const json =
      '{ "openapi": "3.0.0", "paths": { "/a": { "get": { "responses": { "200": { "content": { "application/json": { "schema": ' +
      schema +
      ' } } } } } } } }';
    const operations = [
      await operationOf(withSchema(schema), 'GET /a'),
      await (await documentOf(json, {}, 'a.json')).operation('GET /a'),
    ];
    for (const operation of operations) {
      const result = operation?.responses[0]?.schema;
      expect(result).toBeDefined();
      expect(result?.['polluted']).toBeUndefined();
      expect((result?.['properties'] as Record<string, unknown>)['polluted']).toBeUndefined();
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it.each([
    ['YAML lists', 'openapi: 3.1.0\na: ' + '['.repeat(50_000) + ']'.repeat(50_000), 'a.yaml'],
    ['open YAML lists', 'openapi: 3.1.0\na: ' + '['.repeat(50_000), 'a.yaml'],
    ['YAML blocks', 'openapi: 3.1.0\na:\n  ' + '- '.repeat(20_000) + 'x', 'a.yaml'],
    [
      'JSON',
      '{ "openapi": "3.1.0", "a": ' + '['.repeat(100_000) + ']'.repeat(100_000) + ' }',
      'a.json',
    ],
  ])('refuses very deep %s', async (_name, text, fileName) => {
    expect(await read(text, {}, fileName)).toMatchObject({ ok: false, reason: 'syntax' });
  });

  it.each([
    ['[', 'syntax'],
    ['- ', 'syntax'],
    ['? ', 'syntax'],
  ])('refuses a big file full of %j before it uses much memory', async (part, reason) => {
    const text = 'openapi: 3.1.0\na:\n  ' + part.repeat(9_000_000);
    expect(await read(text)).toMatchObject({ ok: false, reason });
  });

  it('refuses a file with too many values', async () => {
    const text = 'openapi: 3.1.0\na: [' + '1,'.repeat(9_000_000) + ']';
    expect(await read(text)).toMatchObject({ ok: false, reason: 'tooBig' });
  });

  it('stops when references make a very big schema', async () => {
    const schemas = Array.from({ length: 60 }, (_, i) => {
      const next = '{ $ref: "#/components/schemas/S' + String(i + 1) + '" }';
      return 'S' + String(i) + ': { properties: { a: ' + next + ', b: ' + next + ' } }';
    });
    const operation = await operationOf(
      withSchema('{ $ref: "#/components/schemas/S0" }', '{ ' + schemas.join(', ') + ', S60: {} }'),
      'GET /a',
    );
    expect(operation.problems).toEqual([
      'This endpoint is very big. Some parts of its schemas are not shown.',
    ]);
  });

  it('stops at a very long chain of references', async () => {
    const schemas = Array.from(
      { length: 5000 },
      (_, i) =>
        'S' + String(i) + ': { items: { $ref: "#/components/schemas/S' + String(i + 1) + '" } }',
    );
    const operation = await operationOf(
      withSchema('{ $ref: "#/components/schemas/S0" }', '{ ' + schemas.join(', ') + ' }'),
      'GET /a',
    );
    expect(operation.problems).toEqual([
      'This endpoint is very big. Some parts of its schemas are not shown.',
    ]);
  });

  it('stops a long chain of path items, and shares one limit for the whole list', async () => {
    const chain = Object.fromEntries(
      Array.from({ length: 6000 }, (_, i) => [
        '/' + String(i),
        { $ref: '#/paths/~1' + String(i + 1) },
      ]),
    );
    const started = performance.now();
    const text = JSON.stringify({ openapi: '3.0.0', paths: { ...chain, '/6000': { get: {} } } });
    const { info } = await documentOf(text, {}, 'a.json');
    expect(performance.now() - started).toBeLessThan(5000);
    // Paths with 20 steps or less work.
    expect(info.endpoints).toHaveLength(21);
    expect(info.problems[0]).toBe(
      '/0 is not in the list. This reference has more than 20 steps: #/paths/~11',
    );
  });

  it('stops when many paths point to one very big path item', async () => {
    const big = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => ['x-' + String(i), 1]));
    const paths = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => ['/' + String(i), { $ref: '#/x-big', summary: 'S' }]),
    );
    const text = JSON.stringify({ openapi: '3.0.0', paths, 'x-big': { ...big, get: {} } });
    const { info } = await documentOf(text, {}, 'a.json');
    expect(info.endpoints.length).toBeGreaterThan(20);
    expect(info.endpoints.length).toBeLessThan(200);
    expect(info.problems).toEqual(['This file is very big. Some endpoints are not in the list.']);
  });

  it('stops at many keys beside a $ref', async () => {
    const beside = Object.fromEntries(
      Array.from({ length: 200_000 }, (_, i) => ['x-' + String(i), 1]),
    );
    const schema = JSON.stringify({ $ref: '#/components/schemas/A', ...beside });
    const text = withSchema(schema, '{ A: { type: string } }');
    const document = await documentOf(text);
    const started = performance.now();
    const operation = await document.operation('GET /a');
    expect(performance.now() - started).toBeLessThan(5000);
    expect(operation?.problems).toEqual([
      'This endpoint is very big. Some parts of its schemas are not shown.',
    ]);
    const keys = Object.keys(operation?.responses[0]?.schema ?? {});
    expect(keys.length).toBeLessThanOrEqual(20_000);
  });

  it.each([
    ['lists', (i: number) => '[*a' + String(i) + ']'],
    ['merge keys', (i: number) => '{ b: { <<: { c: *a' + String(i) + ' } } }'],
  ])('refuses aliases that make too many levels with %s', async (_name, next) => {
    const lines = ['openapi: 3.1.0', 'x0: &a0 [1]'];
    for (let i = 1; i <= 600; i++) {
      lines.push('x' + String(i) + ': &a' + String(i) + ' ' + next(i - 1));
    }
    expect(await read(lines.join('\n'))).toMatchObject({
      ok: false,
      reason: 'syntax',
      message: 'The file has too many levels.',
    });
    expect(await read(lines.slice(0, 120).join('\n'))).toMatchObject({ ok: true });
  });
});

describe('written texts', () => {
  const operationText = [
    'paths:',
    '  /a:',
    '    get:',
    '      summary: 1.10',
    '      description: 0x10',
    '      operationId: 1e3',
    '      tags: [2.0, True, 007]',
    '      parameters:',
    '        - { name: 1.0, in: query, description: 3.0, schema: { type: string } }',
    '      responses: { 200: { description: 4.0 } }',
  ].join('\n');

  it('keeps texts as they are written', async () => {
    const operation = await operationOf('openapi: 3.0.0\n' + operationText, 'GET /a');
    expect(operation).toMatchObject({
      endpoint: { title: '1.10', operationId: '1e3', tags: ['2.0', 'True', '007'] },
      description: '0x10',
      parameters: [{ name: '1.0', description: '3.0' }],
      responses: [{ status: '200', description: '4.0' }],
    });
  });

  it('keeps texts beside a $ref', async () => {
    const operation = await operationOf(
      'openapi: 3.0.0\npaths: { /a: { $ref: "#/x-a", summary: 5.0 }, /b: { get: { responses: { 200: { $ref: "#/x-r", description: 6.0 } } } } }\nx-a: { get: {} }\nx-r: { description: R }',
      'GET /b',
    );
    expect(operation.responses[0]?.description).toBe('6.0');
  });

  it('reads the same names as data in examples, defaults and properties', async () => {
    const operation = await operationOf(
      withSchema(
        '{ title: 1.0, required: [2.0], example: { title: 1.10, name: 0x10, tags: [2.0], on: True }, default: { description: 3.0 }, properties: { title: { type: number, title: 7.0, example: 1.50 }, description: { default: 2.0 } } }',
      ),
      'GET /a',
    );
    expect(operation.responses[0]?.schema).toEqual({
      title: '1.0',
      required: ['2.0'],
      example: { title: 1.1, name: 16, tags: [2], on: true },
      default: { description: 3 },
      properties: {
        title: { type: 'number', title: '7.0', example: 1.5 },
        description: { default: 2 },
      },
    });
  });

  it('keeps numbers that JavaScript would change as texts', async () => {
    const schema =
      '{ "type": "number", "example": 12345678901234567890, "default": 1.10, "const": 0.1000000000000000055, "enum": [1e400, 1.0e2, -0.50, 0, 100, 9007199254740993] }';
    const expected = {
      type: 'number',
      example: '12345678901234567890',
      default: 1.1,
      const: '0.1000000000000000055',
      enum: ['1e400', 100, -0.5, 0, 100, '9007199254740993'],
    };
    const yaml = await operationOf(withSchema(schema), 'GET /a');
    expect(yaml.responses[0]?.schema).toEqual(expected);
    const text =
      '{ "openapi": "3.0.0", "paths": { "/a": { "get": { "responses": { "200": { "content": { "application/json": { "schema": ' +
      schema +
      ' } } } } } } } }';
    const json = await (await documentOf(text, {}, 'a.json')).operation('GET /a');
    expect(json?.responses[0]?.schema).toEqual(expected);
  });

  it('keeps the written text when the schema has the type string', async () => {
    const operation = await operationOf(
      withSchema(
        '{ properties: { a: { default: 1.10, type: string, enum: [1.0, true, null, 2024-01-01], examples: [0x10, False], example: null }, b: { type: [string, "null"], default: null, const: 2.0 }, c: { type: string, nullable: true, default: null }, d: { type: [string, integer], enum: [1, 1.50] }, e: { $ref: "#/components/schemas/S", default: 3.0 } } }',
        '{ S: { type: string } }',
      ),
      'GET /a',
    );
    expect(operation.responses[0]?.schema?.['properties']).toEqual({
      a: {
        type: 'string',
        default: '1.10',
        enum: ['1.0', 'true', 'null', '2024-01-01'],
        examples: ['0x10', 'False'],
        example: 'null',
      },
      b: { type: ['string', 'null'], default: null, const: '2.0' },
      c: { type: 'string', nullable: true, default: null },
      d: { type: ['string', 'integer'], enum: [1, '1.50'] },
      e: { type: 'string', default: '3.0' },
    });
  });

  it('keeps the written text of examples beside a schema of the type string', async () => {
    const operation = await operationOf(
      [
        'openapi: 3.0.0',
        'paths:',
        '  /a:',
        '    post:',
        '      parameters:',
        '        - { name: a, in: query, schema: { $ref: "#/components/schemas/S" }, example: 1.10 }',
        '        - { name: b, in: query, schema: { type: string }, examples: { e: { value: true } } }',
        '        - { name: c, in: query, schema: { type: number }, example: 1.10 }',
        '      requestBody: { content: { text/plain: { schema: { type: string }, example: 2.0 } } }',
        'components: { schemas: { S: { type: string } } }',
      ].join('\n'),
      'POST /a',
    );
    expect(operation.parameters.map((parameter) => parameter.example)).toEqual([
      '1.10',
      'true',
      1.1,
    ]);
    expect(operation.body?.example).toBe('2.0');
  });

  it('keeps texts and the description of a form field in Swagger 2.0', async () => {
    const operation = await operationOf(
      [
        'swagger: 2.0',
        'paths:',
        '  /a:',
        '    post:',
        '      parameters:',
        '        - { name: 1.0, in: formData, type: string, default: 1.10, description: Size 1 }',
        '        - { name: f, in: formData, type: file, description: 2.0 }',
        '        - { name: q, in: query, type: string, default: 3.0, description: 4.0 }',
      ].join('\n'),
      'POST /a',
    );
    expect(operation.body?.schema['properties']).toEqual({
      '1.0': { type: 'string', default: '1.10', description: 'Size 1' },
      f: { type: 'string', format: 'binary', description: '2.0' },
    });
    expect(operation.parameters).toEqual([
      {
        name: 'q',
        in: 'query',
        required: false,
        description: '4.0',
        schema: { type: 'string', default: '3.0' },
      },
    ]);
  });

  it('knows the anchor of a key', async () => {
    const info = await infoOf(
      'openapi: 3.1.0\ninfo: { &k title: 1.0, version: *k }\nx-a: { &n 2.0: a, b: *n }\npaths: {}',
    );
    expect(info).toMatchObject({ title: '1.0', version: 'title' });
  });
});
