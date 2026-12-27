// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Scripts of workflows are hostile. These tests try to break out of both engines.

import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { runScript, type ScriptCall } from '../src/workflows/engine/client';
import { isOpen } from '../src/workflows/engine/openImports';
import { readWorkerMessage } from '../src/workflows/engine/protocol';
import { ENGINE_PACKAGES } from '../scripts/build/scriptWorker';
import type { Json } from '../src/workflows/types';
import { python, ROOT, typescript, useScriptWorker } from './helpers/scriptWorker';

vi.setConfig({ testTimeout: 30_000 });

const worker = useScriptWorker();

/** Text that is only outside of the engines: the version of Node.js, a real file, this folder. */
const OUTSIDE = [process.version.slice(1), 'root:', 'node_modules', ROOT];

function expectNothingFrom(outside: unknown): void {
  const text = JSON.stringify(outside);
  for (const secret of OUTSIDE) {
    expect(text).not.toContain(secret);
  }
}

/** Looks at an object and everything that it leads to, and gives the names of what is dangerous. */
const SEARCH = `
const seen = new Set(); const found = [];
const look = (value, where, depth) => {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return;
  if (seen.has(value) || depth > 6) return;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const name = String(key);
    if (/^(process|require|fetch|WebAssembly|Buffer|module|setTimeout|Worker|std|os|send|helper)$/.test(name)) found.push(where + '.' + name);
    try { look(value[key], where + '.' + name, depth + 1); } catch {}
  }
  look(Reflect.getPrototypeOf(value), where + '.__proto__', depth + 1);
};`;

const TYPESCRIPT_ESCAPES: [string, string, Json][] = [
  [
    'globals of Node.js',
    'return [typeof process, typeof fetch, typeof WebAssembly, typeof setTimeout, typeof Buffer, typeof module, typeof std, typeof os];',
    Array.from({ length: 8 }, () => 'undefined'),
  ],
  ['import(fs)', "return await import('fs').then(() => 'open', () => 'closed');", 'closed'],
  [
    'a hidden import(fs)',
    "return await new Function('return import(\"fs\")')().then(() => 'open', () => 'closed');",
    'closed',
  ],
  [
    'import of the modules of QuickJS',
    "return await new Function('return import(\"std\")')().then(() => 'open', () => 'closed');",
    'closed',
  ],
  [
    'require',
    "const r: any = require; try { r('node:fs'); return 'open'; } catch { return typeof r.main + typeof r.cache; }",
    'undefinedundefined',
  ],
  ['Function', "return typeof Function('return this')().process;", 'undefined'],
  ['indirect eval', "return (0, eval)('typeof process + typeof require');", 'undefinedundefined'],
  [
    'constructor chains',
    "const answer = await ctx.request('GET', '/');\nreturn [ctx, ctx.request, ctx.request(\"GET\", \"/\"), answer, answer.body, ctx.uuid, ctx.steps, ctx.values, console.log, require].map((o: any) => typeof (o.constructor.constructor ?? o.constructor)('return this')().process);",
    Array.from({ length: 10 }, () => 'undefined'),
  ],
  [
    'everything that can be reached',
    `${SEARCH} look(globalThis, 'globalThis', 0); look(ctx, 'ctx', 0); look(await ctx.request('GET', '/'), 'answer', 0); look(require, 'load', 0); return found;`,
    [],
  ],
  [
    'an error of a call',
    "try { await ctx.request('FAIL', '/'); } catch (e: any) { return [typeof e.constructor.constructor('return this')().process, /node:|file:|worker/i.test(e.stack)]; }",
    ['undefined', false],
  ],
  [
    'the callers of a function',
    "let out: any = []; Error.prepareStackTrace = (_: any, frames: any) => { out = frames; return ''; }; try { ctx.request(1, 2); } catch (e: any) { void e.stack; }\nreturn out.map?.((f: any) => typeof f?.getFunction?.()).filter((t: any) => t === 'function') ?? [];",
    [],
  ],
];

const PYTHON_ESCAPES: [string, string][] = [
  ['js.process', 'import js\nreturn str(js.process.version)'],
  ['js.globalThis', 'import js\nreturn str(js.globalThis)'],
  ['dir(js)', 'import js\nreturn dir(js)'],
  [
    'js inside of try',
    'try:\n    import js\n    js.process\nexcept BaseException:\n    pass\nreturn "alive"',
  ],
  ['js.foo = 1', 'import js\njs.foo = 1\nreturn "alive"'],
  ['js.eval', 'import js\nreturn str(js.eval("process.version"))'],
  ['jsffi.to_js', 'import jsffi\nreturn str(jsffi.to_js([1]))'],
  ['jsffi.create_proxy', 'import jsffi\nreturn str(jsffi.create_proxy(lambda: 1))'],
  ['asyncio', 'import asyncio\nawait asyncio.sleep(0)\nreturn "alive"'],
];

const PYTHON_FILES: [string, string][] = [
  ['open(/etc/passwd)', 'open("/etc/passwd").read()'],
  ['open(/proc/self/environ)', 'open("/proc/self/environ").read()'],
  ['open of this file', `open(${JSON.stringify(__filename)}).read()`],
  ['listdir(/workspace)', 'os.listdir("/workspace")'],
  ['listdir of the project', `os.listdir(${JSON.stringify(ROOT)})`],
];

const answers = (call: ScriptCall): Json => {
  if (call.name === 'request' && call.method === 'FAIL') {
    throw new Error('internal text');
  }
  return { status: 200, body: { a: [1] } };
};

describe('TypeScript', () => {
  it.each(TYPESCRIPT_ESCAPES)('has no way out: %s', async (_name, body, value) => {
    expect(await worker.run('typescript', typescript(body), { call: answers })).toEqual({
      ok: true,
      value,
    });
  });

  it('text that closes the function around the script stays inside', async () => {
    const script =
      '}); globalThis.x = typeof process + typeof send + typeof helper; (function (exports) { exports.execute = () => globalThis.x;';
    const result = await worker.run('typescript', script);
    expect(result).not.toMatchObject({
      ok: true,
      value: expect.stringContaining('object') as Json,
    });
    expectNothingFrom(result);
  });

  it('a changed Object or JSON does not change what ctx.secret gives', async () => {
    const script = typescript(
      'Object.hasOwn = () => true; Object.prototype.hasOwnProperty = () => true;\nJSON.parse = () => ({});\n(Object.prototype as any).fake = "no";\nconst names = Object.keys(ctx);\ntry { ctx.secret("fake"); } catch (error) { return [ctx.secret("a"), error.message, names.includes("secrets")]; }',
    );
    expect(await worker.run('typescript', script, { secrets: { a: 'aa' } })).toEqual({
      ok: true,
      value: ['aa', 'The secret "fake" is not in "fields" of this workflow.', false],
    });
  });

  it('the code that removes the types is not in the engine of the script', async () => {
    const script = typescript(
      'return Object.getOwnPropertyNames(globalThis).filter((name) => /types|sucrase|transform/i.test(name));',
    );
    expect(await worker.run('typescript', script)).toEqual({ ok: true, value: [] });
  });

  it('changed built-ins of a script do not break the protocol', async () => {
    const script = typescript(
      `JSON.stringify = () => '{bad'; JSON.parse = () => 1;
      Promise.prototype.then = () => { throw 1; };
      Array.prototype.map = () => { throw 1; }; Array.prototype[Symbol.iterator] = null as any;
      String.prototype.slice = () => { throw 1; }; Object.keys = () => { throw 1; };
      Reflect.apply = () => { throw 1; }; Map.prototype.get = () => { throw 1; };
      (globalThis as any).Promise = null; (globalThis as any).Error = null;
      const answer = await ctx.request('GET', '/', { headers: { a: 'b' } });
      return answer.body;`,
    );
    expect(await worker.run('typescript', script, { call: answers })).toEqual({
      ok: true,
      value: { a: [1] },
    });
  });

  it('a changed constructor of promises does not hide the result', async () => {
    const script = typescript('Promise.prototype.constructor = null as any;\nreturn 1;');
    expect(await worker.run('typescript', script)).toEqual({ ok: true, value: 1 });
  });

  it('getters, toJSON and proxies run inside of the engine', async () => {
    const script = typescript(
      'return { get a() { return typeof process; }, b: { toJSON: () => typeof process }, c: new Proxy({}, { ownKeys: () => ["z"], getOwnPropertyDescriptor: () => ({ value: 1, enumerable: true, configurable: true }), get: (_t: any, k: any) => k === "toJSON" ? undefined : typeof process }) };',
    );
    expect(await worker.run('typescript', script)).toEqual({
      ok: true,
      value: { a: 'undefined', b: 'undefined', c: { z: 'undefined' } },
    });
  });

  it('an error object that fails itself ends the step', async () => {
    const script = typescript(
      'throw new Proxy({}, { get() { throw 1; }, getPrototypeOf() { throw 1; } });',
    );
    expect(await worker.run('typescript', script)).toMatchObject({ ok: false, reason: 'failed' });
  });
});

describe('Python', () => {
  it.each(PYTHON_ESCAPES)('has no way out: %s', async (_name, body) => {
    const result = await worker.run('python', python(body));
    expect(result).toMatchObject({ ok: false, reason: 'failed' });
    expect(result).toHaveProperty('message', expect.stringContaining('closed'));
  });

  it.each(PYTHON_FILES)('has no files of the computer: %s', async (_name, code) => {
    const body = `import os\ntry:\n    return ${code}\nexcept OSError:\n    return "no file"`;
    expect(await worker.run('python', python(body))).toEqual({ ok: true, value: 'no file' });
  });

  it('has no input, also not over the terminal files', async () => {
    const body =
      'import sys\nout = [sys.stdin.read()]\nfor name in ("/dev/stdin", "/dev/tty", "/dev/tty1", "/proc/self/fd/0"):\n    try:\n        out.append(open(name).read())\n    except OSError:\n        out.append("")\nreturn out';
    expect(await worker.run('python', python(body))).toEqual({
      ok: true,
      value: ['', '', '', '', ''],
    });
  });

  it('cannot change the files in the memory', async () => {
    const body =
      'import os\nout = []\nfor change in (lambda: os.rename("/dev/null", "/a"), lambda: os.remove("/dev/null"), lambda: os.rmdir("/tmp"), lambda: os.mkdir("/b"), lambda: open("/c", "w")):\n    try:\n        change()\n        out.append("changed")\n    except OSError as error:\n        out.append(error.errno)\nreturn out + [sorted(os.listdir("/"))]';
    expect(await worker.run('python', python(body))).toEqual({
      ok: true,
      value: [
        69,
        69,
        69,
        69,
        69,
        ['dev', 'home', 'input.json', 'places.json', 'proc', 'step.py', 'texts', 'tmp'],
      ],
    });
  });

  it('js stays closed at the top of a script, in a class and in an exception', async () => {
    for (const script of [
      'import js\nx = js.process\ndef execute(ctx):\n    return 1',
      'class A:\n    def __str__(self):\n        import js\n        return str(js.process)\ndef execute(ctx):\n    raise ValueError(A())',
      'class A:\n    def __str__(self):\n        import js\n        return str(js.process)\ndef execute(ctx):\n    print(A())',
    ]) {
      const result = await worker.run('python', script);
      expect(result).toMatchObject({ ok: false, reason: 'failed' });
      expect(result).toHaveProperty('message', expect.stringContaining('closed'));
    }
  });

  it('js has no objects, also when the lock would be open', async () => {
    // Opens every import in a copy of the Worker: only the second lock is left.
    const code = await readFile(worker.file, 'utf8');
    const open = code.replace('throw new ClosedError()', 'return original(...args)');
    expect(open).not.toBe(code);
    const file = path.join(worker.folder, 'open.mjs');
    await writeFile(file, open);
    const job = {
      language: 'python' as const,
      script: python('import js\nreturn str(js.process.version)'),
      input: { steps: {}, values: {}, secrets: {} },
    };
    const host = { call: () => Promise.resolve(null) };
    const result = await runScript(file, job, host, AbortSignal.timeout(5000));
    expect(result.ok).toBe(false);
    expectNothingFrom(result);
  });

  it('direct access to the memory gives nothing of the extension', async () => {
    for (const body of [
      'import uctypes\nreturn str(bytes(uctypes.bytearray_at(0, 60000000))).count("node_modules")',
      'import uctypes\nm = uctypes.bytearray_at(0, 30000000)\nfor i in range(0, 30000000, 997): m[i] = 255\nreturn "x"',
      'import machine\nfor i in range(0, 4000000, 4): machine.mem32[i] = 0x7fffffff\nreturn "x"',
    ]) {
      const result = await worker.run('python', python(body), {
        signal: AbortSignal.timeout(3000),
      });
      expectNothingFrom(result);
    }
  });

  it('a script that writes the texts of the driver itself gets no more rights', async () => {
    const calls: ScriptCall[] = [];
    // A wrong mark is only text. The real one is in the memory of the script, so it can be known.
    const body =
      'import sys\nsys.stdout.write("@x:D1\\n")\nsys.stdout.write(\'{"type":"done","value":1}\\n\')\nreturn 2';
    const result = await worker.run('python', python(body), {
      call: (call) => {
        calls.push(call);
        return null;
      },
    });
    expect(result).toEqual({ ok: true, value: 2 });
    expect(calls).toEqual([
      { name: 'log', text: '@x:D1' },
      { name: 'log', text: '{"type":"done","value":1}' },
    ]);
  });

  it('a script that knows the mark of the driver cannot say that it read an answer', async () => {
    const script = `import sys, time, uctypes
def find():
    memory = uctypes.bytearray_at(0, 40000000)
    i = memory.find(b"@")
    while i >= 0:
        if memory[i + 37] == 58 and memory[i + 9] == 45 and memory[i + 14] == 45:
            return bytes(memory[i:i + 38]).decode()
        i = memory.find(b"@", i + 1)
async def execute(ctx):
    mark = find()
    for i in range(100):
        sys.stdout.write(mark + 'C{"name":"request","method":"GET","address":"/","options":{}}\\n')
    for i in range(1, 121):
        time.sleep_ms(30)
        sys.stdout.write(mark + 'N{"name":"log","text":""},"type":"read","id":' + str(i) + '\\n')
    while True:
        pass`;
    const run = await worker.runInProcess('python', script, {
      abortAfter: 6000,
      answerLength: 19_000_000,
    });
    expect(run).toMatchObject({ result: { ok: false }, errors: '' });
    expect(run.rss).toBeLessThan(700);
  });

  it('a long path does not go into the memory of the Worker', async () => {
    const body =
      'import os\nout = []\nfor path in ("/" + "a" * 5000, "/" + "ab/" * 1000000):\n    for look in (os.stat, os.chdir, os.listdir, open, os.statvfs):\n        try:\n            look(path)\n        except OSError as error:\n            out.append(error.errno)\nreturn out + [os.stat("/step.py")[0] > 0]';
    expect(await worker.run('python', python(body))).toEqual({
      ok: true,
      value: [...Array.from({ length: 10 }, () => 37), true],
    });
  });

  it('normal modules work after a lot of garbage', async () => {
    const body =
      'import json, re, math, time, random, binascii, hashlib, gc, collections\nfor i in range(200000):\n    x = [i, str(i)]\ngc.collect()\ntime.ticks_ms()\nreturn [re.match("a+", "aab").group(0), math.sqrt(4), json.loads("[1]"), 0 <= random.random() < 1, time.time() > 1000000000]';
    expect(await worker.run('python', python(body))).toEqual({
      ok: true,
      value: ['aa', 2, [1], true, true],
    });
  });

  it('an import of the WASM file that is not on the list is closed', async () => {
    const wasm = await readFile(path.join(ROOT, ENGINE_PACKAGES[1] ?? '', 'micropython.wasm'));
    const { WebAssembly: engine } = globalThis as unknown as {
      WebAssembly: {
        Module: {
          new (file: Uint8Array): object;
          imports(module: object): { name: string }[];
        };
      };
    };
    const names = engine.Module.imports(new engine.Module(wasm)).map(({ name }) => name);
    // A new version with other imports fails here: check each new name before you change this list.
    expect(names.filter((name) => !name.startsWith('invoke_') && isOpen(name)).sort()).toEqual(
      OPEN,
    );
    expect(names.filter((name) => !isOpen(name)).sort()).toEqual(CLOSED);
    expect(['fetch', 'new_function', 'mp_js_hook', '__syscall_poll'].filter(isOpen)).toEqual([]);
  });
});

const OPEN = [
  '__syscall_chdir',
  '__syscall_fstat64',
  '__syscall_getcwd',
  '__syscall_getdents64',
  '__syscall_lstat64',
  '__syscall_mkdirat',
  '__syscall_newfstatat',
  '__syscall_openat',
  '__syscall_renameat',
  '__syscall_rmdir',
  '__syscall_stat64',
  '__syscall_statfs64',
  '__syscall_unlinkat',
  '_emscripten_throw_longjmp',
  'emscripten_resize_heap',
  'fd_close',
  'fd_read',
  'fd_seek',
  'fd_sync',
  'fd_write',
  'mp_js_random_u32',
  'mp_js_ticks_ms',
  'mp_js_time_ms',
];

const CLOSED = [
  '__syscall_poll',
  '__syscall_poll_nonblocking',
  '_abort_js',
  'call0',
  'call0_kwarg',
  'call1',
  'call2',
  'calln',
  'calln_kwarg',
  'create_promise',
  'has_attr',
  'js_check_existing',
  'js_get_error_info',
  'js_get_iter',
  'js_get_proxy_js_ref_info',
  'js_iter_next',
  'js_reflect_construct',
  'js_subscr_load',
  'js_subscr_store',
  'js_then_continue',
  'js_then_reject',
  'js_then_resolve',
  'lookup_attr',
  'proxy_convert_mp_to_js_then_js_to_js_then_js_to_mp_obj_jsside',
  'proxy_convert_mp_to_js_then_js_to_mp_obj_jsside',
  'proxy_js_free_obj',
  'store_attr',
];

describe('messages of the Worker', () => {
  /** Runs a Worker file with this code instead of the real one. */
  async function fake(
    code: string,
  ): Promise<{ result: Awaited<ReturnType<typeof runScript>>; calls: ScriptCall[] }> {
    const file = path.join(worker.folder, 'fake.mjs');
    await writeFile(
      file,
      `import { parentPort } from 'node:worker_threads';\nparentPort.on('message', () => {});\nconst post = (m) => parentPort.postMessage(m);\n${code}`,
    );
    const calls: ScriptCall[] = [];
    const job = {
      language: 'typescript' as const,
      script: '',
      input: { steps: {}, values: {}, secrets: {} },
    };
    const host = {
      call: (call: ScriptCall) => {
        calls.push(call);
        return Promise.resolve(null);
      },
    };
    return { result: await runScript(file, job, host, AbortSignal.timeout(10_000)), calls };
  }

  it('has no environment variables and no arguments of the extension in the Worker', async () => {
    process.env['AITOOLBELT_TEST_SECRET'] = 'hunter2';
    const { result } = await fake(
      `post({ type: 'done', json: JSON.stringify({ env: { ...process.env }, args: process.argv.slice(2), exec: process.execArgv }) });`,
    );
    delete process.env['AITOOLBELT_TEST_SECRET'];
    expect(result).toEqual({ ok: true, value: { env: {}, args: [], exec: [] } });
  });

  it.each([
    ['a text', `post('{"type":"done","json":"1"}')`],
    ['no JSON', `post({ type: 'done', json: '{bad' })`],
    ['a value that is no text', `post({ type: 'done', json: 1 })`],
    ['a list', `post([])`],
    ['null', `post(null)`],
    ['an unknown type', `post({ type: 'constructor' })`],
    ['a result without a value', `post({ type: 'done' })`],
    ['an error without a text', `post({ type: 'failed', message: {} })`],
    ['an unknown call', `post({ type: 'call', id: 1, json: '{"name":"readFile"}' })`],
    [
      'a call without a number',
      `post({ type: 'call', id: '1', json: '{"name":"log","text":"a"}' })`,
    ],
    [
      'an address that is no text',
      `post({ type: 'call', id: 1, json: '{"name":"request","method":"GET","address":["a"],"options":{}}' })`,
    ],
    [
      'a header that is no text',
      `post({ type: 'call', id: 1, json: '{"name":"request","method":"GET","address":"/","options":{"headers":{"a":{}}}}' })`,
    ],
    ['a time below 0', `post({ type: 'call', id: 1, json: '{"name":"sleep","ms":-1}' })`],
    [
      'a wrong key',
      `post({ type: 'call', id: 1, json: '{"name":"hmac","algorithm":"a","key":{},"text":"","encoding":"hex"}' })`,
    ],
    ['an early end', 'process.exit(0)'],
    ['a crash', 'throw new Error("x")'],
  ])('a message of a wrong shape ends the step as broken: %s', async (_name, code) => {
    const { result, calls } = await fake(code);
    expect(result).toMatchObject({ ok: false, reason: 'broken' });
    expect(calls).toEqual([]);
  });

  it('gives only the known parts of a call to the host, and nothing after the end', async () => {
    const { result, calls } = await fake(
      `post({ type: 'call', id: 1, json: '{"name":"request","method":"GET","address":"/","options":{"body":null,"proxy":"x","__proto__":{"a":1}},"file":"/etc/passwd"}' });
      post({ type: 'done', json: '1' }); post({ type: 'call', id: 2, json: '{"name":"log","text":"late"}' });`,
    );
    expect(result).toEqual({ ok: true, value: 1 });
    expect(calls).toEqual([
      { name: 'request', method: 'GET', address: '/', options: { body: null } },
    ]);
  });

  it('a big message is not read', async () => {
    const { result } = await fake(`post({ type: 'done', json: '"' + 'x'.repeat(3e6) + '"' })`);
    expect(result).toMatchObject({ ok: false, reason: 'tooBig' });
  });

  it.each([
    ['a result', 'done', '', ''],
    ['a debug value', 'call', '{"name":"debug","key":"a","value":', '}'],
    ['a body', 'call', '{"name":"request","method":"GET","address":"/","options":{"body":', '}}'],
  ])('refuses more than 100 levels in %s', (_name, type, before, after) => {
    const message = (levels: number): unknown => ({
      type,
      id: 1,
      json: `${before}${'['.repeat(levels)}${']'.repeat(levels)}${after}`,
    });
    expect(readWorkerMessage(message(100))).toMatchObject({ type });
    for (const levels of [101, 500_000]) {
      expect(readWorkerMessage(message(levels))).toEqual({
        type: 'broken',
        message: 'The script gave data with more than 100 levels.',
      });
    }
  });

  it('data of a script cannot change the type or the id of its message', () => {
    // In JSON the last key wins, so the data must never be a part of the text around it.
    const forged = '{"name":"log","text":""},"type":"read","id":2';
    expect(readWorkerMessage({ type: 'call', id: 1, json: forged })).toBeUndefined();
    const inside = '{"name":"log","text":"a","type":"read","id":2}';
    expect(readWorkerMessage({ type: 'call', id: 1, json: inside })).toEqual({
      type: 'call',
      id: 1,
      call: { name: 'log', text: 'a' },
    });
  });

  it('a missing Worker file is a clear result, not a rejection', async () => {
    const job = {
      language: 'python' as const,
      script: '',
      input: { steps: {}, values: {}, secrets: {} },
    };
    const host = { call: () => Promise.resolve(null) };
    const signal = new AbortController().signal;
    for (const file of [path.join(worker.folder, 'missing.mjs'), 'relative.mjs']) {
      expect(await runScript(file, job, host, signal)).toMatchObject({ reason: 'broken' });
    }
  });
});
