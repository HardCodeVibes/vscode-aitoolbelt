// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import type { ApiResponse } from '../src/api/types';
import { AgentMask, credentialsOf, HIDDEN } from '../src/workflows/agent/agentMask';
import { looksSecret } from '../src/workflows/agent/secretNames';
import type { StepRun } from '../src/workflows/runData';

const JSON_HEADERS: [string, string][] = [['Content-Type', 'application/json']];
const FORM_HEADERS: [string, string][] = [['Content-Type', 'application/x-www-form-urlencoded']];
const TOKEN = 'abc123xyz';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function response(body: string, headers = JSON_HEADERS, url = 'https://a.b/login'): ApiResponse {
  return {
    httpVersion: '1.1',
    status: 200,
    statusText: 'OK',
    headers,
    body: bytes(body),
    durationMs: 1,
    url,
    redirects: 0,
  };
}

const step = (parts: Partial<StepRun>): StepRun => ({
  id: 'one',
  state: 'passed',
  at: 0,
  durationMs: 1,
  debug: [],
  log: [],
  ...parts,
});

const maskOf = (...steps: Partial<StepRun>[]): AgentMask =>
  new AgentMask({ steps: steps.map(step) });

/** Knows no values: it can hide only by the names. */
const empty = maskOf();

describe('looksSecret', () => {
  it.each([
    'password',
    'userPassword',
    'passwd',
    'pwd',
    'access_token',
    'X-Api-Key',
    'client.secret',
    'Authorization',
    'Proxy-Authorization',
    'Cookie',
    'Set-Cookie',
    'sessionId',
    'JSESSIONID',
    'private_key',
    'jwt',
    'credentials',
    'X-Amz-Signature',
    'user[password]',
    'AccountKey',
    'pin',
    'X-Session',
    'X-Shop-Session',
    'X-Sid',
    'connect.sid',
    'X-Auth',
    'X-Shop-Auth',
    'X-CSRF',
    '_csrf',
    'X-XSRF',
    'X-HMAC',
    'X-Shopify-Hmac-Sha256',
    'Ocp-Apim-Subscription-Key',
    'X-Functions-Key',
    'primaryKey',
    'secondary_key',
    'masterKey',
    'authCode',
    'auth_code',
    'verificationCode',
    'otp_code',
    'smsCode',
    'accessCode',
    'recoveryCodes',
    'user_pin',
    'licenseKey',
    'clientKey',
    'webhookKey',
    'SAMLResponse',
  ])('says yes to %s', (name) => {
    expect(looksSecret(name)).toBe(true);
    expect(looksSecret(name.toUpperCase())).toBe(true);
  });

  it('finds the last word of a name in camel case', () => {
    for (const name of ['userSession', 'shopAuth', 'XSid', 'user[session]', 'formCsrf']) {
      expect(looksSecret(name)).toBe(true);
    }
  });

  it.each([
    'authorized',
    'sessionCount',
    'sessionType',
    'session_name',
    'sessions',
    'primaryKeyName',
    'keyboard',
    'inside',
    'residence',
    'hmacAlgorithm',
    'primary',
    // Too common to hide them, see the limits.
    'key',
    'code',
    'nonce',
    'tokenType',
    'token_expires_in',
    'token-expires-at',
    'refresh_token_expiry',
    'tokenCount',
    'tokenLimit',
    'password.length',
    'total_tokens',
    'max_output_tokens',
    'author',
    'passed',
    'token_endpoint',
    'tokenUrl',
    'authorizationUrl',
    'token-uri',
    'shipping',
    'pinned',
    'errorCode',
    'statusCode',
    'couponCode',
    'postal_code',
    'countryCode',
    'productKey',
    'foreignKey',
    'ticket',
    'ticketId',
    'spin',
    'opinion',
    'id',
    '',
  ])('says no to "%s"', (name) => {
    expect(looksSecret(name)).toBe(false);
  });
});

describe('AgentMask with a token from an answer', () => {
  const mask = maskOf({ response: response(`{"access_token":"${TOKEN}"}`) });

  it('hides it in every text', () => {
    expect(mask.text('The log has abc123xyz twice: abc123xyz')).toBe(
      'The log has (hidden) twice: (hidden)',
    );
    expect(mask.text('Error: no user for %61bc123xyz.')).toBe('Error: no user for (hidden).');
    expect(mask.text(JSON.stringify(JSON.stringify({ a: 'abc123xyz' })))).toBe(
      JSON.stringify(JSON.stringify({ a: HIDDEN })),
    );
  });

  it('hides it in addresses, headers and JSON values', () => {
    expect(mask.address('https://a.b/x/abc123xyz?q=abc123xyz&n=1')).toBe(
      'https://a.b/x/(hidden)?q=(hidden)&n=1',
    );
    expect(mask.headers([['Location', '/next/abc123xyz']])).toEqual([
      ['Location', '/next/(hidden)'],
    ]);
    expect(mask.json({ myValue: TOKEN, list: ['x ' + TOKEN], n: 1 })).toEqual({
      myValue: HIDDEN,
      list: ['x (hidden)'],
      n: 1,
    });
    expect(mask.json({ [TOKEN]: 1 })).toEqual({ [HIDDEN]: 1 });
    expect(mask.json(TOKEN)).toBe(HIDDEN);
  });

  it('hides it in bodies of every step', () => {
    expect(mask.body(JSON_HEADERS, bytes('{"access_token":"abc123xyz","id":7}'))).toBe(
      '{"access_token":"(hidden)","id":7}',
    );
    expect(mask.body(JSON_HEADERS, bytes('{"echo":"abc123xyz"}'))).toBe('{"echo":"(hidden)"}');
    expect(mask.body([['Content-Type', 'text/plain']], bytes('t=abc123xyz'))).toBe('t=(hidden)');
  });
});

describe('AgentMask finds the values of a run', () => {
  it.each<[string, Partial<StepRun>]>([
    ['a header of an answer', { response: response('', [['X-Auth-Token', TOKEN]]) }],
    ['a login header', { request: 'GET https://a.b/\nAuthorization: Bearer abc123xyz' }],
    ['a cookie of a request', { request: 'GET https://a.b/\nCookie: a=1; sid=abc123xyz' }],
    [
      'a cookie of an answer',
      { response: response('', [['Set-Cookie', 'sid=abc123xyz; Path=/; HttpOnly']]) },
    ],
    ['a JSON body of a request', { request: 'POST https://a.b/\n\n{"password": "abc123xyz"}' }],
    ['a form body of a request', { request: 'POST https://a.b/\n\nuser=sam&password=abc123xyz' }],
    ['the address of a request', { request: 'GET https://a.b/?api_key=abc123xyz' }],
    ['the address of an answer', { response: response('', [], 'https://a.b/?token=abc123xyz') }],
    [
      'a request of a script',
      { requests: [{ method: 'GET', url: 'https://a.b/?a=1&token=abc123xyz', durationMs: 1 }] },
    ],
    ['a result', { result: { deep: [{ clientSecret: TOKEN }] } }],
    ['a list in a result', { result: { tokens: [TOKEN] } }],
    ['an object in a body', { response: response('{"session":{"password":"abc123xyz"}}') }],
    ['debug data', { debug: [{ name: 'answer', value: { jwt: TOKEN } }] }],
    ['the name of debug data', { debug: [{ name: 'token', value: TOKEN }] }],
    ['JSON in a log', { log: ['answer: {"token":"abc123xyz"}'] }],
    ['a Python dictionary in a log', { log: ["{'token': 'abc123xyz', 'id': 1}"] }],
    ['JSON in a text of debug data', { debug: [{ name: 'a', value: '{"token":"abc123xyz"}' }] }],
    ['JSON in a text of a body', { response: response('{"a":"{\\"token\\":\\"abc123xyz\\"}"}') }],
    ['an XML body', { response: response('<a><s:password>abc123xyz</s:password></a>') }],
    ['an address in an address', { log: ['https://a.b/?next=https://c.d/?token=abc123xyz'] }],
    ['an address in a field', { log: ['url=https://a.b/?token=abc123xyz'] }],
    ['a sentence with an address', { log: ['See (https://a.b/?token=abc123xyz).'] }],
    ['a connection text', { log: ['Server=db;User Id=sa;Password=abc123xyz;'] }],
    ['a list of fields', { log: ['a=1;token=abc123xyz'] }],
    ['an encoded address', { log: ['/?next=https%3A%2F%2Fc.d%2F%3Ftoken%3Dabc123xyz'] }],
    ['an address encoded twice', { log: ['/?next=c.d%252F%253Ftoken%253Dabc123xyz'] }],
    ['a login header with a field', { request: 'GET /\nAuthorization: Token token="abc123xyz"' }],
    [
      'a header with a field',
      { response: response('', [['Authorization', 'Token token="abc123xyz"']]) },
    ],
    ['the name of a property', { result: { 'https://a.b/?token=abc123xyz': 1 } }],
    ['an indented line', { log: ['login:\n  password: abc123xyz\n  - token: "other123"'] }],
    ['the login of an address', { log: ['https://sam:abc123xyz@a.b/c'] }],
    ['an error', { error: { message: 'No answer from https://a.b/?token=abc123xyz' } }],
  ])('in %s', (_, parts) => {
    expect(maskOf({}, parts).json({ other: 'is abc123xyz' })).toEqual({ other: 'is (hidden)' });
  });

  it('finds a value that is written in another way', () => {
    const mask = maskOf({ response: response('{"password":"a/b \\"c\\" ü&d"}') });
    expect(mask.address('https://a.b/?q=a%2Fb+%22c%22+%C3%BC%26d')).toBe('https://a.b/?q=(hidden)');
    expect(maskOf({ request: 'GET https://a.b/?token=a%2Fb%2Fc%2Fd' }).text('a/b/c/d')).toBe(
      HIDDEN,
    );
  });

  it('does not hide the names of placeholders or the word "Bearer" everywhere', () => {
    const mask = maskOf({
      request: 'GET https://a.b/\nAuthorization: Bearer ${token:secret}\nX-Api-Key: ${key:env}',
    });
    const text = 'Bearer is the type, the value is ${token:secret}';
    expect(mask.text(text)).toBe(text);
  });
});

describe('AgentMask and values with placeholders', () => {
  const secretText = 'a ${STAGE:env} b ${user:secret} c api _ x';

  it.each([
    ['a value that is only a placeholder', '${user:secret}'],
    ['two placeholders', '${user:secret}_${STAGE:env}'],
    ['a short part', 'api${STAGE:env}_'],
  ])('collects nothing from %s', (_name, value) => {
    for (const mask of [
      maskOf({ response: response(JSON.stringify({ token: value })) }),
      maskOf({ log: [`?token=${value}`, `token: ${value}`] }),
      new AgentMask({ steps: [] }, [value]),
    ]) {
      expect(mask.text(secretText)).toBe(secretText);
    }
  });

  it('collects the whole value and its parts', () => {
    const value = 'ek_${STAGE:env}_YWNjdF8x';
    for (const mask of [
      maskOf({ response: response(JSON.stringify({ token: value })) }),
      new AgentMask({ steps: [] }, [value]),
    ]) {
      expect(mask.text(`x ${value} y`)).toBe('x (hidden) y');
      expect(mask.text('x _YWNjdF8x y')).toBe('x (hidden) y');
      expect(mask.text(secretText)).toBe(secretText);
    }
  });

  it('finds the password of a login whose user name is a placeholder', () => {
    for (const request of [
      'GET https://a.b/\nAuthorization: Basic ${user:secret}:hunter22x',
      'GET https://${user:secret}:hunter22x@a.b/',
    ]) {
      expect(maskOf({ request }).text('it is hunter22x')).toBe('it is (hidden)');
      expect(maskOf({ request }).text(secretText)).toBe(secretText);
    }
    const mask = maskOf({ request: 'GET https://${user:secret}@a.b/' });
    expect(mask.text(secretText)).toBe(secretText);
  });
});

describe('AgentMask and numbers', () => {
  it('collects numbers of at least 6 characters', () => {
    const body = '{"otp":839201,"token":1234567,"pin":12345}';
    const mask = maskOf({ response: response(body) });
    expect(mask.json({ code: 839201, x: 'is 1234567', y: 12345 })).toEqual({
      code: HIDDEN,
      x: 'is (hidden)',
      y: 12345,
    });
    expect(maskOf({ result: { otp: 839201 } }).text('839201')).toBe(HIDDEN);
  });

  it('replaces only whole numbers', () => {
    const mask = maskOf({ response: response('{"token":104233}') });
    expect(mask.body(JSON_HEADERS, bytes('{"total":1042330,"a":5104233,"b":104233.5}'))).toBe(
      '{"total":1042330,"a":5104233,"b":104233.5}',
    );
    expect(mask.json({ total: 1042330, code: 104233 })).toEqual({ total: 1042330, code: HIDDEN });
    expect(mask.text('It is 104233. Or id-104233, or ?q=a%20104233&b')).toBe(
      'It is (hidden). Or id-(hidden), or ?q=a%20(hidden)&b',
    );
  });

  it('does not break a longer secret that has a number in it', () => {
    const mask = maskOf({ result: { pin: 104233, token: 'tok-104233-x' } });
    expect(mask.text('tok-104233-x 104233')).toBe('(hidden) (hidden)');
  });

  it('collects a long number as it is written', () => {
    const mask = maskOf({ response: response('{"token":12345678901234567890}') });
    expect(mask.text('12345678901234567890')).toBe(HIDDEN);
  });
});

describe('AgentMask and objects below a secret name', () => {
  const session = {
    userId: 104233,
    state: 'active',
    roles: ['editor'],
    note: 'a text with some spaces',
    key: 'k3y-0123456789abc',
    link: '/?token=in-an-address',
    secret: 'own-name',
  };
  const mask = maskOf({ response: response(JSON.stringify({ session })) });

  it('hides all of them at their place', () => {
    expect(mask.json({ session })).toEqual({ session: HIDDEN });
    expect(mask.body(JSON_HEADERS, bytes(JSON.stringify({ session })))).toBe(
      '{"session":"(hidden)"}',
    );
  });

  it('does not hide normal words and numbers in other places', () => {
    const text = '{"total":104233,"state":"active","role":"editor","x":"a text with some spaces"}';
    expect(mask.body(JSON_HEADERS, bytes(text))).toBe(text);
  });

  it('hides long texts and fields with a secret name everywhere', () => {
    expect(mask.text('k3y-0123456789abc, own-name, in-an-address')).toBe(
      '(hidden), (hidden), (hidden)',
    );
  });
});

describe('AgentMask and tokens in the form of a JWT', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl-_x';

  it('hides them under any name and in any text', () => {
    expect(empty.json({ access: jwt, refresh: 'a ' + jwt + '.' })).toEqual({
      access: HIDDEN,
      refresh: 'a (hidden).',
    });
    expect(empty.text('go to /x/' + jwt + '/y')).toBe('go to /x/(hidden)/y');
    expect(empty.headers([['X-Other', jwt]])).toEqual([['X-Other', HIDDEN]]);
    expect(empty.text('eyJ.a and eyJhbGci.txt')).toBe('eyJ.a and eyJhbGci.txt');
  });

  it('collects them', () => {
    const mask = maskOf({ response: response(JSON.stringify({ access: jwt })) });
    expect(mask.address('https://a.b/' + encodeURIComponent(jwt).replace('.', '%2E'))).toBe(
      'https://a.b/(hidden)',
    );
  });
});

describe('credentialsOf', () => {
  const exchange = (): string[] =>
    credentialsOf(
      {
        url: 'https://a.b/?api_key=key-in-address',
        headers: [
          ['Authorization', 'Bearer sent-token'],
          ['Accept', 'application/json'],
        ],
        body: bytes('{"password":"sent-password","user":"samuel"}'),
      },
      response('{"access_token":"abc123xyz","name":"Samuel"}', [
        ...JSON_HEADERS,
        ['Set-Cookie', 'sid=cookie-value; Path=/'],
      ]),
    );

  it('gives the credentials of a request and its answer', () => {
    expect(exchange().sort()).toEqual([
      TOKEN,
      'cookie-value',
      'key-in-address',
      'sent-password',
      'sent-token',
    ]);
  });

  it('lets the mask hide them in a run that does not have them', () => {
    const mask = new AgentMask({ steps: [step({ result: { mine: TOKEN } })] }, exchange());
    expect(mask.json({ mine: TOKEN, x: 'cookie-value' })).toEqual({ mine: HIDDEN, x: HIDDEN });
    expect(maskOf({ result: { mine: TOKEN } }).text(TOKEN)).toBe(TOKEN);
  });
});

describe('AgentMask hides by the name', () => {
  it.each([
    [
      'https://a.b/?next=https://c.d/?token=abc&x=1',
      'https://a.b/?next=https://c.d/?token=(hidden)&x=1',
    ],
    ['url=https://a.b/?token=abc', 'url=https://a.b/?token=(hidden)'],
    ['Server=db;User Id=sa;Password=abc;', 'Server=db;User Id=sa;Password=(hidden);'],
    ['a=1;token=abc;b=2', 'a=1;token=(hidden);b=2'],
    ['?token=a;b&c=1', '?token=(hidden)&c=1'],
    ["token='abc'", "token='(hidden)'"],
    ['?next=https%3A%2F%2Fc.d%2F%3Ftoken%3Dabc&x=1', '?next=(hidden)&x=1'],
    ['?data=%7B%22token%22%3A%22abc%22%7D', '?data=(hidden)'],
    ['?next=https%3A%2F%2Fc.d%2F%3Fpage%3D1', '?next=https%3A%2F%2Fc.d%2F%3Fpage%3D1'],
    ['a:\n  password: abc\n\t- token: abc\n', 'a:\n  password: (hidden)\n\t- token: (hidden)\n'],
    ['see https://sam:pw@a.b/c?d=e@f', 'see https://(hidden)@a.b/c?d=e@f'],
    ['postgres://sam:p@w@db:5432/x', 'postgres://(hidden)@db:5432/x'],
  ])('in %j', (text, hidden) => {
    expect(empty.text(text)).toBe(hidden);
    expect(empty.json(text)).toBe(hidden);
  });

  it('does not take the result of a test for a password', () => {
    const text = 'pass: 12 tests\n  PASS: all\n- pass: x';
    expect(empty.text(text)).toBe(text);
    expect(empty.text('{"pass":"abc"}')).toBe('{"pass":"(hidden)"}');
    expect(empty.address('https://a.b/?pass=abc')).toBe('https://a.b/?pass=(hidden)');
    expect(empty.body(FORM_HEADERS, bytes('user=a&pass=abc'))).toBe('user=a&pass=(hidden)');
    expect(empty.text('passwd: abc')).toBe('passwd: (hidden)');
  });

  it('hides fields in the names of properties', () => {
    expect(empty.json({ a: { 'https://a.b/?token=abc': null } })).toEqual({
      a: { 'https://a.b/?token=(hidden)': null },
    });
  });

  it('hides short values only at their own place', () => {
    const mask = maskOf({ response: response('{"password":"abcde"}') });
    expect(mask.body(JSON_HEADERS, bytes('{"password":"abcde","a":"abcde"}'))).toBe(
      '{"password":"(hidden)","a":"abcde"}',
    );
    expect(mask.text('abcde')).toBe('abcde');
  });

  it('hides numbers, lists and objects, but keeps null, true and false', () => {
    const value = {
      pwd: 12345,
      tokens: ['a', ['b']],
      credentials: { user: 'sam', deep: { x: '}"' } },
      passwordSet: true,
      token: null,
      tokenType: 'Bearer',
      id: 5,
    };
    const hidden = {
      ...value,
      pwd: HIDDEN,
      tokens: HIDDEN,
      credentials: HIDDEN,
    };
    expect(empty.json(value)).toEqual(hidden);
    expect(empty.body(JSON_HEADERS, bytes(JSON.stringify(value)))).toBe(JSON.stringify(hidden));
    const formatted = empty.body(JSON_HEADERS, bytes(JSON.stringify(value, null, 2)));
    expect(JSON.parse(formatted ?? '')).toEqual(hidden);
    expect(empty.text(JSON.stringify(JSON.stringify(value)))).toBe(
      JSON.stringify(JSON.stringify(hidden)),
    );
  });

  it('does not change other parts of a body, for example a long number', () => {
    expect(empty.body(JSON_HEADERS, bytes('{ "id": 12345678901234567890, "token": "a" }'))).toBe(
      '{ "id": 12345678901234567890, "token": "(hidden)" }',
    );
  });

  it('hides fields of forms and addresses', () => {
    expect(empty.body(FORM_HEADERS, bytes('user=sam&password=abc&x=1'))).toBe(
      'user=sam&password=(hidden)&x=1',
    );
    expect(empty.address('https://a.b/c?api_key=abc&d=e#access_token=f')).toBe(
      'https://a.b/c?api_key=(hidden)&d=e#access_token=(hidden)',
    );
    expect(empty.json({ next: 'https://a.b/?a=1&token=abc' })).toEqual({
      next: 'https://a.b/?a=1&token=(hidden)',
    });
    expect(empty.text('{"next":"/?token=abc","id":1}')).toBe('{"next":"/?token=(hidden)","id":1}');
  });

  it('hides whole headers', () => {
    expect(
      empty.headers([
        ['Authorization', 'Basic YTpi'],
        ['proxy-authorization', 'a b'],
        ['Set-Cookie', 'a=b; Path=/'],
        ['X-Api-Key', 'k'],
        ['Content-Type', 'text/plain'],
      ]),
    ).toEqual([
      ['Authorization', HIDDEN],
      ['proxy-authorization', HIDDEN],
      ['Set-Cookie', HIDDEN],
      ['X-Api-Key', HIDDEN],
      ['Content-Type', 'text/plain'],
    ]);
  });

  it('hides parts of the text of a request', () => {
    expect(
      empty.text(
        'POST https://a.b/?token=t\nAuthorization: Bearer a b\nCookie: a=1; b=2\nAccept: */*\n\n{"password":"p","a":1}',
      ),
    ).toBe(
      'POST https://a.b/?token=(hidden)\nAuthorization: (hidden)\nCookie: (hidden)\nAccept: */*\n\n{"password":"(hidden)","a":1}',
    );
  });

  it('hides a value of a text that is cut', () => {
    expect(empty.text('{"a":1,"password":"abc de')).toBe('{"a":1,"password":"(hidden)"');
    expect(empty.text('{"tokens":["abc", "de')).toBe('{"tokens":"(hidden)"');
  });
});

describe('AgentMask and big or strange data', () => {
  it('gives no body that is binary, packed or over 1 MB', () => {
    expect(empty.body([['Content-Type', 'image/png']], bytes('abc'))).toBeUndefined();
    expect(empty.body([], Uint8Array.from([0, 1, 2, 255]))).toBeUndefined();
    expect(empty.body([['Content-Encoding', 'zstd']], bytes('abc'))).toBeUndefined();
    const limit = 1024 * 1024;
    expect(empty.body(JSON_HEADERS, new Uint8Array(limit + 1).fill(97))).toBeUndefined();
    expect(empty.body(JSON_HEADERS, new Uint8Array(limit).fill(97))).toHaveLength(limit);
    expect(empty.body([], new Uint8Array())).toBe('');
  });

  it('finds the token of a body over 1 MB', () => {
    const mask = maskOf({
      response: response(JSON.stringify({ a: 'a'.repeat(1024 * 1024), token: TOKEN })),
    });
    expect(mask.text(TOKEN)).toBe(HIDDEN);
  });

  it('hides all when there are too many values to search for', () => {
    const tokens = Array.from({ length: 1001 }, (_, i) => 'token-' + String(i));
    const mask = maskOf({ result: { tokens } });
    expect(mask.text('normal text')).toBe(HIDDEN);
    expect(mask.json({ a: 1 })).toBe(HIDDEN);
  });

  it('hides a number that has a value in it', () => {
    const mask = maskOf({ result: { token: '1234567' } });
    expect(mask.json({ a: 1234567, b: 123 })).toEqual({ a: HIDDEN, b: 123 });
  });

  it('reads very deep JSON', () => {
    const deep = '['.repeat(100_000) + '{"token":"abc123xyz"}' + ']'.repeat(100_000);
    const mask = maskOf({ response: response(deep) });
    expect(mask.text(TOKEN)).toBe(HIDDEN);
    expect(mask.body(JSON_HEADERS, bytes(deep))).not.toContain(TOKEN);
  });

  it('ends for texts with many quotes, backslashes and names', () => {
    for (const part of [
      '"',
      '\\',
      '\\"',
      '"a":',
      '{"token":',
      'token=',
      '<token>',
      'a:',
      '[',
      'a=?',
      'a=%25',
      'eyJ',
      'eyJa.',
      'a.',
      'a://',
      ';',
      '- ',
    ]) {
      const text = part.repeat(50_000);
      expect(typeof empty.text(text)).toBe('string');
    }
    // Encoded many times, with a field on each level.
    const encoded = '?a='.repeat(200) + '%' + '25'.repeat(200) + '3Db';
    expect(empty.text(encoded)).toBe(encoded);
  });
});
