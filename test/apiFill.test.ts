// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readRequest } from '../src/api/build';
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

/** Like fillBody, and the text can be sent as it is. */
function fillSendable(body: Partial<ApiBody>, changes: Partial<ApiOperation> = {}): string {
  const text = fillBody(body, changes);
  expect(readRequest(text, {}, undefined)).toMatchObject({ ok: true });
  return text;
}

const MULTIPART = 'multipart/form-data';
const file = { type: 'string', format: 'binary' };

/** The lines of a filled form. */
function formOf(body: Partial<ApiBody>, changes: Partial<ApiOperation> = {}): string {
  const text = fillSendable({ contentType: MULTIPART, ...body }, changes);
  return text.slice(text.indexOf('\n\n') + 2);
}

/** The body and the problems of "POST /a", read from the text of a file. */
async function readBodyOf(text: string) {
  const result = await readOpenApi(text, 'api.yaml', () => Promise.resolve(undefined));
  const found = result.ok ? await result.document.operation('POST /a') : undefined;
  if (!found?.body) {
    throw new Error('no body');
  }
  return { body: found.body, problems: found.problems };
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
    expect(fillBody({ contentType: '*/*', schema: { type: 'object' } })).toBe('POST https://a.b/p');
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

describe('fillRequest with files', () => {
  it('fills a form with files', () => {
    const schema = {
      type: 'object',
      properties: {
        title: { type: 'string', example: 'Shoe' },
        photo: file,
        more: { type: 'array', items: file },
        meta: { type: 'object', properties: { a: { type: 'integer' } } },
        tags: { type: 'array', items: { type: 'string' }, example: ['x', 'y'] },
      },
    };
    expect(formOf({ schema })).toBe(
      'title=Shoe\nphoto=${photo:upload}\nmore=${more:upload}\nmeta={"a":0};type=application/json\ntags=x\ntags=y',
    );
  });

  it('takes the needed fields, else all that can be written', () => {
    const properties = { id: { type: 'string', readOnly: true }, a: {}, photo: file };
    expect(formOf({ schema: { properties, required: ['photo'] } })).toBe('photo=${photo:upload}');
    expect(formOf({ schema: { properties } })).toBe('a=${a}\nphoto=${photo:upload}');
    expect(formOf({ schema: { allOf: [{ properties }, { required: ['a'] }] } })).toBe('a=${a}');
  });

  it('knows a file by its media type, but not when it is encoded as text', async () => {
    const { body } = await readBodyOf(
      [
        'openapi: 3.1.0',
        'paths:',
        '  /a:',
        '    post:',
        '      requestBody:',
        '        content:',
        '          multipart/form-data:',
        '            schema:',
        '              properties:',
        '                a: { contentMediaType: image/png }',
        '                b: { type: string, contentMediaType: image/png, contentEncoding: base64 }',
        '                c: { type: array, items: { type: string, contentMediaType: image/png } }',
        '                d: { type: object, contentMediaType: application/json }',
      ].join('\n'),
    );
    expect(formOf(body)).toBe('a=${a:upload}\nb=${b}\nc=${c:upload}\nd={};type=application/json');
  });

  it('fills a file of Swagger 2.0', async () => {
    const { body } = await readBodyOf(
      [
        'swagger: 2.0',
        'paths:',
        '  /a:',
        '    post:',
        '      parameters:',
        '        - { name: n, in: formData, type: string }',
        '        - { name: f, in: formData, type: file }',
      ].join('\n'),
    );
    expect(formOf(body)).toBe('n=${n}\nf=${f:upload}');
  });

  it('writes the media types of the encoding', () => {
    const schema = {
      properties: {
        text: { example: 'a' },
        photo: file,
        meta: { example: { a: 'x\ny' } },
        rows: { example: [{ a: 1 }, 2] },
        tags: { example: [1, null] },
      },
    };
    const encoding = {
      text: 'text/markdown',
      photo: 'image/png',
      meta: 'application/vnd.a+json',
      tags: 'text/plain',
    };
    expect(formOf({ schema, encoding })).toBe(
      [
        'text=a;type=text/markdown',
        'photo=${photo:upload};type=image/png',
        'meta={"a":"x\\ny"};type=application/vnd.a+json',
        'rows=[{"a":1},2];type=application/json',
        'tags=1;type=text/plain',
        'tags=null;type=text/plain',
      ].join('\n'),
    );
  });

  it('uses the names of an example, but a file stays a file', () => {
    const schema = { properties: { title: {}, photo: file, other: {} }, required: ['other'] };
    const example = { photo: 'cat.png', title: 'Cat', extra: 1 };
    const expected = 'photo=${photo:upload}\ntitle=Cat\nextra=1';
    expect(formOf({ schema, example })).toBe(expected);
    expect(formOf({ schema: { ...schema, example } })).toBe(expected);
  });

  it('ignores an example of a form that is one text', () => {
    const schema = { properties: { photo: file } };
    expect(formOf({ schema, example: '--x\r\nContent-Disposition: form-data' })).toBe(
      'photo=${photo:upload}',
    );
    expect(formOf({ schema: { ...schema, example: 'a=b' } })).toBe('photo=${photo:upload}');
  });

  it('makes a placeholder from a value that a line cannot have', () => {
    const properties = {
      title: { example: 'a\nb' },
      cr: { example: 'a\rb' },
      typed: { example: 'a;type=text/plain ' },
      list: { example: ['a', 'b\n'] },
      fine: { example: 'token=abc==&x; type=a/b' },
    };
    expect(formOf({ schema: { properties }, encoding: { title: 'text/markdown' } })).toBe(
      [
        'title=${title};type=text/markdown',
        'cr=${cr}',
        'typed=${typed}',
        'list=a',
        'list=${list}',
        'fine=token=abc==&x; type=a/b',
      ].join('\n'),
    );
  });

  it('keeps ${ in names and values of a form as text', () => {
    const properties = {
      'k${x}': { example: 'v${y:upload}' },
      'f${x}': file,
      m: { example: { '${a}': '\\${b}' } },
    };
    const text = fillSendable({ contentType: MULTIPART, schema: { properties } });
    expect(text.slice(text.indexOf('\n\n') + 2)).toBe(
      'k$${x}=v$${y:upload}\nf$${x}=${f__x_:upload}\nm={"$${a}":"\\\\$${b}"};type=application/json',
    );
    const read = readRequest(text, {}, undefined);
    expect(read.ok && read.parts.form?.map(({ name }) => name)).toEqual(['k${x}', 'f${x}', 'm']);
  });

  it('gives a file its own name', () => {
    const parameters = [parameter({ name: 'photo' }), parameter({ name: 'file' })];
    const names = { photo: file, WORKSPACE_NAME: file, meta: { properties: { a: {} } }, a: file };
    expect(formOf({ schema: { properties: names } }, { parameters })).toBe(
      [
        'photo=${photo_2:upload}',
        'WORKSPACE_NAME=${WORKSPACE_NAME_:upload}',
        'meta={"a":"${a}"};type=application/json',
        'a=${a_2:upload}',
      ].join('\n'),
    );
    expect(fillSendable({ contentType: 'image/png' }, { parameters })).toContain(
      '\n\n${file_2:upload}',
    );
  });

  it('leaves out fields whose name cannot be sent', () => {
    const properties = { 'a=b': {}, 'c\nd': file, 'e\rf': {}, '': {}, ok: { example: 1 } };
    expect(formOf({ schema: { properties } })).toBe('ok=1');
    expect(fillSendable({ contentType: MULTIPART, schema: {} })).toBe(
      'POST https://a.b/p\nContent-Type: multipart/form-data',
    );
  });

  it.each(['image/png', 'application/pdf', 'application/octet-stream'])(
    'fills %s with a file',
    (contentType) => {
      const expected = 'POST https://a.b/p\nContent-Type: ' + contentType + '\n\n${file:upload}';
      expect(fillSendable({ contentType, schema: {} })).toBe(expected);
      expect(fillSendable({ contentType, schema: file, example: 'x' })).toBe(expected);
    },
  );

  it.each(['image/*', '*/*'])('writes %s as application/octet-stream', (contentType) => {
    for (const schema of [{}, file]) {
      expect(fillSendable({ contentType, schema })).toBe(
        'POST https://a.b/p\nContent-Type: application/octet-stream\n\n${file:upload}',
      );
    }
  });

  it.each([
    'text/plain',
    'text/csv',
    'application/xml',
    'image/svg+xml',
    'multipart/mixed',
    'multipart/form-data; boundary=x',
  ])('leaves %s as before', (contentType) => {
    const head = 'POST https://a.b/p\nContent-Type: ' + contentType;
    expect(fillSendable({ contentType, schema: {} })).toBe(head);
    expect(fillSendable({ contentType, schema: file })).toBe(head);
    expect(fillSendable({ contentType, example: 'hi' })).toBe(head + '\n\nhi');
  });

  it('leaves other types with a schema that is no file as before', () => {
    const body = { contentType: 'application/yaml', schema: { type: 'string' } };
    expect(fillBody(body)).toBe('POST https://a.b/p\nContent-Type: application/yaml');
    expect(fillBody({ ...body, example: 'a: 1' })).toContain('\n\na: 1');
    expect(fillBody({ contentType: '', schema: {} })).toBe('POST https://a.b/p');
  });

  it.each(['application/x-ndjson', 'application/yaml', 'application/graphql', 'image/png'])(
    'fills %s without a schema with its example text',
    (contentType) => {
      const head = 'POST https://a.b/p\nContent-Type: ' + contentType + '\n\n';
      expect(fillSendable({ contentType, schema: {}, example: 'a: 1' })).toBe(head + 'a: 1');
      expect(fillSendable({ contentType, schema: {} })).toBe(head + '${file:upload}');
      expect(fillSendable({ contentType, schema: file, example: 'a: 1' })).toBe(
        head + '${file:upload}',
      );
    },
  );

  it('writes a binary value in JSON and in a simple form as before', () => {
    const schema = { properties: { photo: file } };
    expect(bodyOf({ schema })).toBe('{\n  "photo": "${photo}"\n}');
    expect(bodyOf({ contentType: 'application/x-www-form-urlencoded', schema })).toBe(
      'photo=${photo}',
    );
  });

  it('stays small and fast for very big forms', () => {
    const names = Array.from({ length: 100_000 }, (_, index) => 'p' + String(index));
    const long = 'x'.repeat(1000);
    const schemas: Schema[] = [
      { properties: Object.fromEntries(names.map((name) => [name, file])) },
      { example: Object.fromEntries(names.map((name) => [name, [long, long]])) },
      { properties: { a: { example: names.map(() => ({ a: long })) } } },
    ];
    const start = performance.now();
    for (const schema of schemas) {
      const body = formOf({ schema });
      expect(body.split('\n').length).toBeLessThanOrEqual(MAX_SAMPLE_VALUES);
      expect(body.length).toBeLessThan(10_000_000);
    }
    expect(performance.now() - start).toBeLessThan(3000);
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
