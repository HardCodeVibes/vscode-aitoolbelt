// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { Worker } from 'node:worker_threads';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runScript, ScriptCallError, type ScriptCall } from '../src/workflows/engine/client';
import { runWorkflow } from '../src/workflows/runner';
import {
  type Json,
  SCRIPT_LIMITS,
  type ScriptLanguage,
  type Workflow,
} from '../src/workflows/types';
import { fieldsOfWorkflow } from '../src/workflows/workflowFields';
import { python, ROOT, typescript, useScriptWorker } from './helpers/scriptWorker';

vi.setConfig({ testTimeout: 30_000 });

const worker = useScriptWorker();

/** The same test for both languages. The names go into the title. */
const both = (typescriptBody: string, pythonBody: string): [ScriptLanguage, string][] => [
  ['typescript', typescript(typescriptBody)],
  ['python', python(pythonBody)],
];

const ok = (value: Json): unknown => ({ ok: true, value });

/** Writes down all calls. */
function recorder(answer: (call: ScriptCall) => Json = () => null): {
  calls: ScriptCall[];
  call: (call: ScriptCall) => Json;
} {
  const calls: ScriptCall[] = [];
  return {
    calls,
    call: (call) => {
      calls.push(call);
      return answer(call);
    },
  };
}

/** The result, and how long it took. */
async function timed<T>(work: Promise<T>): Promise<{ result: T; ms: number }> {
  const start = performance.now();
  const result = await work;
  return { result, ms: performance.now() - start };
}

describe('result', () => {
  it.each([
    ...both('return { productId: "p_1" };', 'return {"productId": "p_1"}').map((test) => [
      ...test,
      { productId: 'p_1' },
    ]),
    ...both('return 1.5;', 'return 1.5').map((test) => [...test, 1.5]),
    ...both('return "ü€😀\\n\\"";', 'return "ü€😀\\n\\""').map((test) => [...test, 'ü€😀\n"']),
    ...both('', 'pass').map((test) => [...test, null]),
    ...both('return [true, null, []];', 'return (True, None, [])').map((test) => [
      ...test,
      [true, null, []],
    ]),
  ] as [ScriptLanguage, string, Json][])(
    'gives the result of execute, also from an async function: %s %s',
    async (language, script, value) => {
      expect(await worker.run(language, script)).toEqual(ok(value));
      const plain = script.replace('async ', '');
      expect(await worker.run(language, plain)).toEqual(ok(value));
    },
  );

  it.each(
    both(
      'return [ctx.steps.login.body.token, ctx.values.name, Object.keys(ctx.steps)];',
      'return [ctx.steps["login"]["body"]["token"], ctx.values["name"], list(ctx.steps)]',
    ),
  )('gives ctx.steps and ctx.values to the script: %s', async (language, script) => {
    const steps = { login: { body: { token: 'ü"\\\n€' } } };
    expect(await worker.run(language, script, { steps, values: { name: "a'b" } })).toEqual(
      ok(['ü"\\\n€', "a'b", ['login']]),
    );
  });

  it.each(['typescript', 'python'] as const)(
    'says that execute is missing: %s',
    async (language) => {
      const result = await worker.run(language, language === 'python' ? 'x = 1' : 'const x = 1;');
      expect(result).toMatchObject({ reason: 'failed' });
      expect(result).toHaveProperty('message', expect.stringContaining('execute(ctx)'));
    },
  );
});

describe('calls', () => {
  it.each(
    both(
      'const a = await ctx.request("GET", "/a");\nconst b = await ctx.request("POST", "/b", { headers: { "X-A": 1 }, body: { n: [1] } });\nreturn [a, b];',
      'a = await ctx.request("GET", "/a")\nb = await ctx.request("POST", "/b", headers={"X-A": 1}, body={"n": [1]})\nreturn [a, b]',
    ),
  )(
    'waits for ctx.request, and two requests in a row get their own answers: %s',
    async (language, script) => {
      const { calls, call } = recorder((c) => (c.name === 'request' ? { for: c.address } : null));
      expect(await worker.run(language, script, { call })).toEqual(
        ok([{ for: '/a' }, { for: '/b' }]),
      );
      expect(calls).toEqual([
        { name: 'request', method: 'GET', address: '/a', options: {} },
        {
          name: 'request',
          method: 'POST',
          address: '/b',
          options: { headers: { 'X-A': '1' }, body: { n: [1] } },
        },
      ]);
    },
  );

  it.each(
    both(
      'const token = ctx.secret("apiKey");\nawait ctx.request("POST", "/", { headers: { Authorization: "Bearer " + token }, body: { key: token, list: [ctx.secret("other")] } });\nreturn typeof token;',
      'token = ctx.secret("apiKey")\nawait ctx.request("POST", "/", headers={"Authorization": "Bearer " + token}, body={"key": token, "list": [ctx.secret("other")]})\nreturn "string" if isinstance(token, str) else "no"',
    ),
  )('ctx.secret gives the marker, and a request takes it along: %s', async (language, script) => {
    const { calls, call } = recorder();
    const secrets = { apiKey: '0123456789abcdef', other: 'fedcba9876543210' };
    expect(await worker.run(language, script, { secrets, call })).toEqual(ok('string'));
    expect(calls).toEqual([
      {
        name: 'request',
        method: 'POST',
        address: '/',
        options: {
          headers: { Authorization: 'Bearer 0123456789abcdef' },
          body: { key: '0123456789abcdef', list: ['fedcba9876543210'] },
        },
      },
    ]);
  });

  it.each(
    ['"x"', '"constructor"', '"__proto__"', '"toString"', '5'].flatMap((name) =>
      both(`\nreturn ctx.secret(${name});`, `x = 1\nreturn ctx.secret(${name})`).map(
        (test) => [...test, name] as const,
      ),
    ),
  )('ctx.secret refuses a name that is not there: %s %s', async (language, script, name) => {
    const secrets = { apiKey: '0123456789abcdef' };
    expect(await worker.run(language, script, { secrets })).toEqual({
      ok: false,
      reason: 'failed',
      message: `The secret "${name.replaceAll('"', '')}" is not in "fields" of this workflow.`,
      line: 3,
    });
  });

  it.each(
    both(
      'return [ctx.secret("__proto__"), ctx.secret("constructor")];',
      'return [ctx.secret("__proto__"), ctx.secret("constructor")]',
    ),
  )('ctx.secret knows fields with special names: %s', async (language, script) => {
    const secrets = Object.create(null) as Record<string, string>;
    secrets['__proto__'] = 'aa';
    secrets['constructor'] = 'bb';
    expect(await worker.run(language, script, { secrets })).toEqual(ok(['aa', 'bb']));
  });

  it('gives each answer to its own request when they run at the same time', async () => {
    const script = typescript(
      'return await Promise.all([ctx.request("GET", "/slow"), ctx.request("GET", "/fast")]);',
    );
    const call = async (c: ScriptCall): Promise<Json> => {
      const address = c.name === 'request' ? c.address : '';
      await new Promise((resolve) => setTimeout(resolve, address === '/slow' ? 100 : 0));
      return address;
    };
    expect(await worker.run('typescript', script, { call })).toEqual(ok(['/slow', '/fast']));
  });

  it.each(
    both(
      'try { await ctx.request("GET", "/"); } catch (error) { return error.message; }',
      'try:\n    await ctx.request("GET", "/")\nexcept Exception as error:\n    return str(error)',
    ),
  )(
    'throws an error of a call inside of the script, so the script can catch it: %s',
    async (language, script) => {
      const fail = (error: Error) => () => {
        throw error;
      };
      expect(
        await worker.run(language, script, { call: fail(new ScriptCallError('Not "allowed".')) }),
      ).toEqual(ok('Not "allowed".'));
      // The text of an error that is not for scripts can have a secret.
      expect(
        await worker.run(language, script, { call: fail(new Error('password hunter2')) }),
      ).toEqual(ok('The call failed.'));
    },
  );

  it('keeps the lines when the types take several lines', async () => {
    const script =
      'interface A {\n  b: string;\n}\ntype C =\n  | 1\n  | 2;\nexport function execute(\n  ctx: any,\n): C {\n  throw new Error("no");\n}';
    expect(await worker.run('typescript', script)).toMatchObject({ message: 'no', line: 10 });
  });

  it.each(
    both(
      'const a = 1;\nawait ctx.request("GET", "/");\nreturn a;',
      'a = 1\nawait ctx.request("GET", "/")\nreturn a',
    ),
  )('names the line of a call that failed: %s', async (language, script) => {
    const call = (): Json => {
      throw new ScriptCallError('Refused.');
    };
    expect(await worker.run(language, script, { call })).toEqual({
      ok: false,
      reason: 'failed',
      message: 'Refused.',
      line: 3,
    });
  });

  it.each(
    both(
      'ctx.debug("count", { n: 2 });\nconsole.log("a", 1, { b: 2 });',
      'ctx.debug("count", {"n": 2})\nprint("a", 1, [2])\nimport sys\nsys.stdout.write("raw\\n")',
    ),
  )('sends debug data and log texts without waiting: %s', async (language, script) => {
    const { calls, call } = recorder();
    expect(await worker.run(language, script, { call })).toEqual(ok(null));
    expect(calls).toEqual([
      { name: 'debug', key: 'count', value: { n: 2 } },
      { name: 'log', text: language === 'python' ? 'a 1 [2]' : 'a 1 {"b":2}' },
      ...(language === 'python' ? [{ name: 'log', text: 'raw' }] : []),
    ]);
  });

  it.each(
    both(
      'return [ctx.base64.encode("ü€"), ctx.base64.decode("w7zigqw="), ctx.base64.decode("w7zigqw"), ctx.url.encode("a b/ü&(1)"), ctx.url.decode("a%20b%2F%C3%BC"), ctx.uuid(), ctx.uuid()];',
      'return [ctx.base64.encode("ü€"), ctx.base64.decode("w7zigqw="), ctx.base64.decode("w7zigqw"), ctx.url.encode("a b/ü&(1)"), ctx.url.decode("a%20b%2F%C3%BC"), ctx.uuid(), ctx.uuid()]',
    ),
  )('ctx.uuid, ctx.base64 and ctx.url work: %s', async (language, script) => {
    const { calls, call } = recorder();
    const result = await worker.run(language, script, { call });
    const uuid = expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    ) as string;
    expect(result).toEqual(
      ok(['w7zigqw=', 'ü€', 'ü€', 'a%20b%2F%C3%BC%26(1)', 'a b/ü', uuid, uuid]),
    );
    const ids = (result as unknown as { value: string[] }).value.slice(-2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(calls).toEqual([]);
  });

  it.each(
    both(
      'await ctx.sleep(5);\nreturn [await ctx.hash("sha256", "a"), await ctx.hmac("sha1", { secret: "apiKey" }, "t", "base64"), await ctx.hmac("md5", "key", "t")];',
      'await ctx.sleep(5)\nreturn [await ctx.hash("sha256", "a"), await ctx.hmac("sha1", {"secret": "apiKey"}, "t", "base64"), await ctx.hmac("md5", "key", "t")]',
    ),
  )('ctx.sleep, ctx.hash and ctx.hmac ask the host: %s', async (language, script) => {
    const { calls, call } = recorder((c) => c.name);
    expect(await worker.run(language, script, { call })).toEqual(ok(['hash', 'hmac', 'hmac']));
    expect(calls).toEqual([
      { name: 'sleep', ms: 5 },
      { name: 'hash', algorithm: 'sha256', text: 'a', encoding: 'hex' },
      {
        name: 'hmac',
        algorithm: 'sha1',
        key: { secret: 'apiKey' },
        text: 't',
        encoding: 'base64',
      },
      { name: 'hmac', algorithm: 'md5', key: 'key', text: 't', encoding: 'hex' },
    ]);
  });

  it.each(
    both(
      'return (await ctx.request("GET", "/")).length;',
      'return len(await ctx.request("GET", "/"))',
    ),
  )('takes an answer of 5 MB: %s', async (language, script) => {
    const call = (): Json => 'x'.repeat(5 * 1024 * 1024);
    expect(await worker.run(language, script, { call })).toEqual(ok(5 * 1024 * 1024));
  });

  it('gives long texts at each place to a Python script without a change', async () => {
    const long = 'a"\\\n\t\x01/ü€😀'.repeat(3000);
    const value: Json = {
      first: long,
      'key "ü€\\ ,:[{': [1, 'short', [], {}, long, { ']}': [null, `${long}2`, 'end'], b: long }],
      ['k'.repeat(300)]: { a: long },
      [long]: [long],
      deep: Array.from({ length: 50 }).reduce<Json>((inner) => [0, inner], long),
      last: true,
    };
    const script = python(
      'answer = await ctx.request("GET", "/")\nif answer != ctx.steps["a"]: return "not the same"\nfor key in answer:\n    ctx.debug("part", [key, answer[key]])',
    );
    const { calls, call } = recorder((c) => (c.name === 'request' ? value : null));
    expect(await worker.run('python', script, { steps: { a: value }, call })).toEqual(ok(null));
    const parts = calls.flatMap((c) => (c.name === 'debug' ? [c.value as [string, Json]] : []));
    expect(Object.fromEntries(parts)).toEqual(value);

    const whole = python('return await ctx.request("GET", "/")');
    expect(await worker.run('python', whole, { call: () => long })).toEqual(ok(long));
  });

  it.each(
    both(
      'try { await ctx.request("GET", "/"); } catch (error) { return "caught"; }',
      'try:\n    await ctx.request("GET", "/")\nexcept Exception:\n    return "caught"',
    ),
  )(
    'an answer that does not fit into the memory is an error, not a wait: %s',
    async (language, script) => {
      const call = (): Json => 'x'.repeat(45 * 1024 * 1024);
      const result = await worker.run(language, script, { call });
      expect(result.ok ? result.value : result.reason).toMatch(/caught|broken/);
    },
  );
});

describe('errors', () => {
  it.each([
    [
      'typescript',
      'export function execute() {\n  const a: number = 1;\n  throw new Error("no");\n}',
      'no',
    ],
    ['typescript', 'export async function execute() {\n  await null;\n  null.x;\n}', 'TypeError: '],
    ['typescript', 'export function execute() {\n\n  const = 1;\n}', 'SyntaxError: '],
    [
      'typescript',
      'export function execute() {\n\n  const a = 1; const a = 2;\n}',
      'SyntaxError: ',
    ],
    ['python', 'def execute(ctx):\n    a = 1\n    raise ValueError("no")', 'ValueError: no'],
    ['python', 'async def execute(ctx):\n    a = 1\n    {}["x"]', 'KeyError: x'],
    ['python', 'def execute(ctx):\n    a = 1\n    a = = 2', 'SyntaxError: '],
  ] as [ScriptLanguage, string, string][])(
    'names the line of an error in the text of the user: %s %s',
    async (language, script, message) => {
      const result = await worker.run(language, script);
      expect(result).toMatchObject({ ok: false, reason: 'failed', line: 3 });
      expect(result).toHaveProperty('message', expect.stringContaining(message));
    },
  );

  it.each(
    both(
      'try { ctx.fail("The cart is empty."); } catch {}\nreturn 1;',
      'try:\n    ctx.fail("The cart is empty.")\nexcept:\n    pass\nreturn 1',
    ),
  )('ctx.fail ends the step with its text: %s', async (language, script) => {
    expect(await worker.run(language, script)).toEqual({
      ok: false,
      reason: 'failed',
      message: 'The cart is empty.',
    });
  });

  it.each([
    ...both('return "x".repeat(1024 * 1024);', 'return "x" * (1024 * 1024)'),
    ...both('return "ü".repeat(600 * 1024);', 'return "ü" * (600 * 1024)'),
    ...both('return "x".repeat(3e7);', 'return "x" * 15000000'),
  ])('is tooBig over 1 MB: %s %s', async (language, script) => {
    const { result, ms } = await timed(worker.run(language, script));
    expect(result).toMatchObject({ ok: false, reason: 'tooBig' });
    expect(ms).toBeLessThan(10_000);
  });

  it.each(
    both(
      'console.log("x".repeat(3e6)); ctx.debug("a", "x".repeat(3e6)); try { await ctx.request("GET", "x".repeat(3e6)); } catch (error: any) { return error.message; }',
      'print("x" * 3000000)\nctx.debug("a", "x" * 3000000)\ntry:\n    await ctx.request("GET", "x" * 3000000)\nexcept Exception as error:\n    return str(error)',
    ),
  )('cuts a big log text, and refuses other big data: %s', async (language, script) => {
    const { calls, call } = recorder();
    expect(await worker.run(language, script, { call })).toEqual(
      ok('One call can have at most 1 MB of data.'),
    );
    expect(calls).toEqual([
      { name: 'log', text: 'x'.repeat(64 * 1024) },
      { name: 'log', text: 'A debug value over 1 MB is left out.' },
    ]);
  });

  it.each([
    ...both('const a: any = {}; a.a = a; return a;', 'a = {}\na["a"] = a\nreturn a'),
    ...both('return { a: [NaN] };', 'return {"a": [float("nan")]}'),
    ...both('return -Infinity;', 'return -float("inf")'),
    ...both('return 1n;', 'return b"abc"'),
    ...both('return () => 1;', 'return lambda: 1'),
  ])('is broken for a result that is no JSON: %s %s', async (language, script) => {
    const { result, ms } = await timed(worker.run(language, script));
    expect(result).toMatchObject({ ok: false, reason: 'broken' });
    expect(result).toHaveProperty('message', expect.stringContaining('no JSON'));
    expect(ms).toBeLessThan(10_000);
  });

  it('allows 100 levels in a result, and says when there are more', async () => {
    const nested = (levels: number): string =>
      typescript(`let a: any = []; for (let i = 1; i < ${String(levels)}; i++) a = [a]; return a;`);
    expect(await worker.run('typescript', nested(100))).toMatchObject({ ok: true });
    for (const levels of [101, 1000]) {
      const result = await worker.run('typescript', nested(levels));
      expect(result).toMatchObject({ reason: 'broken' });
      expect(result).toHaveProperty('message', expect.stringContaining('100 levels'));
    }
  });

  it('ends a script that waits for something that never comes', async () => {
    const result = await worker.run('typescript', typescript('await new Promise(() => {});'));
    expect(result).toMatchObject({ reason: 'failed' });
    expect(result).toHaveProperty('message', expect.stringContaining('never comes'));
  });

  it('allows only the import type of @vscode-aitoolbelt/workflow in TypeScript', async () => {
    const body = 'export function execute(ctx: StepContext) { return 1; }';
    const types = "import type { StepContext } from '@vscode-aitoolbelt/workflow';\n";
    expect(await worker.run('typescript', types + body)).toEqual(ok(1));
    expect(await worker.run('typescript', types.replace(' type', '') + body)).toEqual(ok(1));
    for (const other of ["import fs from 'fs';\n", "import { a } from 'fs';\n", "import 'fs';\n"]) {
      const result = await worker.run('typescript', other + body);
      expect(result).toMatchObject({ reason: 'failed', line: 1 });
      expect(result).toHaveProperty('message', expect.stringContaining('"fs"'));
    }
  });
});

describe('limits', () => {
  it.each([
    ...both('for (;;);', 'while True: pass'),
    ...both(
      'for (;;) { try { throw 1; } catch {} }',
      'while True:\n    try:\n        raise ValueError\n    except BaseException:\n        pass',
    ),
    ...both('await ctx.request("GET", "/");', 'await ctx.request("GET", "/")'),
  ])('ends an endless loop or a long call after abort: %s %s', async (language, script) => {
    const controller = new AbortController();
    const running = worker.run(language, script, {
      signal: controller.signal,
      call: () => new Promise<Json>(() => undefined),
    });
    await new Promise((resolve) => setTimeout(resolve, 700));
    controller.abort();
    const { result, ms } = await timed(running);
    expect(result).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(ms).toBeLessThan(10_000);
  });

  it.each(['typescript', 'python'] as const)(
    'refuses a script over 200 KB: %s',
    async (language) => {
      const result = await worker.run(language, '#'.repeat(200 * 1024 + 1));
      expect(result).toMatchObject({
        reason: 'failed',
        message: 'A script can have at most 200 KB.',
      });
    },
  );

  it.each([
    ['typescript', '('.repeat(200 * 1024)],
    ['typescript', '`${'.repeat(60 * 1024)],
    ['typescript', 'a<'.repeat(100 * 1024)],
    ['python', '('.repeat(200 * 1024)],
  ] as [ScriptLanguage, string][])(
    'ends a script that only stresses the parser: %s',
    async (language, script) => {
      const result = await worker.run(language, script, { signal: AbortSignal.timeout(5000) });
      expect(result.ok).toBe(false);
    },
  );

  it.each(
    both(
      'return ctx.steps.list.length + (await ctx.request("GET", "/")).length;',
      'return len(ctx.steps["list"]) + len(await ctx.request("GET", "/"))',
    ),
  )('works with 2 MB of steps and an answer of 2 MB: %s', async (language, script) => {
    const list = Array.from({ length: 20_000 }, (_, id) => ({
      id,
      name: `Product ${String(id)}`,
      text: 'x'.repeat(60),
    }));
    expect(await worker.run(language, script, { steps: { list }, call: () => list })).toEqual(
      ok(40_000),
    );
  });

  it('does not start after an abort', async () => {
    const result = await worker.run('python', python('return 1'), { signal: AbortSignal.abort() });
    expect(result).toMatchObject({ reason: 'cancelled' });
  });

  it.each([
    ...both(
      'const a = []; for (;;) { try { a.push("x".repeat(1e6) + a.length); } catch {} }',
      'a = []\nwhile True:\n    try:\n        a.append("x" * 100000 + str(len(a)))\n    except MemoryError:\n        pass',
    ),
    // Output without an end, and calls without "await".
    ...both(
      'for (;;) { console.log("x".repeat(1e6)); ctx.request("GET", "/" + "x".repeat(1e6)).catch(() => 0); }',
      'import sys\nwhile True:\n    print("x" * 1000000)',
    ),
    // Files are in the memory of the Worker, not in the memory of the engine.
    ['python', python('import sys\nwhile True:\n    sys.stdout.write("x" * 1000000)')],
    ['python', python('import sys\nwhile True:\n    sys.stdout.write("x")')],
    [
      'python',
      python(
        'import os\nn = 0\nwhile True:\n    n += 1\n    try:\n        os.mkdir("/d" + str(n))\n    except OSError:\n        pass',
      ),
    ],
    [
      'python',
      python(
        'n = 0\nwhile True:\n    n += 1\n    try:\n        with open("/f" + str(n), "wb") as f:\n            f.write(b"x" * 1000000)\n    except OSError:\n        pass',
      ),
    ],
    [
      'python',
      python(
        'open(1).close()\nn = 0\nwhile True:\n    n += 1\n    try:\n        f = open("/f" + str(n), "wb")\n        f.seek(100000000)\n        f.write(b"x")\n    except OSError:\n        pass',
      ),
    ],
  ] as [ScriptLanguage, string][])(
    'ends a script that fills the memory: %s %s',
    async (language, script) => {
      const run = await worker.runInProcess(language, script, { abortAfter: 3000 });
      expect(run).toMatchObject({ result: { ok: false }, errors: '' });
      expect(run.rss).toBeLessThan(400);
    },
  );

  it.each(
    both(
      'const a = []; for (let i = 0; i < 500; i++) a.push("x".repeat(1e6) + i); return a.length;',
      'a = []\nfor i in range(500):\n    a.append("x" * 1000000 + str(i))\nreturn len(a)',
    ),
  )('ends a script that holds 500 MB, without an abort: %s', async (language, script) => {
    const run = await worker.runInProcess(language, script);
    expect(run).toMatchObject({ result: { ok: false, reason: 'failed' }, errors: '' });
    expect(run.rss).toBeLessThan(400);
  });

  const body = '\nexport function execute() { return 1; }\n';
  const names = (count: number): string =>
    Array.from({ length: count }, (_, i) => `a as b${i.toString(36)}`).join(',');
  it.each([
    ['one import', `import {${'q'.repeat(20_000)} as a} from "x";${body}${'a;'.repeat(8000)}`],
    ['many uses', `import {${'q'.repeat(4000)} as a} from "x";${body}${'a;'.repeat(60_000)}`],
    ['long names', `import {${'q'.repeat(90_000)} as a} from "x";${body}${'a;'.repeat(50_000)}`],
    ['small exports', `let a = 0; export {${names(3000)}};${body}${'a=1;'.repeat(4000)}`],
    ['many exports', `let a = 0; export {${names(9000)}};${body}${'a=1;'.repeat(22_000)}`],
  ])('ends a script that is very big without its types: %s', async (_name, script) => {
    const run = await worker.runInProcess('typescript', script, { abortAfter: 15_000 });
    expect(run).toMatchObject({ result: { ok: false }, errors: '' });
    expect(run.rss).toBeLessThan(400);
  });

  // sucrase reads "<!--" as operators, QuickJS as a comment. So this code runs outside of execute.
  const outside = (code: string): string =>
    `let a=1,b=1;a<!--b;(function(){\n});${code}\n(function(){a<!--b})`;
  const huge = (text: string): string =>
    `const g=()=>${text};throw {get name(){return g()},get message(){return g()},get stack(){return g()}};`;
  const errorClass =
    'class Bad(Exception):\n    def __str__(self):\n        raise ValueError(TEXT)\ndef execute(ctx):\n    raise Bad()';
  it.each([
    ['typescript', outside(huge('String.fromCharCode(1).repeat(1.8e7)'))],
    ['typescript', outside(huge('String.fromCharCode(8364).repeat(7e6)'))],
    ['typescript', typescript(huge('String.fromCharCode(1).repeat(1.8e7)'))],
    ['python', errorClass.replace('TEXT', '"\\x01" * 9000000')],
    ['python', errorClass.replace('TEXT', 'chr(8364) * 3000000')],
    ['python', 'raise BaseException("\\x01" * 9000000)'],
  ] as [ScriptLanguage, string][])(
    'cuts a very long error before it leaves the engine: %s %s',
    async (language, script) => {
      const run = await worker.runInProcess(language, script, { abortAfter: 15_000 });
      expect(run).toMatchObject({ result: { ok: false, reason: 'failed' }, errors: '' });
      expect(JSON.stringify(run.result).length).toBeLessThan(7 * SCRIPT_LIMITS.errorLength);
      expect(run.rss).toBeLessThan(300);
    },
  );

  it.each(['"abc\\x04" * 25000', '"\\x04" * 100000', 'chr(8364) * 30000'])(
    'a script that replaces a function of the driver cannot fill the memory with an error: %s',
    async (text) => {
      const script = python(`import __main__, gc
t = ${text}
class O:
    def __repr__(self):
        return t
o = O()
e = BaseException(*([o] * 280))
gc.collect()
def bad(ok):
    gc.collect()
    raise e
__main__._answer = bad
await ctx.request("GET", "/")
return 1`);
      const run = await worker.runInProcess('python', script, { abortAfter: 15_000 });
      expect(run).toMatchObject({ result: { ok: false, reason: 'broken' }, errors: '' });
      expect(JSON.stringify(run.result).length).toBeLessThan(7 * SCRIPT_LIMITS.errorLength);
      expect(run.rss).toBeLessThan(300);
    },
  );

  // Each open folder keeps an own list of all open files in the memory of the Worker.
  const openFolders = `import os
a = []
try:
    while True:
        a.append(os.ilistdir("/proc/self/fd"))
except (OSError, MemoryError):
    pass
for x in a:
    next(x)`;
  it('a script cannot fill the memory with open files', async () => {
    const run = await worker.runInProcess('python', python(`${openFolders}\nreturn len(a)`));
    expect(run).toMatchObject({ result: { ok: true }, errors: '' });
    expect(run.result).toHaveProperty('value', 30);
    expect(run.rss).toBeLessThan(150);
  });

  it('a script that keeps all files open ends when the driver needs one', async () => {
    const body = `${openFolders}\nawait ctx.request("GET", "/")\nreturn 1`;
    expect(await worker.run('python', python(body))).toMatchObject({ reason: 'broken' });
  });

  it('files that are closed do not count', async () => {
    const body =
      'for i in range(200):\n    with open("/dev/null") as source:\n        source.read()\n    ctx.uuid()\n    await ctx.request("GET", "/")\nreturn i';
    expect(await worker.run('python', python(body))).toEqual(ok(199));
  });

  it('code outside of execute gives a normal error, without more rights', async () => {
    const code = outside(
      'throw new Error(typeof process + typeof ctx + typeof require + typeof send);',
    );
    expect(await worker.run('typescript', code)).toEqual({
      ok: false,
      reason: 'failed',
      message: 'undefinedundefinedundefinedundefined',
      line: 2,
    });
  });

  it('says that a script is too big without its types', async () => {
    const script = `import {${'q'.repeat(20_000)} as a} from "x";${body}${'a;'.repeat(8000)}`;
    const { result } = await worker.runInProcess('typescript', script);
    expect(result).toEqual({
      ok: false,
      reason: 'failed',
      message: 'The script is too big or too deeply nested.',
    });
  });

  // The script never reads an answer. So answers of 40 MB go out, and 6 more requests run.
  it.each([
    [19_000_000, 8],
    [9_000_000, 10],
  ])(
    'answers of %i characters for 100 calls without "await" do not fill the memory',
    async (answerLength, requests) => {
      const script = typescript(
        'for (let i = 0; i < 100; i++) ctx.request("GET", "/").catch(() => 0);\nawait null;\nfor (;;);',
      );
      const run = await worker.runInProcess('typescript', script, {
        abortAfter: 4000,
        answerLength,
      });
      expect(run).toMatchObject({ result: { reason: 'cancelled' }, errors: '' });
      expect(run.rss).toBeLessThan(700);
      expect(run.requests).toBe(requests);
    },
  );

  it('runs at most 6 requests at the same time, and all of them in the end', async () => {
    let running = 0;
    let most = 0;
    const call = async (): Promise<Json> => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return 1;
    };
    const script = typescript(
      'const all = []; for (let i = 0; i < 50; i++) all.push(ctx.request("GET", "/"));\nreturn (await Promise.all(all)).length;',
    );
    expect(await worker.run('typescript', script, { call })).toEqual(ok(50));
    expect(most).toBe(6);
  });

  it('answers over 40 MB together arrive when the script takes them', async () => {
    const script = typescript(
      'let sum = 0; const all = []; for (let i = 0; i < 12; i++) all.push(ctx.request("GET", "/").then((text: string) => { sum += text.length; }));\nawait Promise.all(all);\nreturn sum;',
    );
    const call = (): Json => 'x'.repeat(8_000_000);
    expect(await worker.run('typescript', script, { call })).toEqual(ok(96_000_000));
  });

  it('a waiting request does not hold back log texts and times', async () => {
    const { calls, call } = recorder();
    const script = typescript(
      'for (let i = 0; i < 20; i++) void ctx.request("GET", "/");\nconsole.log("a");\nawait ctx.sleep(1);\nreturn 1;',
    );
    const result = await worker.run('typescript', script, {
      call: (message) =>
        message.name === 'request' ? new Promise<Json>(() => undefined) : call(message),
    });
    expect(result).toEqual(ok(1));
    expect(calls).toEqual([
      { name: 'log', text: 'a' },
      { name: 'sleep', ms: 1 },
    ]);
  });

  it('an abort ends the requests that wait', async () => {
    const controller = new AbortController();
    const started: (() => void)[] = [];
    const script = typescript(
      'const all = []; for (let i = 0; i < 50; i++) all.push(ctx.request("GET", "/"));\nawait Promise.all(all);',
    );
    const running = worker.run('typescript', script, {
      signal: controller.signal,
      call: () =>
        new Promise<Json>((resolve) => {
          started.push(() => {
            resolve(1);
          });
          if (started.length === 6) {
            controller.abort();
          }
        }),
    });
    expect(await running).toMatchObject({ reason: 'cancelled' });
    started.forEach((finish) => {
      finish();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toHaveLength(6);
  });

  it.each(
    both(
      'return (await ctx.request("GET", "/")).length;',
      'return len(await ctx.request("GET", "/"))',
    ),
  )(
    'takes the biggest answer that is allowed, and refuses a bigger one: %s',
    async (language, script) => {
      const most = SCRIPT_LIMITS.answerBytes;
      const list = Array.from({ length: Math.floor(most / 1003) }, () => 'x'.repeat(1000));
      const tooBig = [...list, 'x'.repeat(2000)];
      expect(await worker.run(language, script, { call: () => list })).toEqual(ok(list.length));
      expect(await worker.run(language, script, { call: () => tooBig })).toMatchObject({
        reason: 'failed',
        message: expect.stringContaining('too big') as string,
      });
    },
  );

  it.each(
    ['x', '€'].flatMap((char) =>
      both(
        'return (await ctx.request("GET", "/")).length;',
        'return len(await ctx.request("GET", "/"))',
      ).map((test) => [char, ...test] as const),
    ),
  )('takes the biggest answer as one text of %s: %s', async (char, language, script) => {
    const length = Math.floor((SCRIPT_LIMITS.answerBytes - 2) / Buffer.byteLength(char));
    const call = (): Json => char.repeat(length);
    expect(await worker.run(language, script, { call })).toEqual(ok(length));
  });
});

describe('the end of the Worker', () => {
  const ENDLESS = { typescript: typescript('while (true) {}'), python: python('while True: pass') };
  const languages = ['typescript', 'python'] as const;
  let started = 0;
  let ended = 0;
  const count = (thread: Worker): void => {
    started++;
    thread.once('exit', () => {
      ended++;
    });
  };
  beforeEach(() => {
    started = 0;
    ended = 0;
    process.on('worker', count);
  });
  afterEach(() => {
    process.off('worker', count);
  });

  it.each(both('return 1;', 'return 1'))('after a normal end: %s', async (language, script) => {
    expect(await worker.run(language, script)).toEqual(ok(1));
    expect([started, ended]).toEqual([1, 1]);
  });

  it.each(languages)('after a cancel: %s', async (language) => {
    const signal = AbortSignal.timeout(300);
    const result = await worker.run(language, ENDLESS[language], { signal });
    expect(result).toMatchObject({ reason: 'cancelled' });
    expect([started, ended]).toEqual([1, 1]);
  });

  it.each(languages)('after the time limit of a step: %s', async (language) => {
    const step = { id: 'a', type: 'script' as const, language, script: ENDLESS[language] };
    const workflow: Workflow = { id: 'w', title: 'W', steps: [{ ...step, timeoutMs: 300 }] };
    const { steps } = await runWorkflow(
      {
        send: () => Promise.reject(new Error('not used')),
        runScript: (...args) => runScript(worker.file, ...args),
        agree: () => Promise.resolve(false),
        progress: () => undefined,
        now: Date.now,
      },
      {
        workflow,
        hosts: [],
        values: {},
        uploads: new Map(),
        fields: fieldsOfWorkflow(workflow, undefined),
        signal: new AbortController().signal,
      },
    );
    expect(steps[0]?.error?.message).toBe('The step took longer than 0.3 seconds.');
    expect([started, ended]).toEqual([1, 1]);
  });
});

describe('packaging', () => {
  const read = (name: string): Promise<string> => readFile(path.join(ROOT, name), 'utf8');

  it('puts the Worker and both engines into the .vsix file', async () => {
    const ignore = (await read('.vscodeignore')).split('\n');
    for (const name of ['scriptWorker.mjs', 'quickjs.wasm', 'micropython.wasm']) {
      expect(ignore).toContain(`!dist/${name}`);
    }
  });

  it('has the license of the installed MicroPython', async () => {
    const pkg = JSON.parse(await read('package.json')) as { dependencies: Record<string, string> };
    const version = pkg.dependencies['@micropython/micropython-webassembly-pyscript'] ?? '';
    expect(await read(`licenses/micropython-${version}.txt`)).toContain('Damien P. George');
  });
});
