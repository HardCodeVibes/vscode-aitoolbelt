// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { type ApiRequest, buildRequest } from '../src/api/build';
import { ScriptCallError } from '../src/workflows/engine/client';
import { scriptRequestText } from '../src/workflows/scriptRequest';
import { secretMarkers } from '../src/workflows/secretMarkers';
import type { Json, WorkflowField } from '../src/workflows/types';

const FIELDS: WorkflowField[] = [
  { name: 'password', type: 'secret' },
  { name: 'HOME', type: 'env' },
  { name: 'user', type: 'text' },
];
const MARKERS = secretMarkers(FIELDS);
const { password: PASSWORD = '', HOME = '' } = MARKERS;
const VALUES = { password: 'p"w', HOME: '/home/me', user: 'me', x: 'filled', other: 'filled' };

interface Options {
  headers?: Record<string, string>;
  body?: Json;
}

const textOf = (address: string, options: Options = {}, method = 'POST') =>
  scriptRequestText({ name: 'request', method, address, options }, FIELDS, MARKERS);

function requestOf(address: string, options?: Options, method?: string): ApiRequest {
  const built = buildRequest(textOf(address, options, method), VALUES, 'https://api.example/v1');
  if (!built.ok) {
    throw new Error(JSON.stringify(built.problems));
  }
  return built.request;
}

const bodyOf = (body: Json) => new TextDecoder().decode(requestOf('https://a.b', { body }).body);

describe('the request of a script', () => {
  it('has method and address', () => {
    expect(requestOf('/products?limit=20', {}, 'get')).toMatchObject({
      method: 'GET',
      url: 'https://api.example/v1/products?limit=20',
      headers: [],
    });
    expect(requestOf('https://a.b/?q=about HTTP/2').url).toBe('https://a.b/?q=about%20HTTP/2');
  });

  it('sends an object as JSON and adds the type', () => {
    const { headers, body } = requestOf('/x', { body: { a: [1, null, 'ä\r\n'] } });
    expect(headers).toEqual([['Content-Type', 'application/json']]);
    expect(JSON.parse(new TextDecoder().decode(body))).toEqual({ a: [1, null, 'ä\r\n'] });
    expect(bodyOf(0)).toBe('0');
    expect(bodyOf(false)).toBe('false');
  });

  it('keeps an own type', () => {
    const headers = { 'content-type': 'application/vnd.api+json' };
    expect(requestOf('/x', { headers, body: {} }).headers).toEqual(Object.entries(headers));
  });

  it('sends a text as it is, without a type', () => {
    const body = '\n a: "b"\n\nc \n';
    expect(bodyOf(body)).toBe(body);
    expect(requestOf('/x', { body }).headers).toEqual([]);
  });

  it.each([undefined, null, ''])('has no body for %j', (body) => {
    const request = requestOf('/x', body === undefined ? {} : { body });
    expect(request.body).toHaveLength(0);
    expect(request.headers).toEqual([]);
  });
});

describe('secrets in the request of a script', () => {
  it('fills the markers of "fields" in headers and body', () => {
    const request = requestOf('/x', {
      headers: { Authorization: 'Bearer ' + PASSWORD, 'X-Home': HOME },
      body: { password: PASSWORD },
    });
    expect(request.headers.slice(0, 2)).toEqual([
      ['Authorization', 'Bearer p"w'],
      ['X-Home', '/home/me'],
    ]);
    expect(JSON.parse(new TextDecoder().decode(request.body))).toEqual({ password: 'p"w' });
    expect(request.secretNames).toEqual([
      { type: 'secret', name: 'password' },
      { type: 'env', name: 'HOME' },
    ]);
    expect(request.secretHeaders).toEqual(['authorization', 'x-home']);
  });

  it('fills a marker in a text body and several in one value', () => {
    expect(bodyOf('a=' + PASSWORD + '&b')).toBe('a=p"w&b');
    expect(bodyOf('ab' + PASSWORD + HOME + PASSWORD + '0')).toBe('abp"w/home/mep"w0');
    const { headers } = requestOf('/x', { headers: { A: HOME + ':' + PASSWORD } });
    expect(headers).toEqual([['A', '/home/me:p"w']]);
  });

  it('fills a marker in a basic login', () => {
    const { headers } = requestOf('/x', { headers: { Authorization: 'Basic me:' + PASSWORD } });
    expect(headers).toEqual([['Authorization', 'Basic ' + btoa('me:p"w')]]);
  });

  it('fills a marker after a "${" that is not closed', () => {
    expect(bodyOf('${' + PASSWORD + '}')).toBe('${p"w}');
  });

  it('sends a marker of another run as text', () => {
    const old = secretMarkers(FIELDS)['password'] ?? '';
    const request = requestOf('/x', { headers: { A: old }, body: old });
    expect(request.headers).toEqual([['A', old]]);
    expect(new TextDecoder().decode(request.body)).toBe(old);
    expect(request.secretNames).toEqual([]);
  });

  it('sends a marker of a field that is not a secret as text', () => {
    const text = scriptRequestText(
      { name: 'request', method: 'GET', address: '/x', options: { headers: { A: 'abc' } } },
      FIELDS,
      { user: 'abc', other: 'abc' },
    );
    expect(text).toBe('GET /x\nA: abc');
  });

  it.each([
    '${x}',
    '${user}',
    '${user:text}',
    '${other:secret}',
    '${a:script}',
    '${password:secret}',
    '${ HOME : env }',
    '${password}',
    '${password:env}',
    '${password:dotenv}',
    '${steps.a.body}',
    '${WORKSPACE_PATH}',
    '$${x}',
    '$${password:secret}',
    '${',
    '${x',
    '$',
  ])('sends %s as it is written', (text) => {
    const request = requestOf('/x', { headers: { A: 'a ' + text }, body: text });
    expect(request.headers).toEqual([['A', 'a ' + text]]);
    expect(new TextDecoder().decode(request.body)).toBe(text);
    expect(request.secretNames).toEqual([]);
    expect(JSON.parse(bodyOf({ text }))).toEqual({ text });
  });

  it('fills nothing in the address', () => {
    const { url, secretNames } = requestOf('https://a.b/${password:secret}');
    expect(decodeURIComponent(url)).toBe('https://a.b/${password:secret}');
    expect(secretNames).toEqual([]);
  });
});

describe('a request that is refused', () => {
  it.each<[string, string, string, Options]>([
    ['a line break in the address', 'GET', 'https://a.b/\nX-Evil: 1', {}],
    ['a line break at the end of the address', 'GET', 'https://a.b/\r', {}],
    ['another method', 'GET https://evil.example\nA:', 'https://a.b', {}],
    ['no method', '', 'https://a.b', {}],
    ['a line break in a header name', 'GET', '/x', { headers: { 'A\nB': '1' } }],
    ['a ":" in a header name', 'GET', '/x', { headers: { 'A: 1': '1' } }],
    ['an empty header name', 'GET', '/x', { headers: { '': '1' } }],
    ['a new header in a value', 'GET', '/x', { headers: { A: '1\r\nX-Evil: 1' } }],
    ['a body in a header value', 'GET', '/x', { headers: { A: '1\n\nbody' } }],
    ['a "\\r" in a text body', 'POST', '/x', { body: 'a\r\nb' }],
  ])('refuses %s', (_, method, address, options) => {
    expect(() => textOf(address, options, method)).toThrow(ScriptCallError);
  });

  it.each<[string, string, string, Options]>([
    ['the address', 'GET', 'https://a.b/?q=' + PASSWORD, {}],
    ['the method', 'X' + PASSWORD, 'https://a.b', {}],
    ['the name of a header', 'GET', '/x', { headers: { ['X-' + PASSWORD]: '1' } }],
  ])('refuses a secret in %s and names the field', (place, method, address, options) => {
    const work = () => textOf(address, options, method);
    expect(work).toThrow(ScriptCallError);
    expect(work).toThrow('The secret "password" cannot be in ' + place + '.');
  });

  it.each(['multipart/form-data', ' Multipart/Form-Data ; charset=utf-8'])(
    'refuses form lines with the type "%s"',
    (type) => {
      const work = () => textOf('/x', { headers: { 'content-TYPE': type }, body: 'a=1' });
      expect(work).toThrow(ScriptCallError);
      expect(work).toThrow(
        'ctx.request cannot send a form as multipart/form-data without a boundary. Use a request step.',
      );
    },
  );

  it('sends a multipart text with a boundary as it is written', () => {
    const headers = { 'Content-Type': 'multipart/form-data; boundary=x' };
    const body = '--x\n\na\n--x--';
    const request = requestOf('/x', { headers, body });
    expect(request.headers).toEqual(Object.entries(headers));
    expect(new TextDecoder().decode(request.body)).toBe(body);
  });

  it('refuses a "$" right before a secret', () => {
    expect(() => textOf('/x', { body: '$' + PASSWORD })).toThrow(ScriptCallError);
  });
});
