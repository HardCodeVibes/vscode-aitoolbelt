// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// The text of vscode_get_workflow_documentation: agents write workflows with it, so its examples run
// here in the real engines and against a real server, and it must name each type, member and limit.

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { sendRequest } from '../src/api/send';
import { MAX_REDIRECTS } from '../src/api/types';
import { MAX_BODY_BYTES } from '../src/bridge/protocol';
import {
  MAX_BODY_BYTES as MAX_UPLOAD_BYTES,
  UploadError,
  type UploadFile,
} from '../src/prompts/resolver';
import {
  DENY_PAUSE_MS,
  MAX_RUN_REQUESTS_PER_HOUR,
  RUN_REQUEST_WAIT_MS,
} from '../src/workflows/agent/runRequestStore';
import { PART_LENGTH } from '../src/workflows/agent/runText';
import {
  MAX_OPEN_SUGGESTIONS,
  MAX_SUGGESTION_ROUNDS,
  SUGGESTION_MAX_AGE_MS,
} from '../src/workflows/agent/suggestionStore';
import {
  MAX_RUN_REASON_LENGTH,
  MAX_RUN_VALUE_LENGTH,
  MAX_SUGGESTION_MESSAGE_LENGTH,
  parseGetRunArgs,
  parseRunWorkflowArgs,
} from '../src/workflows/agent/toolArgs';
import {
  GET_API_ENDPOINTS_TOOL,
  GET_WORKFLOW_DOCUMENTATION_TOOL,
  GET_WORKFLOW_RUN_TOOL,
  GET_WORKFLOWS_TOOL,
  RUN_WORKFLOW_TOOL,
  SUBMIT_WORKFLOW_TOOL,
} from '../src/workflows/agent/tools';
import { runScript } from '../src/workflows/engine/client';
import { readWorkflows } from '../src/workflows/format';
import { runWorkflow } from '../src/workflows/runner';
import { RUN_LIMITS } from '../src/workflows/runTypes';
import {
  type Json,
  SCRIPT_LIMITS,
  type ScriptLanguage,
  type Workflow,
  WORKFLOW_FIELD_TYPES,
  WORKFLOW_LIMITS,
  type WorkflowFieldType,
  type WorkflowFile,
} from '../src/workflows/types';
import { fieldsOfWorkflow } from '../src/workflows/workflowFields';
import { python, ROOT, typescript, useScriptWorker } from './helpers/scriptWorker';

const doc = readFileSync(
  path.join(ROOT, 'src', 'workflows', 'agent', 'workflowDocumentation.md'),
  'utf8',
);
/** Without the line breaks of the text, for whole sentences. */
const sentences = doc.replace(/\s+/g, ' ');
const SHOP = 'https://api.shop.example';
const VALUES = { user: 'tester', password: 'p"ss-1', search: 'a b', message: 'Hi "you"' };
const SIGNING_KEY = 'signing-key-1';
const TOKEN = 'token-1';

const worker = useScriptWorker();

const blocks = [...doc.matchAll(/^```(\w*)\n([^]*?)^```$/gm)].map(
  ([, language = '', code = '']) => ({
    language,
    code,
  }),
);
const jsonBlocks = blocks
  .filter(({ language }) => language === 'json')
  .map(({ code }) => JSON.parse(code) as Record<string, Json>);
const examples = jsonBlocks.filter((data) => data['version'] === 1);
const callOf = (key: string): Record<string, Json> =>
  jsonBlocks.find((data) => key in data && !('version' in data)) ?? {};

let server: http.Server;
let origin = '';
let seen: string[] = [];
let bodies: string[] = [];
const events = new Map<string, string>();

/** The shop of the examples. It answers with 400 to everything that is not exactly right. */
function answer(request: http.IncomingMessage, body: string): [number, unknown] {
  const { method = '', url = '', headers } = request;
  const isLoggedIn = headers.authorization === 'Bearer ' + TOKEN;
  switch (method + ' ' + url) {
    case 'POST /v2/login': {
      const { user, password } = JSON.parse(body) as Record<string, string>;
      const isRight = user === VALUES.user && password === VALUES.password;
      return isRight ? [200, { token: TOKEN }] : [400, {}];
    }
    case 'GET /v2/products':
    case 'GET /v2/products?limit=20':
      return [200, { items: [{ id: 'p1' }, { id: 'p2', price: 4.5, inStock: true }] }];
    case 'GET /v2/products?q=a%20b':
      return isLoggedIn ? [200, { items: [{ id: 'p1' }, { id: 'p2' }] }] : [400, {}];
    case 'POST /v2/orders': {
      const { productId, price } = JSON.parse(body) as Record<string, unknown>;
      return isLoggedIn && productId === 'p2' && price === 4.5 ? [201, { id: 'o1' }] : [400, {}];
    }
    case 'POST /v2/events': {
      const { id, message } = JSON.parse(body) as { id: string; message: string };
      const signature = createHmac('sha256', SIGNING_KEY).update(body).digest('hex');
      if (headers['x-signature'] !== signature || message !== VALUES.message) {
        return [400, {}];
      }
      events.set('/v2/events/' + id, message);
      return [201, { id }];
    }
    case 'GET /v2/profile': {
      const login = Buffer.from(VALUES.user + ':' + VALUES.password).toString('base64');
      return [headers.authorization === 'Basic ' + login ? 200 : 400, {}];
    }
    default:
      return events.has(url) ? [200, { message: events.get(url) }] : [404, {}];
  }
}

/** Answers for the rules about redirects and types of bodies. */
const SPECIAL: Record<string, () => [number, http.OutgoingHttpHeaders, (string | Buffer)?]> = {
  '/v2/old': () => [302, { Location: '/v2/products', 'X-Old': 'yes' }],
  '/v2/away': () => [302, { Location: origin.replace('127.0.0.1', 'localhost') + '/v2/products' }],
  '/v2/loop': () => [302, { Location: '/v2/loop' }],
  '/v2/text': () => [200, { 'Content-Type': 'text/plain' }, '{"a": 1}'],
  '/v2/empty': () => [204, {}],
  '/v2/image': () => [200, { 'Content-Type': 'image/png' }, Buffer.from([0x89, 0x50, 0, 1])],
};

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      seen.push(String(request.method) + ' ' + String(request.url));
      const body = Buffer.concat(chunks).toString();
      bodies.push(body);
      const special = SPECIAL[String(request.url)]?.();
      if (special) {
        response.writeHead(special[0], special[1]);
        response.end(special[2]);
        return;
      }
      const [status, data] = answer(request, body);
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(data));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + String((server.address() as AddressInfo).port);
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  seen = [];
  bodies = [];
  events.clear();
});

/** Reads a file like the extension, with the test server as the shop. */
function readExample(file: object): WorkflowFile {
  const read = readWorkflows(JSON.stringify(file).replaceAll(SHOP, origin));
  if (!read.ok) {
    throw new Error(read.problem.message + ' ' + (read.problem.path ?? ''));
  }
  return read.file;
}

async function run(
  { server: address, workflows: [workflow] }: WorkflowFile,
  values: Record<string, string> = {},
  uploads: ReadonlyMap<string, UploadFile> = new Map(),
) {
  if (!workflow) {
    throw new Error('The file has no workflow.');
  }
  const fields = fieldsOfWorkflow(workflow, address);
  expect(fields.problems).toEqual([]);
  return runWorkflow(
    {
      send: sendRequest,
      runScript: (...args) => runScript(worker.file, ...args),
      agree: () => Promise.resolve(true),
      progress: () => undefined,
      now: Date.now,
    },
    {
      workflow,
      ...(address === undefined ? {} : { server: address }),
      hosts: workflow.hosts ?? [],
      values: { ...VALUES, signingKey: SIGNING_KEY, ...values },
      uploads,
      fields,
      signal: new AbortController().signal,
    },
  );
}

const withSteps = (...steps: object[]): WorkflowFile =>
  readExample({
    version: 1,
    server: SHOP + '/v2',
    workflows: [{ id: 'w', title: 'W', hosts: [SHOP], steps }],
  });
const requestStep = (request: string | string[], more: object = {}) => ({
  id: 'a',
  type: 'request',
  request,
  ...more,
});

/** What the server gets as body for this request with the value of "m". */
async function sentBody(type: string | undefined, body: string, m: string): Promise<string> {
  const head = ['POST /any', ...(type === undefined ? [] : ['Content-Type: ' + type])];
  const step = requestStep([...head, '', body], { expectStatus: [404] });
  expect((await run(withSteps(step), { m })).state).toBe('passed');
  return bodies.at(-1) ?? '';
}

/** A script behind the login of the first example. */
const withScript = (language: ScriptLanguage, script: string): WorkflowFile =>
  readExample({
    version: 1,
    server: SHOP + '/v2',
    workflows: [
      {
        id: 'w',
        title: 'W',
        hosts: [SHOP],
        fields: [
          { name: 'search', type: 'text' },
          { name: 'user', type: 'text' },
          { name: 'password', type: 'secret' },
        ],
        steps: [
          (examples[0]?.['workflows'] as unknown as Workflow[])[0]?.steps[0],
          { id: 'script', type: 'script', language, script },
        ],
      },
    ],
  });

describe('the examples', () => {
  it('are two full files, one per language, that the extension reads', () => {
    const languages = examples.map((file) =>
      readExample(file).workflows.flatMap(({ steps }) =>
        steps.flatMap((step) => (step.type === 'script' ? [step.language] : [])),
      ),
    );
    expect(languages).toEqual([['typescript'], ['python']]);
  });

  it('the TypeScript example runs', async () => {
    const result = await run(readExample(examples[0] ?? {}));
    expect(result.steps.map(({ error }) => error)).toEqual([undefined, undefined, undefined]);
    expect(result.state).toBe('passed');
    expect(seen).toEqual(['POST /v2/login', 'GET /v2/products?limit=20', 'POST /v2/orders']);
  });

  it('the Python example runs, and its signature is right', async () => {
    const result = await run(readExample(examples[1] ?? {}));
    expect(result.steps.map(({ error }) => error)).toEqual([undefined, undefined]);
    expect(result.state).toBe('passed');
    expect([...events.values()]).toEqual([VALUES.message]);
  });

  const scripts = blocks.filter(({ language }) => ['typescript', 'python'].includes(language));

  it('has a script in both languages, and no code that is never run', () => {
    expect(scripts.map(({ language }) => language)).toEqual(['typescript', 'python']);
    expect(blocks.length).toBe(jsonBlocks.length + scripts.length);
    for (const { code } of scripts) {
      expect(code).toContain('execute(ctx');
    }
  });

  it.each(scripts)('the $language script runs', async ({ language, code }) => {
    const result = await run(withScript(language as ScriptLanguage, code));
    expect(result.steps[1]).toMatchObject({
      state: 'passed',
      result: { ids: ['p1', 'p2'] },
      debug: [{ name: 'count', value: 2 }],
    });
  });

  it('the calls of the tools fit to the examples', async () => {
    const { path: file, workflow } = callOf('workflow');
    expect(file).toMatch(/^\/workspace\/\.aitools\/.+\.http-workflows$/);
    const result = await run(readExample({ version: 1, workflows: [workflow ?? null] }));
    expect(result.state).toBe('passed');

    const { id, values, reason } = callOf('reason');
    expect(reason).toEqual(expect.any(String));
    const known = readExample(examples[0] ?? {}).workflows.find((item) => item.id === id);
    const types = Object.keys(values as object).map(
      (name) => known?.fields?.find((field) => field.name === name)?.type,
    );
    expect(types).toEqual(['text']);
  });
});

describe('the rules', () => {
  it('a value in an address is percent-encoded, but not a whole address at the start', async () => {
    expect(sentences).toContain('a value is percent-encoded, also `/` and `?`');
    expect(sentences).toContain('Only a placeholder at the very start can be a whole address');
    const any = { expectStatus: [404] };
    await run(withSteps(requestStep('GET /${next}?q=${q}', any)), {
      next: 'items?page=2',
      q: 'a%20b',
    });
    await run(withSteps(requestStep('GET ${base}/items/${next}', any)), {
      base: origin + '/v2',
      next: 'a/b',
    });
    await run(withSteps(requestStep('GET ${base}', any)), { base: origin + '/v2/items?page=2' });
    expect(seen).toEqual([
      'GET /v2/items%3Fpage%3D2?q=a%2520b',
      'GET /v2/items/a%2Fb',
      'GET /v2/items?page=2',
    ]);
  });

  it('the Content-Type decides how a value is written into a body', async () => {
    expect(sentences).toContain('always write this header');
    const text = 'Hi "you" & me';
    const quoted = '{"m":"${m}"}';
    expect(sentences).toContain('With a JSON type, a value between quotes is escaped');
    expect(JSON.parse(await sentBody('application/json', quoted, text))).toEqual({ m: text });
    expect(sentences).toContain('Without quotes, it is put in as it is');
    for (const value of ['4.5', '[1,2]', '{"a":true}']) {
      expect(await sentBody('application/json', '{"m":${m}}', value)).toBe('{"m":' + value + '}');
    }
    expect(sentences).toContain(
      'In a form (`application/x-www-form-urlencoded`), it is percent-encoded',
    );
    const form = await sentBody('application/x-www-form-urlencoded', 'a=1&m=${m}', text);
    expect(form).toBe('a=1&m=Hi%20%22you%22%20%26%20me');
    expect(sentences).toContain('With another type or none, nothing is encoded');
    for (const type of ['text/plain', undefined]) {
      expect(await sentBody(type, quoted, text)).toBe('{"m":"' + text + '"}');
    }
  });

  it('ctx.request encodes only spaces in the address', async () => {
    expect(sentences).toContain('In the address of `ctx.request`, only spaces are encoded');
    const code = 'await ctx.request("GET", "/x/a b?c=1&d=%2F/" + ctx.url.encode("e&/ f"))';
    await run(withScript('typescript', typescript(code + ';')));
    await run(withScript('python', python(code)));
    const expected = 'GET /v2/x/a%20b?c=1&d=%2F/e%26%2F%20f';
    expect(seen.filter((line) => line.startsWith('GET'))).toEqual([expected, expected]);
  });

  it('follows redirects to known hosts, and the result is the last answer', async () => {
    expect(sentences).toContain('Redirects are followed, at most ' + String(MAX_REDIRECTS));
    expect(sentences).toContain('a 302 and its headers are not seen');
    expect(sentences).toContain('Each host of a redirect must be in `hosts`');
    const [step] = (await run(withSteps(requestStep('GET /old')))).steps;
    expect(step?.response?.status).toBe(200);
    expect(JSON.stringify(step?.response)).not.toContain('X-Old');
    const inScript = await run(
      withScript(
        'typescript',
        typescript(
          'const r = await ctx.request("GET", "/old"); return [r.status, "x-old" in r.headers];',
        ),
      ),
    );
    expect(inScript.steps[1]?.result).toEqual([200, false]);

    seen = [];
    const [away] = (await run(withSteps(requestStep('GET /away')))).steps;
    expect(away?.state).toBe('failed');
    expect(away?.error?.message).toContain('redirect may not go to');
    expect(seen).toEqual(['GET /v2/away']);
    const file = withSteps(requestStep('GET /away'));
    file.workflows[0]?.hosts?.push(origin.replace('127.0.0.1', 'localhost'));
    seen = [];
    const [known] = (await run(file)).steps;
    expect(seen[0]).toBe('GET /v2/away');
    expect(known?.error?.message ?? '').not.toContain('may not go to');

    seen = [];
    const [loop] = (await run(withSteps(requestStep('GET /loop')))).steps;
    expect(loop?.state).toBe('failed');
    expect(seen.length).toBe(MAX_REDIRECTS + 1);
  });

  it('the body of an answer is data, a text, "" or null', async () => {
    expect(sentences).toContain('`body` is data only when the answer has a JSON `Content-Type`');
    expect(sentences).toContain(
      'Else it is a text, `""` when it is empty, and `null` for binary data',
    );
    const code =
      'const all = [];\nfor (const name of ["products", "text", "empty", "image"]) all.push((await ctx.request("GET", "/" + name)).body);\nreturn all;';
    const { steps } = await run(withScript('typescript', typescript(code)));
    expect(steps[1]?.result).toEqual([
      { items: [{ id: 'p1' }, { id: 'p2', price: 4.5, inStock: true }] },
      '{"a": 1}',
      '',
      null,
    ]);
  });

  it('a placeholder of a field needs the type of the field, except text', () => {
    expect(sentences).toContain('Write the type each time, except for `text`');
    const problems = (type: WorkflowFieldType, placeholder: string) =>
      fieldsOfWorkflow(
        {
          id: 'w',
          title: 'W',
          fields: [{ name: 'x', type }],
          steps: [{ id: 'a', type: 'request', request: 'GET /' + placeholder }],
        },
        undefined,
      ).problems.length;
    for (const type of WORKFLOW_FIELD_TYPES) {
      expect(problems(type, '${x:' + type + '}')).toBe(0);
      expect(problems(type, '${x}')).toBe(type === 'text' ? 0 : 1);
    }
  });

  it('a form has one part per line, and a file is a part or the whole body', async () => {
    const [, title = '', photo = ''] =
      /for example `(title=.+?)` and `(.+?)`/.exec(sentences) ?? [];
    expect(photo).toBe('photo=${photo:upload};type=image/png');
    expect(sentences).toContain('`Content-Type: multipart/form-data` without a `boundary`');
    expect(sentences).toContain('one file as the whole body, write only `${photo:upload}`');
    const file: UploadFile = {
      ...{ fileName: 'cat.png', size: 3, hostPath: '/cat.png' },
      read: () => Promise.resolve(Buffer.from('cat')),
      tooBig: () => new UploadError('too big'),
    };
    const send = async (type: string, ...body: string[]): Promise<string> => {
      const text = ['POST /any', 'Content-Type: ' + type, '', ...body];
      const step = requestStep(text, { expectStatus: [404] });
      const values = { photo: 'cat.png' };
      const result = await run(withSteps(step), values, new Map([['photo', file]]));
      expect(result.steps[0]?.error).toBeUndefined();
      return bodies.at(-1) ?? '';
    };
    const form = await send('multipart/form-data', title, photo);
    expect(form).toContain('name="title"\r\n\r\n' + title.slice('title='.length) + '\r\n');
    expect(form).toContain(
      'name="photo"; filename="cat.png"\r\nContent-Type: image/png\r\n\r\ncat\r\n',
    );
    expect(await send('image/png', '${photo:upload}')).toBe('cat');
  });

  it('says where a file does not work', () => {
    const [, text = ''] = /- `upload`: (.+?) - `/.exec(sentences) ?? [];
    expect(text).toContain('`ctx.values` and `ctx.request` do not have it');
    expect(text).toContain('only files in `workspace`');
    expect(sentences).toContain(
      'Together at most ' + String(MAX_UPLOAD_BYTES / 1024 / 1024) + ' MB',
    );
  });

  it('only TypeScript sends requests at the same time', async () => {
    expect(sentences).toContain('Python sends one request after the other');
    /** "hold" ends when the first call may get its answer. "second" ends when the second call comes. */
    const mostOpen = async (
      language: ScriptLanguage,
      script: string,
      hold: (second: Promise<void>) => Promise<void>,
    ): Promise<number> => {
      let open = 0;
      let most = 0;
      let calls = 0;
      let arrived: () => void = () => undefined;
      const second = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const call = async (): Promise<Json> => {
        open++;
        most = Math.max(most, open);
        if (++calls === 1) {
          await hold(second);
        } else {
          arrived();
        }
        open--;
        return null;
      };
      expect(await worker.run(language, script, { call })).toMatchObject({ ok: true });
      return most;
    };
    const both = 'await Promise.all([ctx.request("GET", "/a"), ctx.request("GET", "/b")]);';
    expect(await mostOpen('typescript', typescript(both), (second) => second)).toBe(2);
    const calls = 'a = ctx.request("GET", "/a")\nb = ctx.request("GET", "/b")\nawait a\nawait b';
    // The second call of Python never comes before the first answer, so this cannot wait for it.
    const shortTime = () => new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(await mostOpen('python', python(calls), shortTime)).toBe(1);
  });

  it('the time of ctx.sleep counts for the time limit of the step', async () => {
    expect(sentences).toContain('This counts for the time limit of the step');
    const script = typescript('await ctx.sleep(60000);');
    const step = { id: 'a', type: 'script', language: 'typescript', script, timeoutMs: 300 };
    const { steps } = await run(withSteps(step));
    expect(steps[0]?.error?.message).toBe('The step took longer than 0.3 seconds.');
  });

  it('the biggest result of a script becomes null when all together are too big', async () => {
    expect(sentences).toContain('the biggest bodies and results of scripts are `null`');
    const size = 900 * 1024;
    const count = Math.ceil(SCRIPT_LIMITS.stepsBytes / size);
    const step = (id: string, script: string) => ({
      ...{ id, type: 'script', language: 'typescript' },
      script: typescript(script),
    });
    const big = Array.from({ length: count }, (_, index) =>
      step('s' + String(index), 'return "x".repeat(' + String(size) + ');'),
    );
    const last = step('last', 'return Object.values(ctx.steps).filter((r) => r === null).length;');
    const { steps } = await run(withSteps(...big, last));
    expect(steps.at(-1)?.result).toBe(1);
  });

  it('the text of a basic login works in both languages', async () => {
    expect(doc).toContain('"Basic user:" + ctx.secret("password")');
    const login = '"Basic tester:" + ctx.secret("password")';
    const results = await Promise.all([
      run(
        withScript(
          'typescript',
          typescript(
            'return (await ctx.request("GET", "/profile", { headers: { Authorization: ' +
              login +
              ' } })).status;',
          ),
        ),
      ),
      run(
        withScript(
          'python',
          python(
            'res = await ctx.request("GET", "/profile", headers={"Authorization": ' +
              login +
              '})\nreturn res["status"]',
          ),
        ),
      ),
    ]);
    expect(results.map(({ steps }) => steps[1]?.result)).toEqual([200, 200]);
  });

  it('names what the engines do not have, and this is right', async () => {
    const globals = [
      ...['fetch', 'URL', 'URLSearchParams', 'setTimeout', 'TextEncoder', 'Buffer', 'btoa'],
      ...['crypto', 'Intl'],
    ];
    const modules = [
      ...['asyncio', 'uuid', 'typing', 'dataclasses', 'enum', 'urllib', 'decimal', 'csv'],
    ];
    for (const name of [...globals, ...modules]) {
      expect(doc).toContain('`' + name + '`');
    }
    const types = '[' + globals.map((name) => 'typeof ' + name).join() + ']';
    expect(await worker.run('typescript', typescript('return ' + types + ';'))).toEqual({
      ok: true,
      value: globals.map(() => 'undefined'),
    });
    const attempts = await Promise.all(
      modules.map((name) => worker.run('python', python('import ' + name))),
    );
    expect(attempts.map(({ ok }) => ok)).toEqual(modules.map(() => false));
  });

  it('names Python modules that work', async () => {
    const [, list = ''] = /You can import (.+?)\./.exec(sentences) ?? [];
    expect(list).toBe('`json`, `re`, `datetime`, `time`, `math` and `random`');
    const script = [
      'import json, re, datetime, time, math, random',
      'day = datetime.date(2026, 1, 2) + datetime.timedelta(days=1)',
      'ok = time.time() > 0 and random.randint(3, 3) == 3',
      'return [json.loads("[1]"), re.sub("[0-9]+", "x", "a12"), str(day), math.floor(1.5), ok]',
    ].join('\n');
    expect(await worker.run('python', python(script))).toEqual({
      ok: true,
      value: [[1], 'ax', '2026-01-03', 1, true],
    });
  });
});

describe('the text is complete', () => {
  it('has all types of fields and all fields of the file', () => {
    const names = [...WORKFLOW_FIELD_TYPES, 'dotenv'];
    const keys = ['version', 'openapi', 'server', 'workflows', 'hosts', 'fields', 'steps'];
    const ofStep = ['timeoutMs', 'continueOnError', 'expectStatus', 'language', 'request'];
    for (const name of [...names, ...keys, ...ofStep]) {
      expect(doc).toContain('- `' + name + '`');
    }
  });

  it('says that a host has a scheme', () => {
    const [, host = ''] = /- `hosts`.+?with the scheme.+?`(.+?)`/.exec(sentences) ?? [];
    expect(host).toBe(SHOP);
    const read = (hosts: string[]) =>
      readWorkflows(
        JSON.stringify({ version: 1, workflows: [{ id: 'w', title: 'W', hosts, steps: [] }] }),
      ).ok;
    expect([read([host]), read([host.replace('https://', '')])]).toEqual([true, false]);
  });

  it('has all members of ctx, in both languages', async () => {
    const members = await Promise.all([
      worker.run('typescript', typescript('return Object.keys(ctx);')),
      worker.run('python', python('return [n for n in dir(ctx) if not n.startswith("__")]')),
    ]);
    const names = members.map((result) => (result.ok ? (result.value as string[]).sort() : []));
    expect(names[0]?.length).toBeGreaterThan(5);
    expect(names[1]).toEqual(names[0]);
    for (const name of names[0] ?? []) {
      expect(doc).toMatch(new RegExp('`(?:await )?' + name + '[`(]'));
    }
  });

  it('has all numbers of the limits', () => {
    const KB = 1024;
    const MB = 1024 * KB;
    const inKB = (bytes: number) => String(bytes / KB) + ' KB';
    const inMB = (bytes: number) => String(bytes / MB) + ' MB';
    // A new limit without a text here does not compile.
    const ofFiles: Record<keyof typeof WORKFLOW_LIMITS, string> = {
      fileBytes: 'File: ' + inMB(WORKFLOW_LIMITS.fileBytes),
      workflows: String(WORKFLOW_LIMITS.workflows) + ' workflows',
      steps: String(WORKFLOW_LIMITS.steps) + ' steps per workflow',
      textBytes: 'One request or script: ' + inKB(WORKFLOW_LIMITS.textBytes),
      stepMs: 'Default: ' + String(WORKFLOW_LIMITS.stepMs),
      maxStepMs: '1 to ' + String(WORKFLOW_LIMITS.maxStepMs),
    };
    const ofScripts: Record<keyof typeof SCRIPT_LIMITS, string> = {
      scriptBytes: 'One request or script: ' + inKB(SCRIPT_LIMITS.scriptBytes),
      resultBytes: 'Result of a script: ' + inMB(SCRIPT_LIMITS.resultBytes),
      stepsBytes: 'Results of earlier steps: ' + inMB(SCRIPT_LIMITS.stepsBytes),
      requests: 'Requests of one script: ' + String(SCRIPT_LIMITS.requests),
      debugEntries: 'Debug data: ' + String(SCRIPT_LIMITS.debugEntries) + ' entries',
      debugBytes: 'entries of ' + inKB(SCRIPT_LIMITS.debugBytes),
      typescriptBytes: inMB(SCRIPT_LIMITS.typescriptBytes) + ' (TypeScript)',
      pythonBytes: inMB(SCRIPT_LIMITS.pythonBytes) + ' (Python)',
      answerBytes: 'Answer of `ctx.request`: ' + inMB(SCRIPT_LIMITS.answerBytes),
      openCalls: String(SCRIPT_LIMITS.openCalls) + ' calls',
      openCallBytes: inMB(SCRIPT_LIMITS.openCallBytes) + ' without an answer',
      parallelRequests: 'at most ' + String(SCRIPT_LIMITS.parallelRequests) + ' at the same time',
      unreadAnswerBytes: 'at most ' + inMB(SCRIPT_LIMITS.unreadAnswerBytes) + ' together',
      errorLength: 'Error text: ' + String(SCRIPT_LIMITS.errorLength) + ' characters',
    };
    const seconds = [WORKFLOW_LIMITS.stepMs, WORKFLOW_LIMITS.maxStepMs].map((ms) => ms / 1000);
    const times = [
      seconds.join(' seconds per step (at most '),
      String(RUN_LIMITS.runMs / 60_000) + ' minutes per run',
    ];
    for (const text of [...Object.values(ofFiles), ...Object.values(ofScripts), ...times]) {
      expect(doc).toContain(text);
    }
  });

  it('has the hosts in the example of a suggestion', () => {
    const [, example = '{}'] = /^Example: (.+)$/m.exec(SUBMIT_WORKFLOW_TOOL.description) ?? [];
    const { workflow } = JSON.parse(example) as { workflow: Workflow };
    expect(workflow.hosts).toEqual([SHOP]);
    const read = readWorkflows(JSON.stringify({ version: 1, workflows: [workflow] }));
    expect(read.ok).toBe(true);
  });

  it('has the limits and the arguments of a suggestion', () => {
    const waiting = String(MAX_OPEN_SUGGESTIONS) + ' suggestions wait';
    const rounds = 'at most ' + String(MAX_SUGGESTION_ROUNDS) + ' rounds for each';
    const size = 'A call has at most ' + String(MAX_BODY_BYTES / 1024) + ' KB';
    for (const text of ['At most ' + waiting, rounds, size]) {
      expect(doc).toContain(text);
      expect(SUBMIT_WORKFLOW_TOOL.description).toContain(text);
    }
    expect(doc).toContain('ends ' + String(SUGGESTION_MAX_AGE_MS / 86_400_000) + ' days after');
    expect(doc).toContain('at most ' + String(MAX_SUGGESTION_MESSAGE_LENGTH) + ' characters');
    const { properties } = SUBMIT_WORKFLOW_TOOL.inputSchema;
    expect(properties['message']?.maxLength).toBe(MAX_SUGGESTION_MESSAGE_LENGTH);
    const part = doc.slice(
      doc.indexOf('## Suggest and run'),
      doc.indexOf('`vscode_run_workflow` asks'),
    );
    for (const name of Object.keys(properties)) {
      expect(part).toContain('`' + name + '`');
    }
    expect(Object.keys(properties)).toEqual(
      expect.arrayContaining(Object.keys(callOf('workflow'))),
    );
  });

  it('has the limits and the arguments of a run request', () => {
    const minutes = (ms: number): string => String(ms / 60_000) + ' minutes';
    const { description, inputSchema } = RUN_WORKFLOW_TOOL;
    const { properties } = inputSchema;
    const part = sentences.slice(
      sentences.indexOf('`vscode_run_workflow` asks'),
      sentences.indexOf('`vscode_get_workflow_run` reads'),
    );
    for (const text of [
      'Only 1 request is open at a time. It ends after ' + minutes(RUN_REQUEST_WAIT_MS),
      'the same workflow is refused for ' + minutes(DENY_PAUSE_MS),
    ]) {
      expect(part).toContain(text);
      expect(description).toContain(text);
    }
    expect(part).toContain('at most ' + String(MAX_RUN_REQUESTS_PER_HOUR) + ' per hour');
    expect(description).toContain('At most ' + String(MAX_RUN_REQUESTS_PER_HOUR) + ' requests per');
    for (const [name, limit] of [
      ['reason', MAX_RUN_REASON_LENGTH],
      ['values', MAX_RUN_VALUE_LENGTH],
    ] as const) {
      const text = 'at most ' + String(limit) + ' characters';
      expect(part).toContain(text);
      expect(properties[name]?.description).toContain(text);
    }
    expect(properties['reason']?.maxLength).toBe(MAX_RUN_REASON_LENGTH);
    expect(Object.keys(callOf('reason')).sort()).toEqual(Object.keys(properties).sort());
    expect(parseRunWorkflowArgs(callOf('reason'))).toMatchObject({ ok: true });
  });

  it('has the arguments of the tool for a run, and the size of a part', () => {
    const part = sentences.slice(
      sentences.indexOf('`vscode_get_workflow_run` reads'),
      sentences.indexOf('## When to stop'),
    );
    const { description, inputSchema } = GET_WORKFLOW_RUN_TOOL;
    for (const name of Object.keys(inputSchema.properties)) {
      expect(part).toContain('`' + name + '`');
    }
    for (const text of [part, description]) {
      expect(text).toContain('in parts of at most ' + String(PART_LENGTH) + ' characters');
      expect(text).toContain('state, status, time and error');
    }
    expect(part).toContain('`part` starts at 1');
    expect(parseGetRunArgs({ requestId: 'a', step: 'login' })).toMatchObject({
      value: { part: 1 },
    });
    // A run shows the placeholder of a secret: the agent must not take it for an error.
    expect(sentences).toContain('In answers they are `(hidden)` or their placeholder');
    // The same for a token in the answer of a server.
    expect(sentences).toContain('Credentials in answers of servers are hidden too');
    expect(sentences).toContain('read the failed step only until you know the reason');
    expect(description).toContain('or their placeholder');
  });

  it('says when a workflow is not needed, and which address "openapi" can have', () => {
    expect(sentences).toContain('for a single request that you need only once');
    expect(sentences).toContain('or its tab address when `path` has the same id');
  });

  it('names all tools, and says when to stop', () => {
    const tools = [
      GET_API_ENDPOINTS_TOOL,
      GET_WORKFLOWS_TOOL,
      SUBMIT_WORKFLOW_TOOL,
      RUN_WORKFLOW_TOOL,
      GET_WORKFLOW_RUN_TOOL,
    ].map(({ name }) => name);
    for (const name of tools) {
      expect(doc).toContain(name);
    }
    expect(doc).toContain('Do not call any tool to wait.');
    expect(doc).toContain('do not suggest or ask again');
  });

  it('names the revision for the next round of a saved workflow', () => {
    expect(sentences).toContain(
      'again with the whole workflow, and with `revision` if it is saved',
    );
  });

  it('starts like the example of its tool, and is short', () => {
    const [title = ''] = doc.split('\n');
    expect(GET_WORKFLOW_DOCUMENTATION_TOOL.description).toContain(title);
    expect(doc.length).toBeLessThan(16_000);
  });
});
