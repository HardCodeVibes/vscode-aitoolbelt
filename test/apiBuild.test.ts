// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { encodeLogin, splitLogin } from '../src/api/basicAuth';
import {
  type ApiRequest,
  buildRequest,
  type FileContent,
  hostOf,
  readRequest,
} from '../src/api/build';
import { fillRequest } from '../src/api/fill';
import { readOpenApi } from '../src/api/openapi';
import { plainText, sourceText } from '../src/api/pieces';
import { problemText } from '../src/api/texts';
import { API_PLACEHOLDER_TYPES, collectFields, parseTemplate } from '../src/prompts/template';

type Values = Record<string, string>;
type Files = ReadonlyMap<string, FileContent>;

function requestOf(text: string, values: Values = {}, server?: string, files?: Files): ApiRequest {
  const result = buildRequest(text, values, server, files);
  if (!result.ok) {
    throw new Error(JSON.stringify(result.problems));
  }
  return result.request;
}

function problemsOf(text: string, values: Values = {}, server?: string, files?: Files) {
  const result = buildRequest(text, values, server, files);
  return result.ok ? [] : result.problems;
}

function urlOf(text: string, values: Values = {}, server?: string): string {
  return requestOf(text, values, server).url;
}

function bodyOf(body: string, values: Values = {}, type = 'application/json'): string {
  const text = 'POST https://a.b\nContent-Type: ' + type + '\n\n' + body;
  return new TextDecoder().decode(requestOf(text, values).body);
}

function authorizationOf(value: string, values: Values = {}): string | undefined {
  return requestOf('GET https://a.b\nauthorization: ' + value, values).headers[0]?.[1];
}

const BAD_ADDRESS = [{ line: 1, id: 'badAddress' }];
const ALADDIN = 'QWxhZGRpbjpvcGVuIHNlc2FtZQ==';

describe('the address', () => {
  it('encodes a value in the address, but not at its start', () => {
    const url = urlOf('GET ${base}/p/${id}?q=${q}', {
      base: 'https://a.b/v1',
      id: 'x/1',
      q: 'ä &',
    });
    expect(url).toBe('https://a.b/v1/p/x%2F1?q=%C3%A4%20%26');
  });

  it('puts the server before an address that starts with /', () => {
    expect(urlOf('GET /p', {}, 'https://a.b/v1')).toBe('https://a.b/v1/p');
    expect(urlOf('GET /p', {}, ' https://a.b/v1/ ')).toBe('https://a.b/v1/p');
    expect(urlOf('GET https://c.d/p', {}, 'https://a.b')).toBe('https://c.d/p');
    expect(urlOf('GET //c.d/p', {}, 'https://a.b')).toBe('https://a.b//c.d/p');
    expect(problemsOf('GET /p')).toEqual(BAD_ADDRESS);
    expect(problemsOf('GET /p', {}, '/v1')).toEqual(BAD_ADDRESS);
  });

  it('fills placeholders of the server', () => {
    const request = requestOf(
      'GET /p',
      { BASE_URL: 'http://a.b:81', v: 'x/y' },
      '${BASE_URL:dotenv}/${v}/',
    );
    expect(request.url).toBe('http://a.b:81/x%2Fy/p');
    expect(request.secretNames).toEqual([{ type: 'dotenv', name: 'BASE_URL' }]);
    expect(problemsOf('GET /p', {}, '${x')).toMatchObject([{ line: 1, id: 'template' }]);
    expect(problemsOf('GET /p\nA: ${x:secret}', {}, 'https://a.b/${x}')).toMatchObject([
      { line: 2, id: 'template' },
    ]);
  });

  it('encodes white space of the text', () => {
    expect(urlOf('GET https://a.b/a b\tc')).toBe('https://a.b/a%20b%09c');
  });

  it.each([
    'file:///etc/passwd',
    'ftp://a.b',
    'a.b/x',
    'https:a.b',
    'https:/a.b',
    'https:///a.b',
    'https://',
    'https://u:p@/evil.example/',
    'https://a.b:99999/',
    'https://a b/',
    'https://a\tb/',
  ])('refuses addresses that are not http or https, or have no host: %s', (address) => {
    expect(problemsOf('GET ' + address)).toEqual(BAD_ADDRESS);
  });

  it.each(['@evil.example', '/evil.example', '\\evil.example', '#', '?', ':80@evil.example'])(
    'a value never changes the host: %s',
    (x) => {
      expect(problemsOf('GET https://a.b${x}/p', { x })).toEqual(BAD_ADDRESS);
      expect(problemsOf('GET https://a.b:${x}/p', { x })).toEqual(BAD_ADDRESS);
      expect(problemsOf('GET https://${x}.a.b/p', { x })).toEqual(BAD_ADDRESS);
      expect(problemsOf('GET ${base}${x}/p', { base: 'https://a.b', x })).toEqual(BAD_ADDRESS);
      expect(hostOf(urlOf('GET https://a.b/${x}', { x }))).toBe('https://a.b');
      expect(hostOf(urlOf('GET https://${x}:${x}@a.b/', { x }))).toBe('https://a.b');
    },
  );

  it('an empty value never makes the path the host', () => {
    expect(problemsOf('GET https://${x}/evil.example/', {})).toEqual(BAD_ADDRESS);
    expect(problemsOf('GET https://u:p@${x}/evil.example/', {})).toEqual(BAD_ADDRESS);
  });

  it('a value can be a part of the host', () => {
    expect(urlOf('GET https://${region}.a.b/p', { region: 'eu' })).toBe('https://eu.a.b/p');
    expect(urlOf('GET ${scheme}://a.b/p', { scheme: 'http' })).toBe('http://a.b/p');
  });
});

describe('hostOf', () => {
  it.each([
    ['https://a.b:443', 'https://a.b'],
    ['http://a.b:80/x', 'http://a.b'],
    ['https://A.b:8443/x?y', 'https://a.b:8443'],
    ['http://a.b:443/', 'http://a.b:443'],
    ['https://api.shop.example@evil.example/', 'https://evil.example'],
    ['https://a.b\\@evil.example/', 'https://a.b'],
    ['http://[::1]:3000/', 'http://[::1]:3000'],
  ])('%s is %s', (url, host) => {
    expect(hostOf(url)).toBe(host);
  });
});

describe('the body', () => {
  it('escapes a value inside of a JSON string, not outside of it', () => {
    expect(bodyOf('{"a": "${t}", "n": ${n}}', { t: 'say "hi"\n', n: '5' })).toBe(
      '{"a": "say \\"hi\\"\\n", "n": 5}',
    );
    expect(bodyOf('"${t}"', { t: '"' }, 'application/problem+json; charset=utf-8')).toBe('"\\""');
  });

  it('does not escape in other bodies', () => {
    expect(bodyOf('"${t}" ä', { t: '"hi"' }, 'text/plain')).toBe('""hi"" ä');
  });

  it('knows a placeholder in a string with \\" before it', () => {
    expect(bodyOf('{"a": "\\"${t}"}', { t: '"' })).toBe('{"a": "\\"\\""}');
    expect(bodyOf('{"a": "\\\\", "b": ${t}}', { t: '"x"' })).toBe('{"a": "\\\\", "b": "x"}');
    expect(bodyOf('{"a": "${t}${t}", "b": ${t}}', { t: '"' })).toBe('{"a": "\\"\\"", "b": "}');
  });

  it('encodes values in a form', () => {
    expect(bodyOf('a=${a}&b=1', { a: 'x&y' }, 'application/x-www-form-urlencoded')).toBe(
      'a=x%26y&b=1',
    );
    expect(bodyOf('${a}=1', { a: 'x&y' }, 'application/x-www-form-urlencoded')).toBe('x%26y=1');
  });

  it('writes $${ as text', () => {
    expect(bodyOf('{"a": "$${t}"}')).toBe('{"a": "${t}"}');
  });
});

describe('problems', () => {
  it('refuses a line break in the address and in a header', () => {
    const text = 'GET https://a.b/${x}\nA: 1\nB: ${x}\nAuthorization: Basic u:${x}';
    for (const x of ['a\nb', 'a\r', '\n']) {
      expect(problemsOf(text, { x })).toEqual([
        { line: 1, id: 'lineBreak' },
        { line: 3, id: 'lineBreak' },
        { line: 4, id: 'lineBreak' },
      ]);
      expect(problemsOf('GET https://u:${x}@a.b/', { x })).toEqual([{ line: 1, id: 'lineBreak' }]);
    }
  });

  it('refuses control characters in a header', () => {
    expect(problemsOf('GET https://a.b\nA: ${x}', { x: 'a\0b' })).toEqual([
      { line: 2, id: 'badHeader' },
    ]);
  });

  it('reports broken placeholders with their line', () => {
    expect(problemsOf('GET https://a.b\r\nA: ${x:foo}\r\n\r\n1\r\n${b')).toEqual([
      { line: 2, id: 'template', text: expect.stringContaining('Unknown type "foo"') as string },
      { line: 5, id: 'template', text: 'The placeholder is not closed. Add "}".' },
    ]);
    expect(problemsOf('GET https://a.b/${x}\nA: ${x:secret}')).toMatchObject([
      { line: 2, id: 'template' },
    ]);
    expect(problemsOf('')).toEqual([{ line: 1, id: 'noAddress' }]);
  });
});

describe('secrets', () => {
  it('names the headers and secrets with a secret', () => {
    const text =
      'POST https://a.b/${id}\nAuthorization: Bearer ${token:secret}\nX-A: ${id}\n\n${id}';
    expect(requestOf(text, { token: 't', id: '1' })).toMatchObject({
      headers: [
        ['Authorization', 'Bearer t'],
        ['X-A', '1'],
      ],
      secretHeaders: ['authorization'],
      secretNames: [{ type: 'secret', name: 'token' }],
      secretInBody: false,
      hiddenValues: [],
    });
  });

  it('treats dotenv and env like a secret', () => {
    const text = 'POST https://a.b?k=${Q:dotenv}\nX-A: ${E:env}\nX-B: ${D:dotenv}\n\n${D:dotenv}';
    expect(requestOf(text, { Q: 'q', E: 'e', D: 'd' })).toMatchObject({
      secretHeaders: ['x-a', 'x-b'],
      secretNames: [
        { type: 'dotenv', name: 'Q' },
        { type: 'env', name: 'E' },
        { type: 'dotenv', name: 'D' },
      ],
      secretInBody: true,
    });
    expect(requestOf('POST https://a.b\n\n${E:env}', { E: 'e' }).secretInBody).toBe(true);
  });
});

describe('basic login', () => {
  it('encodes user:password', () => {
    const values = { u: 'Aladdin', p: 'open sesame', login: 'Aladdin:open sesame' };
    for (const value of ['${u}:${p}', 'Aladdin:open sesame', '${login:secret}']) {
      expect(authorizationOf('Basic ' + value, values)).toBe('Basic ' + ALADDIN);
      expect(authorizationOf('bAsIc   ' + value, values)).toBe('Basic ' + ALADDIN);
    }
    expect(authorizationOf('${x:secret}', { x: 'basic Aladdin:open sesame' })).toBe(
      'Basic ' + ALADDIN,
    );
  });

  it('keeps Base64 and other schemes as they are', () => {
    for (const value of ['Basic ' + ALADDIN, 'Bearer a:b', 'Basically a:b', 'Basic']) {
      expect(authorizationOf(value)).toBe(value);
    }
    expect(requestOf('GET https://a.b\nX: Basic a:b').headers).toEqual([['X', 'Basic a:b']]);
  });

  it.each(['ü:€', 'a:b:c', 'key:', ':token', ':'])('keeps all of the text: %s', (login) => {
    const expected = 'Basic ' + Buffer.from(login, 'utf8').toString('base64');
    expect(authorizationOf('Basic ' + login)).toBe(expected);
    expect(authorizationOf('Basic ${x}', { x: login })).toBe(expected);
  });

  it('keeps the spaces of values', () => {
    expect(authorizationOf('Basic  ${u}:${p}', { u: ' u', p: 'p ' })).toBe(
      'Basic ' + btoa(' u:p '),
    );
  });

  it('reads a login in the address', () => {
    const request = requestOf('GET https://${u}:${p}@a.b/x', { u: 'me', p: 'p@s/s' });
    expect(request.url).toBe('https://a.b/x');
    expect(request.headers).toEqual([['Authorization', 'Basic ' + btoa('me:p@s/s')]]);
    expect(request.hiddenValues).toEqual([]);
  });

  it.each([
    ['https://me:p%40s@a.b/x@y', {}, 'me:p@s'],
    ['https://me:%zz@a.b/x@y', {}, 'me:%zz'],
    ['https://me:${p}@a.b/x@y', { p: 'p%40s' }, 'me:p%40s'],
    ['https://me@a.b/x@y', {}, 'me:'],
    ['https://me:a@b@a.b/x@y', {}, 'me:a@b'],
    ['${base}/x@y', { base: 'https://me:p%40s@a.b' }, 'me:p@s'],
    ['HTTPS://me:p@a.b/x@y', {}, 'me:p'],
  ])('takes the login out of %s', (address, values, login) => {
    const request = requestOf('GET ' + address, values);
    expect(request.url.toLowerCase()).toBe('https://a.b/x@y');
    expect(request.headers).toEqual([['Authorization', 'Basic ' + btoa(login)]]);
  });

  it('makes no header from an empty login', () => {
    const request = requestOf('GET https://@a.b/');
    expect(request).toMatchObject({ url: 'https://a.b/', headers: [] });
  });

  it('takes the login out of the server', () => {
    const request = requestOf('GET /x', { p: '/' }, 'https://me:${p:secret}@a.b/v1');
    expect(request.url).toBe('https://a.b/v1/x');
    expect(request.headers).toEqual([['Authorization', 'Basic ' + btoa('me:/')]]);
  });

  it('an own header wins, and the login is still taken out', () => {
    const text = 'GET https://me:${p:secret}@a.b/x\nAUTHORIZATION: Bearer t';
    expect(requestOf(text, { p: 'p' })).toMatchObject({
      url: 'https://a.b/x',
      headers: [['AUTHORIZATION', 'Bearer t']],
      secretHeaders: [],
      secretNames: [{ type: 'secret', name: 'p' }],
      hiddenValues: [
        { placeholder: 'me:${p:secret}', value: btoa('me:p') },
        { placeholder: 'me:${p:secret}', value: 'me:p' },
      ],
    });
  });

  it('names the secrets for both ways', () => {
    const values = { user: 'Aladdin', password: 'open sesame' };
    for (const text of [
      'GET https://a.b/x\nAuthorization: Basic ${user}:${password:secret}',
      'GET https://${user}:${password:secret}@a.b/x',
    ]) {
      expect(requestOf(text, values)).toMatchObject({
        url: 'https://a.b/x',
        secretHeaders: ['authorization'],
        secretNames: [{ type: 'secret', name: 'password' }],
        hiddenValues: [
          { placeholder: '${user}:${password:secret}', value: ALADDIN },
          { placeholder: '${user}:${password:secret}', value: 'Aladdin:open sesame' },
        ],
      });
    }
    const byEnv = requestOf("GET https://${user:env:'x'}@a.b/", { user: 'u' });
    expect(byEnv.hiddenValues).toContainEqual({
      placeholder: "${user:env:'x'}:",
      value: btoa('u:'),
    });
    expect(byEnv).toMatchObject({
      secretHeaders: ['authorization'],
      secretNames: [{ type: 'env', name: 'user' }],
    });
  });

  it('gives the user and the password before they are filled in', () => {
    const loginOf = (text: string, values: Values = {}) => {
      const result = readRequest(text, values, undefined);
      return result.ok ? result.parts.headers[0]?.login : undefined;
    };
    const login = loginOf('GET https://a.b\nAuthorization: Basic a${u}:${p:secret}:c', { p: '' });
    const split = splitLogin(login ?? []);
    expect(split && [sourceText(split.user), sourceText(split.password)]).toEqual([
      'a${u}',
      '${p:secret}:c',
    ]);
    const one = loginOf('GET https://a.b\nAuthorization: Basic ${l:secret}', { l: 'a:b' }) ?? [];
    expect(plainText(one)).toBe('a:b');
    expect(encodeLogin(one)).toBe(btoa('a:b'));
    expect(splitLogin(one)).toBeUndefined();
  });
});

describe('hidden values that are not sent as they are', () => {
  const hidden = (text: string, values: Values) =>
    Object.fromEntries(
      requestOf(text, values).hiddenValues.map(({ value, placeholder }) => [value, placeholder]),
    );

  it('names the parts of a base address with a login', () => {
    const values = { B: 'https://u:p%40w@Host.example/v1' };
    const login = {
      [btoa('u:p@w')]: '${B:dotenv}',
      'u:p@w': '${B:dotenv}',
      'p@w': '${B:dotenv}',
    };
    const address = {
      'https://Host.example/v1': '${B:dotenv}',
      'https://host.example/v1': '${B:dotenv}',
    };
    expect(hidden('GET ${B:dotenv}/x', values)).toEqual({ ...address, ...login });
    expect(hidden('GET ${B:dotenv}/x\nAuthorization: Bearer t', values)).toEqual({
      ...address,
      ...login,
    });
  });

  it('names the login of a header that is one value', () => {
    for (const type of ['secret', 'env', 'dotenv']) {
      const source = '${n:' + type + '}';
      expect(hidden('GET https://a.b\nAuthorization: ' + source, { n: 'Basic u:p' })).toEqual({
        [btoa('u:p')]: source,
        'u:p': source,
        p: source,
      });
    }
  });

  it('names values that are encoded', () => {
    expect(hidden('GET ${B:env}/x', { B: 'https://host/v 1' })).toEqual({
      'https://host/v%201': '${B:env}',
    });
    expect(hidden('GET https://a.b?q=${q:secret}', { q: "it's ä" })).toEqual({
      "it's%20%C3%A4": '${q:secret}',
      'it%27s%20%C3%A4': '${q:secret}',
    });
    expect(hidden('GET https://${h:dotenv}/', { h: 'Host.example' })).toEqual({
      'host.example': '${h:dotenv}',
    });
    expect(hidden('GET https://host.example/${h:dotenv}', { h: 'HOST' })).toEqual({});
    const json = 'POST https://a.b\nContent-Type: application/json\n\n"${q:secret}"';
    expect(hidden(json, { q: 'a"b' })).toEqual({ 'a\\"b': '${q:secret}' });
  });

  it('names no value that is sent as it is, no normal value and no scheme alone', () => {
    expect(hidden('GET ${B:dotenv}/x\nA: ${s:secret}', { B: 'https://a.b', s: 'x y' })).toEqual({});
    expect(hidden('GET ${B}/x', { B: 'https://u:p@a.b' })).toEqual({});
    const scheme = hidden('GET ${S:dotenv}p@a.b/x', { S: 'https://u:' });
    expect(Object.keys(scheme)).toEqual([btoa('u:p'), 'u:p']);
  });

  it('does not name a user name with an empty password', () => {
    const user = [btoa('user:')];
    expect(Object.keys(hidden('GET ${B:dotenv}/x', { B: 'https://user@a.b' }))).toEqual([
      'https://a.b',
      ...user,
    ]);
    const login = 'GET https://a.b\nAuthorization: Basic ';
    expect(Object.keys(hidden(login + 'user:${p:secret}', { p: '' }))).toEqual(user);
    expect(Object.keys(hidden(login + '${apiKey:secret}:', { apiKey: 'key' }))).toEqual([
      btoa('key:'),
      'key:',
    ]);
  });

  it('never leaves a hidden value in the request', () => {
    const values = { B: 'https://u:p%40w@Host.example/v 1/', n: 'Basic me:s3cret' };
    const request = requestOf('GET ${B:dotenv}/x\nAuthorization: ${n:secret}', values);
    let sent = JSON.stringify([request.url, new URL(request.url).href, request.headers]);
    for (const { value } of request.hiddenValues) {
      sent = sent.replaceAll(value, '*');
    }
    expect(sent).toBe('["*/x","*/x",[["Authorization","Basic *"]]]');
  });
});

describe('texts of secrets', () => {
  const textsOf = (text: string, values: Values) => requestOf(text, values).secretTexts;

  it('has the full value and all forms that can be sent', () => {
    const value = 'a "b"/ö';
    const texts = textsOf('GET https://a.b\nX-A: ${k:secret}${x}', { k: value, x: 'normal' });
    const base64 = Buffer.from(value).toString('base64').replace(/=+$/, '');
    expect(texts).toEqual(
      expect.arrayContaining([value, encodeURIComponent(value), 'a \\"b\\"/ö', base64]),
    );
    expect(texts.join()).not.toContain('normal');
  });

  it('has the login as Base64 and the password, for dotenv and env too', () => {
    const texts = textsOf('GET https://a.b?q=${q:env}\nAuthorization: Basic me:${p:dotenv}', {
      p: 's3cret',
      q: 'query',
    });
    expect(texts).toEqual(
      expect.arrayContaining([
        's3cret',
        'me:s3cret',
        btoa('me:s3cret').replace(/=+$/, ''),
        'query',
      ]),
    );
  });

  it('has the path and the long parts of an address', () => {
    const u =
      'https://hooks.test/s/T0KEN-abcdef/b%C3%A4r%20token/?key=q-secret+1&x=short&long-name';
    const { secretTexts, hiddenValues } = requestOf('POST https://a.b\n\n${u:secret}', { u });
    const parts = [
      '/s/T0KEN-abcdef/b%C3%A4r%20token/?key=q-secret+1&x=short&long-name',
      'T0KEN-abcdef',
      'b%C3%A4r%20token',
      'bär token',
      'q-secret+1',
      'q-secret 1',
      'long-name',
    ];
    expect(secretTexts).toEqual(expect.arrayContaining(parts));
    expect(hiddenValues).toEqual(parts.map((value) => ({ value, placeholder: '${u:secret}' })));
  });

  it.each(['dotenv', 'env'])('takes only the tokens out of an address of the type %s', (type) => {
    const listsOf = (b: string) => {
      const { secretTexts, hiddenValues } = requestOf('GET ${b:' + type + '}', { b });
      const placeholder = '${b:' + type + '}';
      expect(hiddenValues.every((hidden) => hidden.placeholder === placeholder)).toBe(true);
      const values = hiddenValues.map(({ value }) => value);
      expect(secretTexts).toEqual(expect.arrayContaining(values));
      return { values, secretTexts };
    };
    for (const path of [
      '/api/products',
      '/internal/v2',
      '/a-long-name-with-many-words',
      '/a.long.name_with.many.words',
      '/caf%C3%A9-menu/a%20name%20of%20many%20words?sort=ascending&page=12345678',
    ]) {
      const { values, secretTexts } = listsOf('http://a.test' + path);
      expect(values).toEqual([]);
      // The full value and its forms, but no part of it.
      expect(secretTexts.filter((text) => text.startsWith('/') || path.includes(text))).toEqual([]);
    }
    expect(listsOf('https://hooks.test/services/T0KEN-abcdef').values).toEqual([
      '/services/T0KEN-abcdef',
      'T0KEN-abcdef',
    ]);
    const letters = 'abcdefghijklmnopqrst';
    expect(listsOf('https://a.test/products?key=' + letters).values).toEqual([
      '/products?key=' + letters,
      letters,
    ]);
    expect(listsOf('https://a.test/' + letters.slice(1)).values).toEqual([]);
    expect(listsOf('https://user:pass-word@a.test/products').values).toContain('pass-word');
  });

  it('takes no short part and no host name of an address', () => {
    const { secretTexts, hiddenValues } = requestOf('GET ${b:dotenv}/x', {
      b: 'https://long-host.example/api/v1/',
    });
    expect(hiddenValues.map(({ value }) => value)).toEqual(['https://long-host.example/api/v1']);
    expect(secretTexts).not.toContain('long-host.example');
    expect(secretTexts).not.toContain('/api/v1');
  });

  it('leaves out short texts and the start of all addresses', () => {
    expect(textsOf('GET https://a.b\nX-A: ${k:secret}', { k: 'abc' })).toEqual([]);
    expect(textsOf('GET ${s:env}://a.b', { s: 'https' })).toEqual([]);
    expect(textsOf('GET https://a.b\nX-A: ${s:env}', { s: 'https://' })).toEqual([]);
    expect(textsOf('GET https://a.b/${x}', { x: 'normal' })).toEqual([]);
  });
});

describe('names of secrets', () => {
  it('has a placeholder that holds only the scheme', () => {
    const text = 'GET https://a.b\nAuthorization: ${n:secret} u:p';
    expect(requestOf(text, { n: 'Basic' })).toMatchObject({
      headers: [['Authorization', 'Basic ' + btoa('u:p')]],
      secretHeaders: ['authorization'],
      secretNames: [{ type: 'secret', name: 'n' }],
    });
  });
});

describe('dot segments', () => {
  it.each([
    ['https://a.b/x/${v}/y', '..', '${v}'],
    ['https://a.b/x/${v}', '.', '${v}'],
    ['https://a.b/x/.${v}?q', '.', '${v}'],
    ['https://a.b/x/%2e${v}#q', '.', '${v}'],
    ['https://a.b/x/%2E%2${v}/', 'e', '${v}'],
    ['https://a.b/x/.${v}./', '', '${v}'],
    ['https://a.b/x\\${v}\\y', '..', '${v}'],
    ['https://a.b/${v}${v:text}/y', '.', '${v}, ${v:text}'],
    ['${v:env}/y', 'https://a.b/x/..', '${v:env}'],
  ])('refuses a value that makes one: %s with %j', (address, v, text) => {
    expect(problemsOf('GET ' + address, { v })).toEqual([{ line: 1, id: 'dotSegment', text }]);
  });

  it.each([
    ['https://a.b/x/../${v}', 'y'],
    ['https://a.b/x/${v}', '...'],
    ['https://a.b/x/a${v}', '..'],
    ['https://a.b/x/${v}', '%2e%2e'],
    ['https://a.b/x?${v}', '..'],
    ['https://a.b/x?y/${v}/z', '..'],
    ['https://a.b/x#/${v}', '..'],
    ['${v}/../y', 'https://a.b/x'],
    ['${v}../y', 'https://a.b/x/'],
  ])('allows %s with %j', (address, v) => {
    expect(problemsOf('GET ' + address, { v })).toEqual([]);
  });
});

describe('a base address with "/" at its end', () => {
  it('gives one slash', () => {
    expect(urlOf('GET ${B:dotenv}/x', { B: 'https://host/' })).toBe('https://host/x');
    expect(urlOf('GET /x', { B: 'https://host/v1/' }, '${B:dotenv}')).toBe('https://host/v1/x');
    expect(urlOf('GET ${B}/x', { B: 'https://u:p@host/' })).toBe('https://host/x');
    expect(urlOf('GET ${B}x', { B: 'https://host/' })).toBe('https://host/x');
    expect(urlOf('GET ${B}/x', { B: 'https://host//' })).toBe('https://host//x');
    expect(urlOf('GET ${B}/x', { B: 'https://host?a=/' })).toBe('https://host?a=//x');
  });

  it('never makes the path the host', () => {
    expect(problemsOf('GET ${B}/evil.example/', { B: 'https://' })).toEqual(BAD_ADDRESS);
    expect(urlOf('GET ${B}/a.b/x', { B: 'https:/' })).toBe('https://a.b/x');
  });
});

describe('problems of JSON and Content-Type', () => {
  it('refuses a single "\\" right before a placeholder in a JSON string', () => {
    const type = 'POST https://a.b\nContent-Type: application/json\n\n';
    expect(
      problemsOf(type + '{\r\n"a": "${x}\\\\${x}",\r\n"b": "\\\\\\${x}"}', { x: '1' }),
    ).toEqual([{ line: 6, id: 'backslash' }]);
    expect(problemsOf(type + '"\\${x}"')).toEqual([{ line: 4, id: 'backslash' }]);
    expect(problemsOf(type + '"${x}\\"')).toEqual([]);
    expect(problemsOf('POST https://a.b\n\n"\\${x}"')).toEqual([]);
  });

  it('reads many backslashes fast', () => {
    const type = 'POST https://a.b\nContent-Type: application/json\n\n"';
    const start = performance.now();
    expect(problemsOf(type + '\\'.repeat(200_000) + 'x${x}"')).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('refuses a second Content-Type', () => {
    const text = 'POST https://a.b\nContent-Type: a/b\nX: 1\ncontent-type: application/json\n\n1';
    expect(problemsOf(text)).toEqual([{ line: 4, id: 'secondContentType' }]);
  });
});

describe('forms and files', () => {
  const FORM = 'POST https://a.b\nContent-Type: multipart/form-data\n\n';
  const FILES: Files = new Map([['p', { fileName: 'a.png', bytes: Uint8Array.of(0, 255) }]]);
  const formOf = ({ headers, body }: ApiRequest): Promise<FormData> =>
    // Deprecated only for bodies that are not trusted. This one is our own.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    new Response(Buffer.from(body), { headers }).formData();
  const textOf = ({ body }: ApiRequest): string => new TextDecoder().decode(body);

  it('sends a form with a file', async () => {
    const text = FORM + 't=${t}\nf=${p:upload}\ng=${p:upload}';
    const form = await formOf(requestOf(text, { t: 'a=b&c\nd', p: 'a.png' }, undefined, FILES));
    expect(form.get('t')).toBe('a=b&c\nd');
    for (const name of ['f', 'g']) {
      const file = form.get(name) as File;
      expect([file.name, file.type]).toEqual(['a.png', 'image/png']);
      expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([0, 255]);
    }
  });

  it('ignores spaces and tabs around a file', async () => {
    const text = FORM + 'f= \t${p:upload}\t \ng= ${p:upload} ;type=a/b';
    const form = await formOf(requestOf(text, { p: 'a.png' }, undefined, FILES));
    expect((form.get('f') as File).name).toBe('a.png');
    expect((form.get('g') as File).type).toBe('a/b');
  });

  it('keeps the characters of a text value', async () => {
    const form = await formOf(requestOf(FORM + 'a=token=abc==\nb= x & y%20 \na=2'));
    expect([...form]).toEqual([
      ['a', 'token=abc=='],
      ['b', ' x & y%20 '],
      ['a', '2'],
    ]);
  });

  it('escapes a value in a JSON part', async () => {
    const text = FORM + 'm={"a":"${x}"};type=application/json\nt="${x}"';
    const form = await formOf(requestOf(text, { x: '"' }));
    // A part with a type and without a file name is a text for this parser.
    expect(form.get('m')).toBe('{"a":"\\""}');
    expect(form.get('t')).toBe('"""');
  });

  it('writes the type of a part', () => {
    const text = FORM + 'f=${p:upload};type=image/x-own\nm=1;type=application/json\nt=1';
    const body = textOf(requestOf(text, { p: 'a.png' }, undefined, FILES));
    expect(body.match(/^Content-.*$/gm)).toEqual([
      'Content-Disposition: form-data; name="f"; filename="a.png"',
      'Content-Type: image/x-own',
      'Content-Disposition: form-data; name="m"',
      'Content-Type: application/json',
      'Content-Disposition: form-data; name="t"',
    ]);
  });

  it('adds the boundary to the written header', async () => {
    const written = 'Multipart/Form-Data; charset=utf-8';
    const request = requestOf(
      'POST https://a.b\r\nX: 1\r\ncontent-type: ' + written + '\r\n\r\na=1\r\nb=2\r\n',
    );
    expect(request.headers).toEqual([
      ['X', '1'],
      [
        'content-type',
        expect.stringMatching(/^Multipart\/Form-Data; charset=utf-8; boundary=----AIToolBelt\w+$/),
      ],
    ]);
    expect([...(await formOf(request))]).toEqual([
      ['a', '1'],
      ['b', '2'],
    ]);
  });

  it('does not change a form with a boundary', () => {
    const body = '--x\nContent-Disposition: form-data; name="a"\n\n${v}\n--x--\n';
    const type = 'multipart/form-data; boundary=x';
    const request = requestOf('POST https://a.b\nContent-Type: ' + type + '\n\n' + body, {
      v: 'a=b"',
    });
    expect(textOf(request)).toBe(body.replace('${v}', 'a=b"'));
    expect(request.headers).toEqual([['Content-Type', type]]);
    expect(request).not.toHaveProperty('form');
  });

  it('sends a file as body', () => {
    const text = 'PUT https://a.b\nContent-Type: image/png\n\n \n${p:upload}\n';
    const request = requestOf(text, { p: 'a.png' }, undefined, FILES);
    expect([...request.body]).toEqual([0, 255]);
    expect(request.headers).toEqual([['Content-Type', 'image/png']]);
    expect(request.bodyFile).toEqual({ fileName: 'a.png', size: 2 });
    expect(request).not.toHaveProperty('form');
    const untyped = requestOf('PUT https://a.b\n\n${p:upload}', { p: 'a.png' }, undefined, FILES);
    expect(untyped.headers).toEqual([]);
    expect([...untyped.body]).toEqual([0, 255]);
  });

  it('sends nothing for a field without a file', async () => {
    const request = requestOf(FORM + 'f=${p:upload}\nt=1', { p: '' });
    expect([...(await formOf(request))]).toEqual([['t', '1']]);
    expect(request.form).toEqual([{ name: 't', value: '1' }]);
    const empty = requestOf('PUT https://a.b\n\n${p:upload}\n');
    expect(empty.body).toHaveLength(0);
    expect(empty).not.toHaveProperty('bodyFile');
  });

  it.each([
    FORM.replace('POST', 'GET').trimEnd(),
    FORM.replace('POST', 'DELETE'),
    FORM + '  \n\t\n ',
    FORM + 'f=${p:upload}\n',
  ])('sends no body and the written header for %j', (text) => {
    const request = requestOf(text, { p: '' });
    expect(request.body).toHaveLength(0);
    expect(request.headers).toEqual([['Content-Type', 'multipart/form-data']]);
    expect(request).not.toHaveProperty('form');
  });

  it.each([FORM + 'f=${p:upload}', 'PUT https://a.b\n\n${p:upload}'])(
    'throws when the file of %j was not read',
    (text) => {
      expect(() => buildRequest(text, { p: 'a.png' }, undefined)).toThrow('p');
    },
  );

  it.each([
    ['GET https://a.b/${p:upload}', 1],
    ['GET https://${p:upload}@a.b/', 1],
    ['GET https://a.b\nY: 1\nX: ${p:upload}', 3],
    [FORM + 't=1\nf=x${p:upload}', 5],
    [FORM + 'f=${p:upload}${p:upload}', 4],
    ['POST https://a.b\nContent-Type: application/json\n\n{"a":\n"${p:upload}"}', 5],
    ['POST https://a.b\nContent-Type: application/json\n\n${p:upload}', 4],
    ['POST https://a.b\nContent-Type: application/x-www-form-urlencoded\n\n${p:upload}', 4],
    ['POST https://a.b\nContent-Type: multipart/form-data; boundary=x\n\n${p:upload}', 4],
    ['POST https://a.b\n\n${t}\n${p:upload}', 4],
  ])('refuses an upload in %j', (text, line) => {
    const places = [{ line, id: 'uploadPlace' }];
    expect(problemsOf(text, { p: 'a.png', t: 'x\ny' }, undefined, FILES)).toEqual(places);
    // Also when no file is chosen.
    expect(problemsOf(text)).toEqual(places);
  });

  it('refuses an upload in the server', () => {
    const problems = problemsOf('GET /p', { p: 'a.png' }, 'https://a.b/${p:upload}', FILES);
    expect(problems).toEqual([{ line: 1, id: 'uploadPlace' }]);
  });

  it('names the lines of the whole request', () => {
    const text =
      'POST https://a.b\r\nX: 1\r\nContent-Type: multipart/form-data\r\n\r\n' +
      'a=1\r\nabc\r\n\r\n=x\r\nm="\\${x}";type=application/json';
    expect(problemsOf(text, { x: '1\n2' })).toEqual([
      { line: 6, id: 'formLine' },
      { line: 8, id: 'formName' },
      { line: 9, id: 'backslash' },
    ]);
  });

  it('protects a secret in a form', () => {
    const s = 'geheim "1" &x';
    const request = requestOf(
      FORM + 'a=${s:secret}\nm={"k":"${s:secret}"};type=application/json\nt=1',
      { s },
    );
    const escaped = 'geheim \\"1\\" &x';
    expect(request).toMatchObject({
      secretInBody: true,
      secretNames: [{ type: 'secret', name: 's' }],
      hiddenValues: [{ placeholder: '${s:secret}', value: escaped }],
      secretHeaders: [],
    });
    expect(request.secretTexts).toEqual(
      expect.arrayContaining([s, escaped, encodeURIComponent(s)]),
    );
    expect(requestOf(FORM + 'a=1').secretInBody).toBe(false);
  });

  it.each(['m={"k":"${s:secret}"};type=application/json', 'a=x ${s:secret}'])(
    'finds a secret that is only in %j',
    (line) => {
      const s = 'abc"def';
      const request = requestOf(FORM + line, { s });
      expect(request.secretInBody).toBe(true);
      expect(request.secretNames).toEqual([{ type: 'secret', name: 's' }]);
      expect(request.secretTexts).toEqual(expect.arrayContaining([s, 'abc\\"def']));
    },
  );

  it('hides the parts of a secret address in a form', () => {
    const u = 'https://hooks.example/services/T0123456789';
    expect(requestOf(FORM + 'u=${u:secret}', { u }).hiddenValues).toContainEqual({
      placeholder: '${u:secret}',
      value: 'T0123456789',
    });
  });

  it('shows the parts', () => {
    const text = FORM + 't=${t}\nm=["${t}"];type=application/json\nf=${p:upload}';
    const request = requestOf(text, { t: 'a\nb', p: 'a.png' }, undefined, FILES);
    expect(request.form).toEqual([
      { name: 't', value: 'a\nb' },
      { name: 'm', type: 'application/json', value: '["a\\nb"]' },
      { name: 'f', value: { fileName: 'a.png', size: 2 } },
    ]);
    expect(request).not.toHaveProperty('bodyFile');
  });

  it('gives the parts with the names of the fields', () => {
    const values = { p: 'a.png', q: '' };
    const form = readRequest(FORM + 'f=${p:upload};type=a/b\ng=${q:upload}', values, undefined);
    expect(form).toMatchObject({
      ok: true,
      parts: {
        body: [],
        form: [
          { name: 'f', type: 'a/b', value: [], upload: 'p' },
          { name: 'g', value: [], upload: 'q' },
        ],
      },
    });
    const file = readRequest('PUT https://a.b\n\n${p:upload}', values, undefined);
    expect(file).toMatchObject({ ok: true, parts: { body: [], bodyUpload: 'p' } });
  });

  it('refuses a body over the limit', () => {
    const mb = 1024 * 1024;
    const filesOf = (size: number): Files =>
      new Map([['p', { fileName: 'a.bin', bytes: new Uint8Array(size) }]]);
    const tooBig = [{ line: 1, id: 'bodyTooBig' }];
    const values = { p: 'a.bin' };
    const two = FORM + 'f=${p:upload}\ng=${p:upload}';
    const makeBoundary = vi.spyOn(globalThis.crypto, 'randomUUID');
    expect(problemsOf(two, values, undefined, filesOf(26 * mb))).toEqual(tooBig);
    // It is known before the work with the bytes starts.
    expect(makeBoundary).not.toHaveBeenCalled();
    makeBoundary.mockRestore();
    // Only the lines between the parts are over the limit.
    expect(problemsOf(two, values, undefined, filesOf(25 * mb))).toEqual(tooBig);
    expect(problemsOf(two, values, undefined, filesOf(24 * mb))).toEqual([]);
    const body = 'PUT https://a.b\n\n${p:upload}';
    expect(problemsOf(body, values, undefined, filesOf(50 * mb + 1))).toEqual(tooBig);
    expect(problemsOf(body, values, undefined, filesOf(50 * mb))).toEqual([]);
  });

  it('has texts for the problems', () => {
    const l10n = { t: (message: string) => message };
    const textFor = (id: 'formLine' | 'formName' | 'uploadPlace' | 'bodyTooBig'): string =>
      problemText(l10n, { line: 1, id });
    expect(textFor('formLine')).toBe('A line of a form needs a name and a value, like title=Shoe.');
    expect(textFor('formName')).toBe(
      'The name of a form field cannot be empty or have a placeholder.',
    );
    expect(textFor('uploadPlace')).toBe(
      'An upload works only as the whole value of a form field (multipart/form-data without a boundary), or as the whole body.',
    );
    expect(textFor('bodyTooBig')).toBe('The body is larger than 50 MB.');
  });
});

describe('the text of fillRequest', () => {
  it.each(['shop-3.1.yaml', 'shop-3.0.json', 'shop-2.0.yaml'])(
    'becomes a request for all endpoints of %s',
    async (name) => {
      const folder = join(__dirname, 'fixtures', 'api');
      const text = await readFile(join(folder, name), 'utf8');
      const result = await readOpenApi(text, name, (path) => readFile(join(folder, path), 'utf8'));
      if (!result.ok) {
        throw new Error(result.message);
      }
      const { document } = result;
      const servers = [
        undefined,
        ...document.info.servers.map(({ url }) => ({ url, typed: false })),
      ];
      expect(document.info.endpoints.length).toBeGreaterThan(0);
      for (const { id } of document.info.endpoints) {
        const operation = await document.operation(id);
        for (const server of servers) {
          const request = operation ? fillRequest(operation, server) : '';
          const parsed = parseTemplate(request, API_PLACEHOLDER_TYPES);
          const { fields } = collectFields(parsed);
          const values = Object.fromEntries(fields.map((field) => [field.name, 'x']));
          expect(problemsOf(request, { ...values, baseUrl: 'https://a.b' }), request).toEqual([]);
        }
      }
    },
  );
});
