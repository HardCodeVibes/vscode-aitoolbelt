// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readWorkflows } from '../src/workflows/format';
import { hostsOfWorkflow } from '../src/workflows/hosts';
import { summaryOf } from '../src/workflows/summary';
import { WORKFLOW_LIMITS } from '../src/workflows/types';

const example = {
  version: 1,
  openapi: '../docs/shop-api.yaml',
  server: 'https://api.shop.example/v2',
  workflows: [
    {
      id: 'buy-product',
      title: 'Buy a product',
      description: 'Uses only the **test shop**.',
      hosts: ['https://api.shop.example'],
      steps: [
        {
          id: 'login',
          type: 'request',
          title: 'Log in',
          request: [
            'POST /login',
            'Content-Type: application/json',
            '',
            '{ "user": "${user}", "password": "${password:secret}" }',
          ],
          expectStatus: [200],
        },
        {
          id: 'checkTotal',
          type: 'script',
          language: 'python',
          script: ['def execute(ctx):', '    return {"ok": True}'],
        },
      ],
    },
  ],
};

const step = { id: 'a', type: 'request', request: 'GET /a' };
const script = { id: 'b', type: 'script', language: 'typescript', script: 'x' };
const flow = (more: object = {}) => ({ id: 'w', title: 'W', steps: [step], ...more });
const file = (more: object = {}) => ({ version: 1, workflows: [flow()], ...more });
const read = (value: unknown) => readWorkflows(JSON.stringify(value));
const problem = (value: unknown) => {
  const result = read(value);
  return result.ok ? undefined : result.problem;
};
const times = <T>(count: number, make: (index: number) => T) =>
  Array.from({ length: count }, (_, i) => make(i));

describe('readWorkflows', () => {
  it('reads the example of the spec and joins the lines', () => {
    const result = read(example);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const [login, check] = result.file.workflows[0]?.steps ?? [];
    expect(login).toMatchObject({
      request:
        'POST /login\nContent-Type: application/json\n\n{ "user": "${user}", "password": "${password:secret}" }',
    });
    expect(check).toMatchObject({ script: 'def execute(ctx):\n    return {"ok": True}' });
    expect(result.raw).toEqual(example);
  });

  it('reads one text like a list of lines', () => {
    const one = read(
      file({ workflows: [flow({ steps: [{ ...step, request: 'GET /a\r\nA: 1' }] })] }),
    );
    const list = read(
      file({ workflows: [flow({ steps: [{ ...step, request: ['GET /a', 'A: 1'] }] })] }),
    );
    expect(one.ok && one.file).toEqual(list.ok && list.file);
  });

  it('reads the fixture with the four steps of the mockup', () => {
    const result = readWorkflows(readFileSync('test/fixtures/api/shop-3.1.http-workflows', 'utf8'));
    expect(result.ok && result.file.workflows[0]?.steps.map((s) => s.id)).toEqual([
      'login',
      'createCart',
      'pickProduct',
      'checkTotal',
    ]);
  });

  it('reads an empty text and missing lists as empty', () => {
    expect(readWorkflows('')).toMatchObject({ ok: true, file: { version: 1, workflows: [] } });
    expect(read({ version: 1 })).toMatchObject({ ok: true, file: { workflows: [] } });
    const result = read(file({ workflows: [{ id: 'w', title: 'W' }] }));
    expect(result.ok && result.file.workflows[0]?.steps).toEqual([]);
  });

  const withFlow = (more: object) => file({ workflows: [flow(more)] });
  const withStep = (more: object) => withFlow({ steps: [{ ...step, ...more }] });
  const withScript = (more: object) => withFlow({ steps: [{ ...script, ...more }] });
  const withField = (more: object) => withFlow({ fields: [{ name: 'f', type: 'text', ...more }] });
  const s = 'workflows[0].steps[0]';

  it.each<[string, unknown, string]>([
    ['another version', file({ version: 2 }), 'version'],
    ['no version', { workflows: [] }, 'version'],
    ['a server that is no address', file({ server: '/v2' }), 'server'],
    ['two workflows with one id', file({ workflows: [flow(), flow()] }), 'workflows[1].id'],
    ['a capital in a workflow id', withFlow({ id: 'Buy' }), 'workflows[0].id'],
    ['a space in a workflow id', withFlow({ id: 'a b' }), 'workflows[0].id'],
    ['an empty title', withFlow({ title: ' ' }), 'workflows[0].title'],
    ['a step id with a digit first', withStep({ id: '1a' }), `${s}.id`],
    ['a step id with a dash', withStep({ id: 'a-b' }), `${s}.id`],
    ['two steps with one id', withFlow({ steps: [step, step] }), 'workflows[0].steps[1].id'],
    ['an unknown type', withStep({ type: 'sleep' }), `${s}.type`],
    ['an unknown language', withScript({ language: 'ruby' }), `${s}.language`],
    ['a request that is no text', withStep({ request: [1] }), `${s}.request`],
    [
      'a secret with a default',
      withField({ type: 'secret', default: 'x' }),
      'workflows[0].fields[0].default',
    ],
    ['an unknown field type', withField({ type: 'script' }), 'workflows[0].fields[0].type'],
    ['expectStatus 99', withStep({ expectStatus: [99] }), `${s}.expectStatus`],
    ['expectStatus 600', withStep({ expectStatus: [200, 600] }), `${s}.expectStatus`],
    ['expectStatus 200.5', withStep({ expectStatus: [200.5] }), `${s}.expectStatus`],
    ['timeoutMs 0', withStep({ timeoutMs: 0 }), `${s}.timeoutMs`],
    ['timeoutMs too high', withStep({ timeoutMs: 300_001 }), `${s}.timeoutMs`],
    ['a host with a path', withFlow({ hosts: ['https://a.b/x'] }), 'workflows[0].hosts[0]'],
    ['a host without a scheme', withFlow({ hosts: ['a.b'] }), 'workflows[0].hosts[0]'],
    ['101 workflows', file({ workflows: times(101, (i) => flow({ id: `w${i}` })) }), 'workflows'],
    [
      '101 steps',
      withFlow({ steps: times(101, (i) => ({ ...step, id: `s${i}` })) }),
      'workflows[0].steps',
    ],
    [
      'a too big request',
      withStep({ request: 'x'.repeat(WORKFLOW_LIMITS.textBytes + 1) }),
      `${s}.request`,
    ],
    [
      'a too big script',
      withScript({ script: 'ä'.repeat(WORKFLOW_LIMITS.textBytes / 2 + 1) }),
      `${s}.script`,
    ],
  ])('refuses %s', (_name, value, path) => {
    expect(problem(value)?.path).toBe(path);
  });

  it.each([
    'https://api.shop.example/v2',
    'https://${host}',
    'https://${HOST:dotenv}',
    'https://${HOST:dotenv}:${PORT:env}/${version}',
    'https://${tenant:secret}.shop.example/v2',
    '${BASE_URL:dotenv}/v2',
    "${BASE_URL:env:'https://api.shop.example'}",
    '${BASE_URL:dotenv}',
  ])('takes the server %s as it is written', (server) => {
    const result = read(file({ server }));
    expect(result.ok && result.file.server).toBe(server);
  });

  it.each([
    ['ftp://api.shop.example', 'not an http'],
    ['ftp://${HOST:dotenv}', 'not an http'],
    ['/${version}', 'not an http'],
    ['api.shop.example/${version}', 'not an http'],
    ['https://${HOST:dotenv', 'not closed'],
    ['https://${HOST:unknown}', 'unknown'],
    ['https://${}', 'name'],
    ["https://${HOST:dotenv:'a.b'}", 'argument'],
    ["https://${HOST:script:'./host.ts'}", '"script"'],
    ['https://${HOST:path}', '"path"'],
    ["https://${HOST:file:'./host.txt'}", '"file"'],
    ["https://${HOST:upload:'./host.txt'}", 'cannot have a placeholder of the type "upload"'],
    ['https://${steps.login.body.host}', '"steps.login.body.host"'],
    ['https://${HOST:dotenv}/${HOST:secret}', '"HOST"'],
  ])('refuses the server %s', (server, message) => {
    const found = problem(file({ server }));
    expect(found?.path).toBe('server');
    expect(found?.message.toLowerCase()).toContain(message.toLowerCase());
  });

  it('takes a field of the type "upload" with a path', () => {
    const field = { name: 'p', type: 'upload', default: './a.png' };
    const result = read(withFlow({ fields: [field] }));
    expect(result.ok && result.file.workflows[0]?.fields).toEqual([field]);
  });

  it('gives a server with a placeholder that the hosts and the summary can use', () => {
    const result = read(file({ server: 'https://${HOST:dotenv}' }));
    const workflow = result.ok ? result.file.workflows[0] : undefined;
    if (!result.ok || !workflow) {
      throw new Error('The file is broken.');
    }
    expect(hostsOfWorkflow(workflow, result.file.server)).toEqual({ hosts: [], open: ['a'] });
    expect(summaryOf(workflow, result.file.server)).toMatchObject({
      hosts: [],
      open: ['a'],
      environment: ['HOST'],
    });
  });

  it('allows the limits', () => {
    expect(
      problem(withStep({ timeoutMs: 300_000, request: 'x'.repeat(WORKFLOW_LIMITS.textBytes) })),
    ).toBeUndefined();
    expect(problem(file({ workflows: times(100, (i) => flow({ id: `w${i}` })) }))).toBeUndefined();
  });

  it('refuses a file above 5 MB', () => {
    const result = readWorkflows(' '.repeat(WORKFLOW_LIMITS.fileBytes) + '{}');
    expect(!result.ok && result.problem.message).toContain('5 MB');
  });

  it.each<[string, number]>([
    ['{\n  "version": 1,\n}', 3],
    ['{\n  "version": }', 2],
    ['{\n  "version": tru\n}', 2],
    ['{\n  "a": "x\n}', 2],
    ['{\n  "version": 1\n', 3],
  ])('gives the line of broken JSON %j', (text, line) => {
    const result = readWorkflows(text);
    expect(!result.ok && result.problem.line).toBe(line);
  });

  it('refuses a file that a write would change', () => {
    const result = readWorkflows('{"version": 1,\n"x": 1, "x": 2}');
    expect(!result.ok && result.problem.line).toBe(2);
  });
});
