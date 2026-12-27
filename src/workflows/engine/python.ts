// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Runs a Python script with MicroPython (WebAssembly). MicroPython is not isolated as it comes: its
// modules "js" and "jsffi" reach every object of Node.js. So the imports of the WebAssembly file are
// wrapped. From the moment the script starts, only the functions in isOpen() work.
// The driver below runs inside of MicroPython. It talks with texts on the standard output.

import { loadMicroPython } from '@micropython/micropython-webassembly-pyscript/micropython.mjs';

import { SCRIPT_LIMITS } from '../types';
import { splitLongTexts } from './longTexts';
import { isOpen } from './openImports';
import { Outbox } from './outbox';
import type { WorkerInput } from './protocol';
import type { GiveAnswer } from './worker';

const CALL_STACK_BYTES = 64 * 1024;
/** The heap of the script, and the memory of MicroPython itself. It must not grow over this. */
const MAX_MEMORY_BYTES = 2 * SCRIPT_LIMITS.pythonBytes;
/** Error number of WebAssembly programs for "Read-only file system". */
const READ_ONLY = 69;
/** Error number for "File name too long". */
const TOO_LONG = 37;
const MAX_PATH_BYTES = 1024;
/** The longest text that MicroPython can copy into the JavaScript memory. */
const MAX_TEXT_BYTES = 64 * 1024;
/** Open functions that get a path, and which of their arguments it is. */
const PATH_ARGUMENTS: Record<string, number> = {
  __syscall_chdir: 0,
  __syscall_lstat64: 0,
  __syscall_stat64: 0,
  __syscall_statfs64: 0,
  __syscall_newfstatat: 1,
  __syscall_openat: 1,
};
/** O_CREAT of WebAssembly programs. */
const CREATE_FLAG = 0x40;
/** More than one message can have. So the outbox sees that a longer one is too big. */
const MAX_LINE_BYTES = SCRIPT_LIMITS.resultBytes + 1024;
const LINE_BREAK = 10;

class ClosedError extends Error {}

type Imports = Record<string, Record<string, unknown>>;

/** The part of WebAssembly that MicroPython uses. The types of Node.js do not have it. */
const { WebAssembly: engine } = globalThis as unknown as {
  WebAssembly: {
    instantiate(
      file: Uint8Array,
      imports: Imports,
    ): Promise<{ instance: { exports: Record<string, unknown> } }>;
  };
};

type Import = (...args: number[]) => unknown;

/** The standard output and the standard error output of MicroPython. */
class Output {
  memory: { buffer: ArrayBuffer } | undefined;
  /** The line that has no end yet. One buffer, because a script can write single bytes. */
  private line = Buffer.alloc(1024);
  private size = 0;
  private readonly onLine: (line: string) => void;

  constructor(onLine: (line: string) => void) {
    this.onLine = onLine;
  }

  /** "fd_write" of WebAssembly programs: a list of places and sizes in the memory. */
  write(list: number, count: number, writtenAt: number): number {
    const buffer = this.memory?.buffer ?? new ArrayBuffer(0);
    const numbers = new DataView(buffer);
    let written = 0;
    for (let i = 0; i < count; i++) {
      const start = numbers.getUint32(list + 8 * i, true);
      const size = numbers.getUint32(list + 8 * i + 4, true);
      this.add(Buffer.from(buffer, start, size));
      written += size;
    }
    numbers.setUint32(writtenAt, written, true);
    return 0;
  }

  private add(bytes: Buffer): void {
    let rest = bytes;
    for (let end = rest.indexOf(LINE_BREAK); end >= 0; end = rest.indexOf(LINE_BREAK)) {
      this.keep(rest.subarray(0, end));
      const line = this.line.toString('utf8', 0, this.size);
      this.size = 0;
      this.onLine(line);
      rest = rest.subarray(end + 1);
    }
    this.keep(rest);
  }

  /** A line without an end must not fill the memory of the computer. The rest is thrown away. */
  private keep(bytes: Buffer): void {
    const size = Math.min(this.size + bytes.length, MAX_LINE_BYTES);
    if (size > this.line.length) {
      const bigger = Buffer.alloc(Math.min(Math.max(size, 2 * this.line.length), MAX_LINE_BYTES));
      this.line.copy(bigger, 0, 0, this.size);
      this.line = bigger;
    }
    bytes.copy(this.line, this.size, 0, size - this.size);
    this.size = size;
  }
}

/** The rules for open functions that could fill the memory of the computer. */
function limited(name: string, original: Import, output: Output): Import {
  switch (name) {
    case 'emscripten_resize_heap':
      return (bytes = 0) => (bytes >>> 0 > MAX_MEMORY_BYTES ? 0 : original(bytes));
    // The files are in the JavaScript memory of the Worker. When a script fills it, Node.js can end
    // the extension host. So a script can read them, but not make or change one.
    case 'fd_write':
      return (stream = 0, list = 0, count = 0, writtenAt = 0) =>
        stream === 1 || stream === 2 ? output.write(list, count, writtenAt) : READ_ONLY;
    case '__syscall_openat':
      return (folder = 0, path = 0, flags = 0, ...rest) =>
        (flags & CREATE_FLAG) === 0 ? original(folder, path, flags, ...rest) : -READ_ONLY;
    case '__syscall_mkdirat':
    case '__syscall_renameat':
    case '__syscall_rmdir':
    case '__syscall_unlinkat':
      return () => -READ_ONLY;
    default:
      return original;
  }
}

/** A path is copied into the JavaScript memory of the Worker, so a long one must not get there. */
function withShortPath(name: string, original: Import, output: Output): Import {
  const place = PATH_ARGUMENTS[name];
  if (place === undefined) {
    return original;
  }
  return (...args) => {
    const start = args[place] ?? 0;
    const bytes = new Uint8Array(output.memory?.buffer ?? new ArrayBuffer(0));
    const hasEnd = bytes.subarray(start, start + MAX_PATH_BYTES).includes(0);
    return hasEnd ? original(...args) : -TOO_LONG;
  };
}

/**
 * All code of MicroPython outside of the engine makes its texts with a TextDecoder, or byte by byte
 * when they have at most 16 bytes. A script can replace each function of the driver and end it with an
 * error of any length, so for texts this is the only place where the limit always works. More would
 * fill the JavaScript memory of the Worker, and then Node.js can end the extension host. The other
 * thing that open imports keep in this memory is open files, see MAX_OPEN_FILES.
 */
class ShortTextDecoder extends TextDecoder {
  override decode(bytes: Uint8Array): string {
    return super.decode(bytes.subarray(0, MAX_TEXT_BYTES));
  }
}

/** Wraps the imports of the next WebAssembly file that loads, and limits its texts. */
class Lock {
  private closed = false;
  private readonly output: Output;

  constructor(output: Output) {
    this.output = output;
  }

  close(): void {
    this.closed = true;
  }

  async whileLoading<T>(load: () => Promise<T>): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- "call" below gives it its object.
    const { instantiate } = engine;
    const { TextDecoder: decoder } = globalThis;
    // MicroPython makes its decoder while it loads, and keeps it.
    globalThis.TextDecoder = ShortTextDecoder;
    engine.instantiate = async (file, imports) => {
      const loaded = await instantiate.call(engine, file, this.wrap(imports));
      this.output.memory = loaded.instance.exports['memory'] as { buffer: ArrayBuffer };
      return loaded;
    };
    try {
      return await load();
    } finally {
      engine.instantiate = instantiate;
      globalThis.TextDecoder = decoder;
    }
  }

  private wrap(imports: Imports): Imports {
    return Object.fromEntries(
      Object.entries(imports).map(([module, values]) => [
        module,
        Object.fromEntries(
          Object.entries(values).map(([name, value]) => [
            name,
            typeof value === 'function' ? this.guard(name, value as Import) : value,
          ]),
        ),
      ]),
    );
  }

  private guard(name: string, original: Import): Import {
    if (isOpen(name)) {
      return withShortPath(name, limited(name, original, this.output), this.output);
    }
    return (...args) => {
      if (this.closed) {
        throw new ClosedError();
      }
      return original(...args);
    };
  }
}

const DRIVER = `
def _setup(mark, max_error, max_log, max_text):
    import json, sys, io, binascii
    write, dump, load_json = print, json.dump, json.load
    output = sys.stdout
    open_file, compile_code, run_code, make_text = open, compile, exec, str
    print_exception, StringIO, is_a, kind_of = sys.print_exception, io.StringIO, isinstance, type
    Text, Whole, Real, Truth, Many, Fixed, Map = str, int, float, bool, list, tuple, dict
    Problem, AnyProblem, NoMemory, Stop = Exception, BaseException, MemoryError, StopIteration
    to_base64, from_base64 = binascii.b2a_base64, binascii.a2b_base64
    hexlify, unhexlify = binascii.hexlify, binascii.unhexlify
    has, Data, size, make_char = hasattr, bytearray, len, chr
    INFINITE = float("inf")
    # Made once: a new tuple needs a slow search for free memory each time.
    SIMPLE, LISTS, KEYS, NUMBERS = (Truth, Whole, Text), (Many, Fixed), (Text, Whole), (Whole, Real)
    SAFE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"

    class CallError(Problem):
        pass

    class NoJson(Problem):
        pass

    class TooBig(CallError):
        pass

    # json.dumps needs very long for a big text, because it copies the text again and again.
    def say(kind, value):
        write(mark + kind, end="")
        dump(value, output)
        write()

    def clean(value, depth):
        if value is None or is_a(value, SIMPLE):
            if is_a(value, Text) and size(value) > max_text:
                raise TooBig("One call can have at most 1 MB of data.")
            return value
        if is_a(value, Real):
            if value != value or value == INFINITE or value == -INFINITE:
                raise NoJson("NaN and infinity are not allowed.")
            return value
        if depth > 60:
            raise NoJson("It contains itself, or it has more than 60 levels.")
        if is_a(value, LISTS):
            return [clean(item, depth + 1) for item in value]
        if is_a(value, Map):
            result = {}
            for key in value:
                if not is_a(key, KEYS):
                    raise NoJson("The key of a dict must be a text.")
                result[make_text(key)] = clean(value[key], depth + 1)
            return result
        raise NoJson("The type " + kind_of(value).__name__ + " is not possible.")

    def need_text(value, what):
        if not is_a(value, Text):
            raise CallError(what + " must be a text.")
        return value

    def need_encoding(value):
        if value != "hex" and value != "base64":
            raise CallError("The encoding must be 'hex' or 'base64'.")
        return value

    class Call:
        def __init__(self, message):
            self.message = clean(message, 0)

        def __iter__(self):
            ok, value = yield self
            if ok:
                return value
            raise CallError(value)

        __await__ = __iter__

    class Base64:
        def encode(self, text):
            return to_base64(need_text(text, "The value").encode())[:-1].decode()

        def decode(self, text):
            text = need_text(text, "The value").replace("-", "+").replace("_", "/").rstrip("=")
            return from_base64((text + "=" * (-size(text) % 4)).encode()).decode()

    class Url:
        def encode(self, text):
            return "".join(
                [
                    make_char(code) if make_char(code) in SAFE else "%%%02X" % code
                    for code in need_text(text, "The value").encode()
                ]
            )

        def decode(self, text):
            parts = need_text(text, "The value").encode().split(b"%")
            result = Data(parts[0])
            for part in parts[1:]:
                result.extend(unhexlify(part[:2]))
                result.extend(part[2:])
            return result.decode()

    secrets = {}

    class Context:
        def __init__(self, data):
            secrets.update(data["secrets"])
            self.steps = data["steps"]
            self.values = data["values"]
            self.base64 = Base64()
            self.url = Url()

        def request(self, method, address, headers=None, body=None):
            options = {}
            if headers is not None:
                options["headers"] = {make_text(k): make_text(headers[k]) for k in headers}
            if body is not None:
                options["body"] = body
            return Call({
                "name": "request",
                "method": need_text(method, "The method"),
                "address": need_text(address, "The address"),
                "options": options,
            })

        def debug(self, name, value):
            try:
                value = clean(value, 0)
            except TooBig:
                say("N", {"name": "log", "text": "A debug value over 1 MB is left out."})
            else:
                say("N", {"name": "debug", "key": make_text(name)[:max_log], "value": value})

        def fail(self, text):
            text = make_text(text)[:max_error]
            say("F", {"message": text})
            raise CallError(text)

        def secret(self, name):
            if not is_a(name, Text) or name not in secrets:
                raise CallError('The secret "' + make_text(name) + '" is not in "fields" of this workflow.')
            return secrets[name]

        def sleep(self, ms):
            if not is_a(ms, NUMBERS) or not ms >= 0:
                raise CallError("The time must be a number of milliseconds.")
            return Call({"name": "sleep", "ms": ms})

        def uuid(self):
            with open_file("/dev/urandom", "rb") as source:
                data = Data(source.read(16))
            data[6] = data[6] & 15 | 64
            data[8] = data[8] & 63 | 128
            text = hexlify(data).decode()
            return "-".join((text[:8], text[8:12], text[12:16], text[16:20], text[20:]))

        def hash(self, algorithm, text, encoding="hex"):
            return Call({
                "name": "hash",
                "algorithm": need_text(algorithm, "The algorithm"),
                "text": need_text(text, "The value"),
                "encoding": need_encoding(encoding),
            })

        def hmac(self, algorithm, key, text, encoding="hex"):
            if not is_a(key, Text):
                key = {"secret": need_text(key["secret"], "The key")}
            return Call({
                "name": "hmac",
                "algorithm": need_text(algorithm, "The algorithm"),
                "key": key,
                "text": need_text(text, "The value"),
                "encoding": need_encoding(encoding),
            })

    def log(*parts, sep=" ", end="", file=None):
        text = sep.join([make_text(part) for part in parts])
        say("N", {"name": "log", "text": text[:max_log]})

    def fail(error):
        stack = StringIO()
        print_exception(error, stack)
        stack = stack.getvalue()
        if is_a(error, CallError):
            message = make_text(error)
        else:
            message = kind_of(error).__name__ + ": " + make_text(error)
        say("F", {"message": message[:max_error], "stack": stack[-max_error:]})

    def done(value):
        try:
            value = clean(value, 0)
        except (NoMemory, TooBig):
            say("T", None)
        except AnyProblem as error:
            say("B", make_text(error)[:max_error])
        else:
            say("D", value)

    running = []

    def step(answer):
        try:
            call = running[0].send(answer)
        except Stop as end:
            done(end.value)
            return
        except AnyProblem as error:
            fail(error)
            return
        if is_a(call, Call):
            say("C", call.message)
        else:
            fail(CallError("Use 'await' only with calls of ctx, and no 'yield' in execute."))

    def load(path):
        with open_file(path) as source:
            return load_json(source)

    # The JSON reader is very slow with a long text. So long texts come in an own file, see longTexts.ts.
    def read(path):
        value = load(path)
        places = load("/places.json")
        if places:
            with open_file("/texts") as source:
                for keys, count in places:
                    text = source.read(count)
                    if not keys:
                        return text
                    part = value
                    for key in keys[:-1]:
                        part = part[key]
                    part[keys[-1]] = text
        return value

    def start():
        try:
            ctx = Context(read("/input.json"))
            with open_file("/step.py") as source:
                script = source.read()
            names = {"__name__": "step", "print": log}
            run_code(compile_code(script, "step.py", "exec"), names)
            execute = names.get("execute")
            if execute is None:
                raise CallError("The script needs 'async def execute(ctx)'.")
            result = execute(ctx)
        except AnyProblem as error:
            fail(error)
            return
        if has(result, "send"):
            running.append(result)
            step(None)
        else:
            done(result)

    def answer(ok):
        try:
            value = read("/answer.json")
        except NoMemory:
            ok = False
            value = "The answer does not fit into the memory of the script."
        step((ok, value))

    # "fail" can raise an error itself, because the script decides what the text of its error does.
    # This only gives a clear message. A script can replace these functions, so the limit for the
    # text of an error that leaves the engine is ShortTextDecoder. That is for texts only: the limit
    # for open files is MAX_OPEN_FILES.
    def closed(work):
        def run(*parts):
            try:
                work(*parts)
            except AnyProblem:
                say("F", {"message": "The error of the script cannot be read."})
        return run

    return closed(start), closed(answer)
`;

const CLOSED =
  'The script used a part of MicroPython that is closed. The modules js, jsffi and asyncio do not work.';

/**
 * Open files are objects in the JavaScript memory, and each open folder keeps an own list of all of
 * them. MicroPython allows 4096. The driver needs one at a time.
 */
const MAX_OPEN_FILES = 32;

/** They read the input of Node.js, or write to its console. */
const TERMINALS = ['/dev/tty', '/dev/tty1'];

export async function startPython(
  job: WorkerInput,
): Promise<{ answer: GiveAnswer; outbox: Outbox }> {
  const outbox = new Outbox('last');
  // Marks the lines of the driver. It is no secret: a script can find it in its own memory. With it,
  // a script can say what the driver can say: calls, a result or an error. All of it is data of the
  // script, and the outbox never makes it a part of the message around it.
  const mark = `@${crypto.randomUUID()}:`;
  /** Why the last call did not go out. The script gets it as answer. */
  let refused: string | undefined;

  const readLine = (line: string): void => {
    const start = line.indexOf(mark);
    const own = start < 0 ? line : line.slice(0, start);
    if (own !== '') {
      // Text that the script wrote to sys.stdout.
      outbox.say(
        `N${JSON.stringify({ name: 'log', text: own.slice(0, SCRIPT_LIMITS.debugBytes) })}`,
      );
    }
    if (start >= 0) {
      const text = line.slice(start + mark.length);
      const id = outbox.say(text);
      if (text.startsWith('C') && typeof id === 'string') {
        refused = id;
      }
    }
  };

  const lock = new Lock(new Output(readLine));
  const python = await lock.whileLoading(() =>
    loadMicroPython({
      url: job.wasmFile,
      heapsize: SCRIPT_LIMITS.pythonBytes,
      pystack: CALL_STACK_BYTES,
      stdin: () => null,
    }),
  );
  TERMINALS.forEach((path) => {
    python.FS.unlink(path);
  });
  python.FS.MAX_OPEN_FDS = MAX_OPEN_FILES;

  const run = (code: string): void => {
    try {
      python.runPython(code);
    } catch (error) {
      if (error instanceof ClosedError) {
        outbox.end({ type: 'failed', message: CLOSED });
      } else {
        outbox.stopped(error);
      }
    }
  };
  const writeJson = (path: string, whole: Uint8Array): void => {
    const { json, places, texts } = splitLongTexts(whole);
    python.FS.writeFile(path, json);
    python.FS.writeFile('/places.json', places);
    python.FS.writeFile('/texts', texts);
  };
  const answer = (ok: boolean, json: Uint8Array): void => {
    writeJson('/answer.json', json);
    run(ok ? '_answer(True)' : '_answer(False)');
  };
  /** After an answer, the script can make the next call that does not go out. */
  const answerRefused = (): void => {
    while (refused !== undefined && !outbox.ended) {
      const reason = Buffer.from(JSON.stringify(refused));
      refused = undefined;
      answer(false, reason);
    }
  };

  run(DRIVER);
  run(
    `_start, _answer = _setup(${JSON.stringify(mark)}, ${SCRIPT_LIMITS.errorLength}, ${SCRIPT_LIMITS.debugBytes}, ${SCRIPT_LIMITS.resultBytes})`,
  );
  writeJson('/input.json', Buffer.from(job.input));
  python.FS.writeFile('/step.py', Buffer.from(job.script));
  // The second lock: "js" finds its objects in this list, and the first one is globalThis.
  const { proxy_js_ref: objects } = globalThis as { proxy_js_ref?: unknown[] };
  objects?.fill(undefined);
  lock.close();
  run('_start()');
  answerRefused();
  return {
    outbox,
    answer: (_id, ok, json) => {
      answer(ok, json);
      answerRefused();
    },
  };
}
