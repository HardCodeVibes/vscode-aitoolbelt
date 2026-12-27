// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Runs a TypeScript script with QuickJS (WebAssembly). The script sees only the built-ins of the
// language and "ctx". The driver below runs inside of QuickJS. Its only ways out are "send" and
// "helper": both take and give texts.

import { readFileSync } from 'node:fs';

import baseVariant from '@jitl/quickjs-wasmfile-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type CustomizeVariantOptions,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';

import { SCRIPT_LIMITS } from '../types';
import { Outbox } from './outbox';
import type { WorkerInput } from './protocol';
import type { WithoutTypes } from './removeTypes';
import removeTypesCode from './removeTypes.bundle';
import type { GiveAnswer } from './worker';

const STACK_BYTES = 512 * 1024;
/**
 * The memory of the WebAssembly file, in pages of 64 KB. This is the real limit for a script:
 * setMemoryLimit of QuickJS counts only a part of what a script uses. It has space for the
 * engine, for a script with typescriptBytes, and for the copies while a big answer is read.
 */
const FIRST_PAGES = 256;
const MOST_PAGES = 1536;
/** Characters of a script without its types. A normal one is about as long as the script. */
const MAX_CODE_LENGTH = 2 * SCRIPT_LIMITS.scriptBytes;

/** The types of Node.js do not have this part of WebAssembly. */
const { WebAssembly: webAssembly } = globalThis as unknown as {
  WebAssembly: { Memory: new (size: { initial: number; maximum: number }) => object };
};
const TYPES_MODULE = '@vscode-aitoolbelt/workflow';

// The script can change every built-in object. So the driver takes what it needs before the script
// starts, and later uses no method of an object that the script can reach.
const DRIVER = `(function (send, helper, inputText, typesModule, maxError, maxText, maxLog) {
  'use strict';
  const { parse, stringify } = JSON;
  const { apply } = Reflect;
  const { defineProperty, hasOwn, keys } = Object;
  const { then } = Promise.prototype;
  const { slice } = String.prototype;
  const P = Promise, E = Error, S = String;
  const waiting = { __proto__: null };
  const input = parse(inputText);
  const { secrets } = input;

  // A big text must not leave the engine: see CallAnswer in protocol.ts.
  const say = (kind, text) => {
    if (text.length > maxText) {
      if (kind === 'D') {
        return send('T');
      }
      if (kind === 'N') {
        return send('N{"name":"log","text":"A debug value over 1 MB is left out."}');
      }
      throw new E('One call can have at most 1 MB of data.');
    }
    return send(kind + text);
  };
  const cut = (text, size = maxError) => apply(slice, text, [0, size]);
  const noNaN = (key, value) => {
    if (typeof value === 'number' && value - value !== 0) {
      throw new E('NaN and Infinity are not allowed.');
    }
    return value;
  };
  const textOf = (error) => {
    try {
      if (typeof error === 'object' && error !== null && typeof error.message === 'string') {
        const { name, message } = error;
        return typeof name === 'string' && name !== '' && name !== 'Error'
          ? name + ': ' + message
          : message;
      }
      return S(error);
    } catch {
      return 'Unknown error.';
    }
  };
  const fail = (error) => {
    let stack = '';
    try {
      stack = S(error.stack);
    } catch {
      // Not every value has a stack.
    }
    say('F', stringify({ message: cut(textOf(error)), stack: cut(stack) }));
  };
  const done = (value) => {
    let text;
    try {
      text = value === undefined ? 'null' : stringify(value, noNaN);
    } catch (error) {
      const problem = textOf(error);
      const isMemory = problem === 'InternalError: out of memory';
      say(isMemory ? 'T' : 'B', stringify(cut(problem)));
      return;
    }
    if (text === undefined) {
      say('B', '"A function or a symbol is not possible."');
    } else {
      say('D', text);
    }
  };

  const needText = (value, what) => {
    if (typeof value !== 'string') {
      throw new E(what + ' must be a text.');
    }
    return value;
  };
  const help = (name, text) => {
    if (needText(text, 'The value').length > maxText) {
      throw new E('The value can have at most 1 MB.');
    }
    return helper(name, text);
  };
  const needEncoding = (value) => {
    if (value !== 'hex' && value !== 'base64') {
      throw new E('The encoding must be "hex" or "base64".');
    }
    return value;
  };
  const call = (message) => {
    // Made here, because here the stack has the line of the script.
    const problem = new E('');
    const id = say('C', stringify(message, noNaN));
    if (typeof id === 'string') {
      throw new E(id);
    }
    return new P((resolve, reject) => {
      waiting[id] = { resolve, reject, problem };
    });
  };
  const answer = (id, ok, text) => {
    const { resolve, reject, problem } = waiting[id];
    delete waiting[id];
    if (ok) {
      let value;
      try {
        value = parse(text);
      } catch {
        problem.message = 'The answer does not fit into the memory of the script.';
        reject(problem);
        return;
      }
      resolve(value);
    } else {
      problem.message = parse(text);
      reject(problem);
    }
  };

  const log = (...parts) => {
    let text = '';
    for (let i = 0; i < parts.length; i++) {
      let part = parts[i];
      if (typeof part !== 'string') {
        try {
          part = part instanceof E ? textOf(part) : (stringify(part) ?? S(part));
        } catch {
          part = textOf(part);
        }
      }
      text += (i === 0 ? '' : ' ') + part;
    }
    say('N', stringify({ name: 'log', text: cut(text, maxLog) }));
  };
  globalThis.console = { log, info: log, warn: log, error: log, debug: log };

  const ctx = {
    steps: input.steps,
    values: input.values,
    request(method, address, options) {
      const { headers, body } = options ?? {};
      const message = {
        name: 'request',
        method: needText(method, 'The method'),
        address: needText(address, 'The address'),
        options: { body },
      };
      if (headers !== undefined && headers !== null) {
        const texts = { __proto__: null };
        const names = keys(headers);
        for (let i = 0; i < names.length; i++) {
          texts[names[i]] = S(headers[names[i]]);
        }
        message.options.headers = texts;
      }
      return call(message);
    },
    debug(name, value) {
      say('N', stringify({ name: 'debug', key: S(name), value: value ?? null }, noNaN));
    },
    fail(text) {
      const message = cut(S(text));
      say('F', stringify({ message }));
      throw new E(message);
    },
    sleep(ms) {
      if (typeof ms !== 'number' || !(ms >= 0)) {
        throw new E('The time must be a number of milliseconds.');
      }
      return call({ name: 'sleep', ms });
    },
    secret(name) {
      if (typeof name !== 'string' || !hasOwn(secrets, name)) {
        throw new E('The secret "' + S(name) + '" is not in "fields" of this workflow.');
      }
      return secrets[name];
    },
    uuid: () => helper('uuid', ''),
    base64: {
      encode: (text) => help('toBase64', text),
      decode: (text) => help('fromBase64', text),
    },
    url: { encode: encodeURIComponent, decode: decodeURIComponent },
    hash(algorithm, text, encoding = 'hex') {
      return call({
        name: 'hash',
        algorithm: needText(algorithm, 'The algorithm'),
        text: needText(text, 'The value'),
        encoding: needEncoding(encoding),
      });
    },
    hmac(algorithm, key, text, encoding = 'hex') {
      return call({
        name: 'hmac',
        algorithm: needText(algorithm, 'The algorithm'),
        key: typeof key === 'string' ? key : { secret: needText(key?.secret, 'The key') },
        text: needText(text, 'The value'),
        encoding: needEncoding(encoding),
      });
    },
  };

  const load = (name) => {
    if (name !== typesModule) {
      throw new E('A script cannot import "' + S(name) + '". Only "ctx" is there.');
    }
    return {};
  };
  const run = (script) => {
    try {
      const exported = {};
      script(exported, load);
      const { execute } = exported;
      if (typeof execute !== 'function') {
        throw new E('The script needs "export async function execute(ctx)".');
      }
      const result = execute(ctx);
      let isPromise = true;
      try {
        // Without this, "then" asks the script which class makes the next promise.
        defineProperty(result, 'constructor', { value: undefined });
        apply(then, result, [done, fail]);
      } catch {
        isPromise = false;
      }
      if (!isPromise) {
        done(result);
      }
    } catch (error) {
      fail(error);
    }
  };
  return { run, answer, fail };
})`;

const HELPERS: Record<string, (text: string) => string> = {
  uuid: () => crypto.randomUUID(),
  toBase64: (text) => Buffer.from(text, 'utf8').toString('base64'),
  // Reads the URL form of Base64 too.
  fromBase64: (text) => Buffer.from(text, 'base64').toString('utf8'),
};

/** An own runtime: nothing in it can reach another one. */
function newContext(engine: QuickJSWASMModule): { runtime: QuickJSRuntime; vm: QuickJSContext } {
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(SCRIPT_LIMITS.typescriptBytes);
  runtime.setMaxStackSize(STACK_BYTES);
  return { runtime, vm: runtime.newContext() };
}

/** Runs sucrase in an own engine that is gone before the script starts. */
function toJavaScript(engine: QuickJSWASMModule, script: string): WithoutTypes {
  const { runtime, vm } = newContext(engine);
  vm.unwrapResult(vm.evalCode(removeTypesCode, 'removeTypes.js')).dispose();
  const removeTypes = vm.getProp(vm.global, 'removeTypes');
  const text = vm.newString(script);
  const result = vm.callFunction(
    removeTypes,
    vm.undefined,
    text,
    vm.newNumber(MAX_CODE_LENGTH),
    vm.newNumber(SCRIPT_LIMITS.errorLength),
  );
  if (result.error !== undefined) {
    // No memory for the message. The engine is not used again, so nothing must be cleaned.
    return { message: 'The script is too big without its types.' };
  }
  const json = vm.getString(result.value);
  [text, result.value, removeTypes, vm, runtime].forEach((part) => {
    part.dispose();
  });
  return JSON.parse(json) as WithoutTypes;
}

function newDriver(
  vm: QuickJSContext,
  outbox: Outbox,
  input: string,
): Record<'run' | 'answer' | 'fail', QuickJSHandle> {
  const send = vm.newFunction('send', (text) => {
    const id = outbox.say(vm.getString(text));
    return typeof id === 'number' ? vm.newNumber(id) : vm.newString(id);
  });
  const helper = vm.newFunction('helper', (name, text) =>
    vm.newString(HELPERS[vm.getString(name)]?.(vm.getString(text)) ?? ''),
  );
  const driver = vm.unwrapResult(
    vm.callFunction(
      vm.unwrapResult(vm.evalCode(DRIVER, 'driver.js')),
      vm.undefined,
      send,
      helper,
      vm.newString(input),
      vm.newString(TYPES_MODULE),
      vm.newNumber(SCRIPT_LIMITS.errorLength),
      vm.newNumber(SCRIPT_LIMITS.resultBytes),
      vm.newNumber(SCRIPT_LIMITS.debugBytes),
    ),
  );
  return {
    run: vm.getProp(driver, 'run'),
    answer: vm.getProp(driver, 'answer'),
    fail: vm.getProp(driver, 'fail'),
  };
}

export async function startTypeScript(
  job: WorkerInput,
): Promise<{ answer: GiveAnswer; outbox: Outbox }> {
  const outbox = new Outbox('first');
  const file = readFileSync(job.wasmFile);
  const wasmBinary = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  const wasmMemory = new webAssembly.Memory({ initial: FIRST_PAGES, maximum: MOST_PAGES });
  const options = { wasmBinary, wasmMemory } as CustomizeVariantOptions;
  const engine = await newQuickJSWASMModuleFromVariant(newVariant(baseVariant, options));
  const plain = toJavaScript(engine, job.script);
  if ('message' in plain) {
    outbox.end({ type: 'failed', ...plain });
    return { outbox, answer: () => undefined };
  }
  const { runtime, vm } = newContext(engine);

  /** Runs a function of the driver, then everything that waited for it. */
  const enter = (work: () => ReturnType<QuickJSContext['callFunction']>): void => {
    try {
      const result = work();
      const jobs = result.error === undefined ? runtime.executePendingJobs() : result;
      if (jobs.error !== undefined) {
        outbox.end({ type: 'broken', message: 'The script stopped its own engine.' });
      } else if (!outbox.waiting) {
        const message = 'The script waits for something that never comes.';
        outbox.end({ type: 'failed', message });
      }
    } catch (error) {
      outbox.stopped(error);
    }
  };

  const driver = newDriver(vm, outbox, job.input);
  const script = vm.evalCode(`(function(exports,require){${plain.code}\n})`, 'step.ts');
  // An error is mostly a syntax error that sucrase does not find. But code of the script can run here
  // too: sucrase reads "<!--" as operators and QuickJS as a comment, so a script can close the
  // function around it. That code sees no more than execute does. Its error can be any object with
  // texts of any length, so the driver reads and cuts it inside of the engine.
  enter(() =>
    script.error === undefined
      ? vm.callFunction(driver.run, vm.undefined, script.value)
      : vm.callFunction(driver.fail, vm.undefined, script.error),
  );
  return {
    outbox,
    answer: (id, ok, json) => {
      enter(() => {
        const text = vm.newString(new TextDecoder().decode(json));
        const flag = ok ? vm.true : vm.false;
        const result = vm.callFunction(driver.answer, vm.undefined, vm.newNumber(id), flag, text);
        // Else all answers stay in the memory of the script.
        text.dispose();
        return result;
      });
    },
  };
}
