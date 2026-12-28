// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import type { ApiResponse } from '../src/api/types';
import { wholeText } from '../src/api/responseView';
import { maskedRun } from '../src/workflows/agent/maskedRun';
import type { StepRun, WorkflowRun } from '../src/workflows/runData';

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
