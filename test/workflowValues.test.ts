// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { type ApiRequest, buildRequest } from '../src/api/build';
import type { ApiResponse } from '../src/api/types';
import { type StepResult, stepValues, toStepResult } from '../src/workflows/stepValues';

const results = new Map<string, StepResult>([
  [
    'login',
    {
      status: 200,
      headers: { 'x-request-id': 'r1' },
      body: { token: 'abc', user: { name: 'Ä', roles: ['a', 'b'] }, none: null },
      durationMs: 12,
    },
  ],
  ['text', { status: 200, headers: {}, body: 'plain', durationMs: 1 }],
  ['pick', { items: [{ id: 7 }], ok: true, empty: [], quote: 'a"b\\' }],
  ['nothing', null],
]);

function valueOf(name: string): string | undefined {
  const found = stepValues('GET https://a.b/${' + name + '}', results);
  return found.ok ? found.values[name] : undefined;
}

function requestOf(text: string, from: ReadonlyMap<string, StepResult> = results): ApiRequest {
  const found = stepValues(text, from);
  if (!found.ok) {
    throw new Error(found.missing);
  }
  const built = buildRequest(text, { ...found.values, password: 'top-secret' }, undefined);
  if (!built.ok) {
    throw new Error(built.problems.map(({ id }) => id).join());
  }
  return built.request;
}

describe('values of earlier steps', () => {
  it.each([
    ['steps.login.body.token', 'abc'],
    ['steps.login.headers.x-request-id', 'r1'],
    ['steps.login.status', '200'],
    ['steps.login.body.none', 'null'],
    ['steps.login.body.user', '{"name":"Ä","roles":["a","b"]}'],
    ['steps.login.body.user.roles.1', 'b'],
    ['steps.text.body', 'plain'],
    ['steps.pick.items.0.id', '7'],
    ['steps.pick.ok', 'true'],
    ['steps.pick.empty', '[]'],
    ['steps.nothing', 'null'],
  ])('%s is %s', (name, value) => {
    expect(valueOf(name)).toBe(value);
  });

  it.each([
    // A step that is not known, or that comes later, has no result.
    ['steps.other.body', 'other'],
    ['steps.login.body.tokens', 'body.tokens'],
    ['steps.login.body.address.city', 'body.address'],
    ['steps.text.body.token', 'body.token'],
    ['steps.text.body.length', 'body.length'],
    ['steps.pick.empty.0', 'empty.0'],
    ['steps.pick.empty.0.id', 'empty.0'],
    ['steps.pick.items.length', 'items.length'],
    ['steps.pick.items.-1', 'items.-1'],
    ['steps.pick.items.00', 'items.00'],
    ['steps.nothing.id', 'id'],
    ['steps.login.body.constructor', 'body.constructor'],
    ['steps.login.body.__proto__', 'body.__proto__'],
    ['steps.constructor', 'constructor'],
    ['steps.__proto__.body', '__proto__'],
  ])('%s is missing: %s', (name, missing) => {
    expect(stepValues('GET https://a.b\n\n${' + name + '}', results)).toEqual({
      ok: false,
      name,
      missing,
    });
  });

  it('takes only names of steps, and no text after "$$"', () => {
    const text = 'GET https://a.b/${id}/${ steps.pick.ok }\nA: $${steps.no.x} ${stepsX.a}';
    expect(stepValues(text, results)).toEqual({ ok: true, values: { 'steps.pick.ok': 'true' } });
  });

  it('escapes a value in a JSON string and in the address', () => {
    const { url, body } = requestOf(
      'POST https://a.b/${steps.login.body.user.name}?q=${steps.pick.quote}\n' +
        'Content-Type: application/json\n\n' +
        '{"q":"${steps.pick.quote}","user":${steps.login.body.user}}',
    );
    expect(url).toBe('https://a.b/%C3%84?q=a%22b%5C');
    expect(JSON.parse(new TextDecoder().decode(body))).toEqual({
      q: 'a"b\\',
      user: { name: 'Ä', roles: ['a', 'b'] },
    });
  });
});

describe('a hostile server of an earlier step', () => {
  const from = (body: string) => new Map<string, StepResult>([['s', { body }]]);

  it('never makes a placeholder', () => {
    const text = 'POST https://a.b/${steps.s.body}\nA: ${steps.s.body}\n\n${steps.s.body}';
    const evil = '${password:secret}';
    const request = requestOf(text, from(evil));
    expect(request.url).toBe('https://a.b/' + encodeURIComponent(evil));
    expect(request.headers).toEqual([['A', evil]]);
    expect(new TextDecoder().decode(request.body)).toBe(evil);
    expect(request.secretNames).toEqual([]);
  });

  it('never makes a header', () => {
    const evil = from('x\r\nX-Evil: 1');
    expect(() => requestOf('GET https://a.b\nA: ${steps.s.body}', evil)).toThrow('lineBreak');
    expect(() => requestOf('GET https://a.b/${steps.s.body}', evil)).toThrow('lineBreak');
  });

  it('never changes the host from a path', () => {
    const { url } = requestOf('GET https://a.b/${steps.s.body}', from('@evil.example/'));
    expect(new URL(url).origin).toBe('https://a.b');
  });
});

describe('the result of a request step', () => {
  const response = (headers: [string, string][], body: string | Uint8Array): ApiResponse => ({
    httpVersion: '1.1',
    status: 201,
    statusText: 'Created',
    headers,
    body: typeof body === 'string' ? new TextEncoder().encode(body) : body,
    durationMs: 5,
    url: 'https://a.b/',
    redirects: 0,
  });

  it('has names of headers in small letters and joins several values', () => {
    const headers: [string, string][] = [
      ['Content-Type', 'application/problem+json; charset=utf-8'],
      ['X-A', '1'],
      ['x-a', '2'],
    ];
    expect(toStepResult(response(headers, '{"id":1}'))).toEqual({
      status: 201,
      headers: { 'content-type': 'application/problem+json; charset=utf-8', 'x-a': '1, 2' },
      body: { id: 1 },
      durationMs: 5,
    });
  });

  it.each([
    ['application/json', '{"a":', '{"a":'],
    ['application/json', '', ''],
    ['text/plain', '12', '12'],
    ['image/png', new Uint8Array([0, 1]), null],
  ])('reads a body of %s that is no JSON', (type, body, expected) => {
    const result = toStepResult(response([['Content-Type', type]], body));
    expect(result).toMatchObject({ body: expected });
  });

  it('keeps a header with the name __proto__ as a normal name', () => {
    const result = toStepResult(response([['__proto__', 'x']], ''));
    const found = stepValues('GET /${steps.a.headers.__proto__}', new Map([['a', result]]));
    expect(found).toEqual({ ok: true, values: { 'steps.a.headers.__proto__': 'x' } });
  });
});
