// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { type ApiResponse, MAX_SHOWN_BYTES } from '../src/api/types';
import { wholeText } from '../src/api/responseView';
import { maskedRun } from '../src/workflows/agent/maskedRun';
import type { StepRun, WorkflowRun } from '../src/workflows/runData';
import { formRequest } from '../src/workflows/shownForm';

const TOKEN = 'q8ZtR4mLw2';

const step = (more: Partial<StepRun>): StepRun => ({
  id: 'one',
  state: 'passed',
  at: 1,
  durationMs: 2,
  debug: [],
  log: [],
  ...more,
});

const response = (
  body: Uint8Array,
  contentType: string,
  more: Partial<ApiResponse> = {},
): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', contentType]],
  body,
  durationMs: 3,
  url: 'https://a.test/',
  redirects: 0,
  ...more,
});

const runOf = (steps: StepRun[], more: Partial<WorkflowRun> = {}): Omit<WorkflowRun, 'id'> => ({
  at: 1,
  durationMs: 9,
  workflow: {
    id: 'w',
    title: 'W',
    steps: steps.map(({ id }) => ({ id, type: 'request', request: 'GET https://a.test/' })),
  },
  state: 'passed',
  steps,
  ...more,
});

const bodyOf = ({ steps }: Omit<WorkflowRun, 'id'>): string | undefined => {
  const answer = steps[0]?.response;
  return answer && wholeText(answer.headers, answer.body);
};

describe('maskedRun', () => {
  it('keeps everything of a run without a credential', () => {
    const run = runOf(
      [
        step({
          request: 'GET https://a.test/',
          response: response(Buffer.from('{"id":1}'), 'application/json'),
          result: [1, null, 'x'],
          requests: [{ method: 'GET', url: 'https://a.test/', status: 200, durationMs: 1 }],
          debug: [{ name: '__proto__', value: { a: true } }],
          log: ['one', '', 'two'],
          error: { message: 'No', line: 3 },
        }),
        step({ id: 'two', state: 'skipped' }),
      ],
      { server: 'https://a.test', upTo: 'two', agent: 'pi' },
    );
    const copy = maskedRun(run, []);
    expect(copy.steps[0]?.debug).toEqual([{ name: '__proto__', value: { a: true } }]);
    expect(Buffer.from(copy.steps[0]?.response?.body ?? []).toString()).toBe('{"id":1}');
    expect(JSON.parse(JSON.stringify(copy))).toEqual({
      ...(JSON.parse(JSON.stringify(run)) as object),
      steps: JSON.parse(JSON.stringify(copy.steps)) as unknown,
    });
    expect(copy.steps).toMatchObject([
      { ...run.steps[0], response: { status: 200, url: 'https://a.test/' } },
      run.steps[1],
    ]);
  });

  it('hides a credential in all texts of the workflow and the response', () => {
    const run = runOf(
      [
        step({
          response: response(Buffer.from(`<p>${TOKEN}</p>`), 'text/html', {
            statusText: TOKEN,
            url: `https://a.test/${TOKEN}`,
            headers: [
              ['Content-Type', 'text/html'],
              ['X-Next', TOKEN],
              [`X-${TOKEN}`, '1'],
              ['Set-Cookie', 'a=b'],
            ],
          }),
        }),
      ],
      {
        server: `https://a.test/${TOKEN}`,
        workflow: {
          id: 'w',
          title: `W ${TOKEN}`,
          description: TOKEN,
          hosts: [`https://${TOKEN}.test`],
          fields: [
            { name: 'password', type: 'text', default: 'abc', description: TOKEN },
            { name: 'user', type: 'text', default: TOKEN },
          ],
          steps: [
            {
              id: 'one',
              type: 'request',
              title: TOKEN,
              description: TOKEN,
              request: `GET https://a.test/${TOKEN}`,
              expectStatus: [200],
              timeoutMs: 1000,
              continueOnError: true,
            },
            { id: 's', type: 'script', language: 'python', script: `x = "${TOKEN}"` },
          ],
        },
      },
    );
    const copy = maskedRun(run, [TOKEN]);
    expect(JSON.stringify(copy)).not.toContain(TOKEN);
    expect(bodyOf(copy)).toBe('<p>(hidden)</p>');
    expect(copy.steps[0]?.response?.headers).toEqual([
      ['Content-Type', 'text/html'],
      ['X-Next', '(hidden)'],
      ['X-(hidden)', '1'],
      ['Set-Cookie', '(hidden)'],
    ]);
    expect(copy.workflow).toMatchObject({
      id: 'w',
      fields: [
        { name: 'password', type: 'text', default: '(hidden)' },
        { name: 'user', default: '(hidden)' },
      ],
      steps: [
        { id: 'one', type: 'request', expectStatus: [200], timeoutMs: 1000, continueOnError: true },
        { id: 's', type: 'script', language: 'python', script: 'x = "(hidden)"' },
      ],
    });
  });

  it('hides a short value of debug data by its name', () => {
    const copy = maskedRun(runOf([step({ debug: [{ name: 'token', value: 'abc' }] })]), []);
    expect(copy.steps[0]?.debug).toEqual([{ name: 'token', value: '(hidden)' }]);
  });

  it('finds a credential in a body with another charset, and keeps its text', () => {
    const text = `{"token":"${TOKEN}","name":"Grüße"}`;
    for (const [body, type] of [
      [Buffer.from(text, 'latin1'), 'application/json; charset=ISO-8859-1'],
      [Buffer.from('\u{feff}' + text, 'utf16le'), 'application/json; charset="utf-16"'],
    ] as const) {
      const copy = maskedRun(runOf([step({ response: response(body, type) })]), []);
      expect(bodyOf(copy)).toBe('{"token":"(hidden)","name":"Grüße"}');
    }
  });

  it('leaves out a body that cannot be searched, and says its type and size', () => {
    for (const [body, type, size] of [
      [Buffer.concat([Uint8Array.of(0), Buffer.from(TOKEN)]), 'application/pdf', '11'],
      [Buffer.alloc(1024 * 1024 + 1, 'a'), 'text/plain', '1048577'],
    ] as const) {
      const source = runOf([step({ response: response(body, type), log: ['one'] })]);
      const [copy] = maskedRun(source, [TOKEN]).steps;
      expect(copy?.response?.body).toHaveLength(0);
      expect(copy?.log[0]).toBe('one');
      expect(copy?.log[1]).toContain(`${type}, ${size} bytes`);
      expect(source.steps[0]?.log).toEqual(['one']);
    }
    const [empty] = maskedRun(
      runOf([step({ response: response(new Uint8Array(), 'image/png') })]),
      [],
    ).steps;
    expect(empty?.log).toEqual([]);
  });

  it('shows only states and times when there are too many credentials', () => {
    const many = Array.from({ length: 1001 }, (_, index) => `credential-${String(index)}`);
    const source = runOf([step({ log: ['a'], debug: [{ name: 'n', value: 'v' }], result: 'r' })]);
    expect(maskedRun(source, many)).toMatchObject({
      state: 'passed',
      workflow: { id: 'w', steps: [{ id: 'one', type: 'request', request: '(hidden)' }] },
      steps: [
        {
          id: 'one',
          durationMs: 2,
          log: ['(hidden)'],
          debug: [{ name: '(hidden)', value: '(hidden)' }],
          result: '(hidden)',
        },
      ],
    });
  });
});

describe('maskedRun of a form', () => {
  type Form = NonNullable<StepRun['form']>;
  const HEAD = 'POST https://a.b';
  /** Like the runner: "request" is the text of the parts. */
  const formStep = (parts: Form['parts'], more: Partial<StepRun> = {}): StepRun => {
    const form = { head: HEAD, parts };
    return step({ request: formRequest(form), form, ...more });
  };
  const requestOf = (...parts: Form['parts']): string | undefined =>
    maskedRun(runOf([formStep(parts)]), []).steps[0]?.request;
  const PASSWORD = 'my secret words & more#1';
  const login = { name: 'password', value: PASSWORD };

  it.each([
    'my secret words',
    'a&b#c',
    'one\ntwo',
    'x;type=text/plain',
    'hunter2',
    'abc',
    '',
    '${pw:secret} and more',
  ])('hides the typed password %j', (value) => {
    const run = runOf([
      formStep([
        { name: 'password', value },
        { name: 't', value: 'x' },
      ]),
    ]);
    const [masked] = maskedRun(run, []).steps;
    expect(masked?.request).toBe('POST https://a.b\n\npassword=(hidden)\nt=x');
    expect(masked).not.toHaveProperty('form');
  });

  it.each(['Password', 'api_key', 'user password', 'login[password]', 'X-Auth-Token'])(
    'hides the value of a part with the name %j',
    (name) => {
      expect(requestOf({ name, value: 'two words' })).toBe(`${HEAD}\n\n${name}=(hidden)`);
    },
  );

  it('keeps types, files and normal values', () => {
    const parts = [
      { name: 'title', value: 'My cat & me #1' },
      { name: 'photo', type: 'image/png', value: '[file cat.png, 1.2 MB]' },
      { name: 'token', type: 'text/plain', value: 'two words' },
    ];
    expect(requestOf(...parts)).toBe(
      `${HEAD}\n\ntitle=My cat & me #1\nphoto=[file cat.png, 1.2 MB];type=image/png\ntoken=(hidden);type=text/plain`,
    );
  });

  it('hides a secret field in the JSON of a part, also when the JSON is cut', () => {
    const meta = { name: 'meta', type: 'application/json' };
    expect(requestOf({ ...meta, value: '{"id":1,"password":"my secret words"}' })).toBe(
      `${HEAD}\n\nmeta={"id":1,"password":"(hidden)"};type=application/json`,
    );
    expect(requestOf({ ...meta, value: '{"id":1,"password":"my secret wo' })).toBe(
      `${HEAD}\n\nmeta={"id":1,"password":"(hidden)";type=application/json`,
    );
  });

  it('hides a credential in the name of a part and in the head', () => {
    const jwt = 'eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl';
    const form = {
      head: `${HEAD}/?token=${TOKEN}\nX-Mine: ${jwt}`,
      parts: [{ name: jwt, value: `is ${TOKEN}` }],
    };
    const [masked] = maskedRun(runOf([step({ request: formRequest(form), form })]), []).steps;
    expect(masked?.request).toBe(
      `${HEAD}/?token=(hidden)\nX-Mine: (hidden)\n\n(hidden)=is (hidden)`,
    );
  });

  it.each(['', '"'])('hides an encoded address with a token after %j', (start) => {
    const value = `${start}https%3A%2F%2Fx.y%2F%3Ftoken%3Dabcdef123456`;
    const run = runOf([
      formStep([{ name: 'next', value }], { log: ['it is abcdef123456'] }),
      step({ id: 'two', result: { mine: 'abcdef123456' } }),
    ]);
    const masked = maskedRun(run, []);
    const [one, two] = masked.steps;
    expect(one?.log).toEqual(['it is (hidden)']);
    expect(two?.result).toEqual({ mine: '(hidden)' });
    expect(one?.request).toContain(`${HEAD}\n\nnext=${start}`);
    expect(one?.request).toContain('(hidden)');
    expect(JSON.stringify(masked)).not.toContain('abcdef123456');
  });

  it.each([
    // The value is known, so only the token is replaced.
    ['https%3A%2F%2Fx.y%2F%3Ftoken%3Dabcdef123456', 'https%3A%2F%2Fx.y%2F%3Ftoken%3D(hidden)'],
    // Too short to search for it.
    ['https%3A%2F%2Fx.y%2F%3Ftoken%3Dabc', '(hidden)'],
    ['https%3A%2F%2Fsam%3Apw%40x.y%2F', '(hidden)'],
    ['c.d%252F%253Ftoken%253Dabc', '(hidden)'],
  ])('hides the secret of the encoded address %j', (value, shown) => {
    expect(requestOf({ name: 'next', value })).toBe(`${HEAD}\n\nnext=${shown}`);
  });

  it.each([
    'https://x.y/?page=2&q=a%20b',
    'https%3A%2F%2Fx.y%2F%3Fpage%3D2',
    '"https://x.y/a b"',
    'x=1',
    '',
    'one\ntwo=2',
  ])('keeps the normal value %j', (value) => {
    expect(requestOf({ name: 'next', value })).toBe(`${HEAD}\n\nnext=${value}`);
  });

  it('hides a header in the value of a part', () => {
    expect(requestOf({ name: 'note', value: 'X-Api-Key: two words' })).toBe(
      `${HEAD}\n\nnote=X-Api-Key: (hidden)`,
    );
  });

  it('hides the password also in the answer, a result, a log line and a later request', () => {
    const run = runOf([
      formStep([login], {
        response: response(
          Buffer.from(JSON.stringify({ echo: `got ${PASSWORD}`, id: 1 })),
          'application/json',
        ),
      }),
      step({
        id: 'two',
        result: { mine: PASSWORD, text: `password=${PASSWORD}` },
        debug: [{ name: 'seen', value: PASSWORD }],
        log: ['start', `password=${PASSWORD}`, `it is ${PASSWORD}`],
        error: { message: `password: no. password=${PASSWORD}` },
      }),
      step({ id: 'three', request: `POST https://a.b\n\npassword=${PASSWORD}` }),
      step({ id: 'four', request: `GET https://a.b/?q=${encodeURIComponent(PASSWORD)}` }),
      { ...formStep([{ name: 'note', value: `is ${PASSWORD}` }]), id: 'five' },
    ]);
    const masked = maskedRun(run, []);
    expect(bodyOf(masked)).toBe('{"echo":"got (hidden)","id":1}');
    const [, two, three, four, five] = masked.steps;
    expect(two?.result).toEqual({ mine: '(hidden)', text: 'password=(hidden)' });
    expect(two?.debug).toEqual([{ name: 'seen', value: '(hidden)' }]);
    expect(two?.log).toEqual(['start', 'password=(hidden)', 'it is (hidden)']);
    expect(three?.request).toBe('POST https://a.b\n\npassword=(hidden)');
    expect(four?.request).toBe('GET https://a.b/?q=(hidden)');
    expect(five?.request).toBe(`${HEAD}\n\nnote=is (hidden)`);
    expect(JSON.stringify(masked)).not.toMatch(/secret words|more#1/);
  });

  it('hides a password with several lines in JSON and in a text', () => {
    const value = 'first line\nsecond line';
    const run = runOf([
      formStep([{ name: 'password', value }], {
        response: response(Buffer.from(JSON.stringify({ echo: value })), 'application/json'),
        result: { text: 'password=' + value },
      }),
    ]);
    const masked = maskedRun(run, []);
    expect(bodyOf(masked)).toBe('{"echo":"(hidden)"}');
    expect(masked.steps[0]?.result).toEqual({ text: 'password=(hidden)' });
  });

  it('still hides other fields when the password is a normal word or a number', () => {
    for (const value of ['password', '123456']) {
      const result = { password: 'other words', count: 123456, id: 7 };
      const masked = maskedRun(runOf([formStep([{ name: 'pwd', value }], { result })]), []);
      expect(JSON.stringify(masked.steps)).not.toContain('other words');
      expect(masked.steps[0]?.result).toMatchObject({ id: 7 });
    }
  });

  it('keeps the head of a request with an empty form', () => {
    const request = `${HEAD}\nContent-Type: multipart/form-data`;
    expect(maskedRun(runOf([step({ request })]), []).steps[0]?.request).toBe(request);
  });

  it('hides a short password only at its place', () => {
    const run = runOf([formStep([{ name: 'pin', value: '1 2' }], { log: ['step 1 2 3'] })]);
    const [masked] = maskedRun(run, []).steps;
    expect(masked?.request).toBe(`${HEAD}\n\npin=(hidden)`);
    expect(masked?.log).toEqual(['step 1 2 3']);
  });

  it('hides a cut value, and cuts the text like the runner', () => {
    const big = 'a b '.repeat(MAX_SHOWN_BYTES / 4);
    expect(requestOf({ name: 'password', value: big })).toBe(`${HEAD}\n\npassword=(hidden)`);
    const normal = [{ name: 't', value: big }];
    expect(requestOf(...normal)).toBe(formRequest({ head: HEAD, parts: normal }));
    expect(requestOf(...normal)).toHaveLength(MAX_SHOWN_BYTES);
  });
});
