// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Loads a user script (TypeScript or JavaScript) and runs its exported execute(ctx).
// No `vscode` import here: the host gives the module in, so Vitest can test this file.

import { createRequire, isBuiltin } from 'node:module';
import { realpathSync } from 'node:fs';
import { realpath as fsRealpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { transform } from 'sucrase';

import { englishMessage, type PromptMessageId } from './messages';

export interface ScriptHost {
  /** Reads a file by host path. The extension uses vscode.workspace.fs. */
  readText(file: string): Promise<string>;
  /** What `import ... from 'vscode'` gives the script. */
  vscode: unknown;
  /** Modules that `require` gives by id, checked before 'vscode' and the built-in modules. */
  virtualModules?: Readonly<Record<string, unknown>>;
  /**
   * Fence for relative imports: when set, a relative import must stay inside this folder and must
   * not go into a node_modules folder below it.
   */
  root?: string;
  /** Resolves symbolic links. Used for the fence of `root`. Without it, paths are only compared. */
  realPath?(file: string): Promise<string>;
  /**
   * When set, bare package ids are resolved only from these folders (each folder holds a
   * node_modules folder), not with the default Node.js search.
   */
  nodeModulesPaths?: readonly string[];
}

export interface ScriptCancellationToken {
  isCancellationRequested: boolean;
  onCancellationRequested(callback: () => void): unknown;
}

export interface ScriptErrorOptions {
  file?: string;
  line?: number;
  column?: number;
  cause?: unknown;
}

export class ScriptError extends Error {
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  /** Set for the texts of this module, so the extension can translate them (messages.ts). */
  readonly messageId?: PromptMessageId;
  readonly messageArgs: string[] = [];

  constructor(message: string, options: ScriptErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ScriptError';
    if (options.file !== undefined) {
      this.file = options.file;
    }
    if (options.line !== undefined) {
      this.line = options.line;
    }
    if (options.column !== undefined) {
      this.column = options.column;
    }
  }

  /** An error with a text of this module (English message plus id for the translation). */
  static of(id: PromptMessageId, args: string[], options: ScriptErrorOptions = {}): ScriptError {
    const error = new ScriptError(englishMessage(id, ...args), options);
    Object.assign(error, { messageId: id, messageArgs: args });
    return error;
  }
}

const EXTENSIONS = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];
const TYPESCRIPT_EXTENSIONS = new Set(['.ts', '.mts', '.cts']);
// Sucrase writes a plain string in every require call, so a regular expression finds them.
const RELATIVE_REQUIRE = /\brequire\((['"])(\.{1,2}(?:\/[^'"]*)?)\1\)/g;

interface PreparedModule {
  code: string;
  /** Maps a relative id in this module to the resolved file. */
  deps: Map<string, string>;
}

interface ModuleObject {
  exports: unknown;
}

export function resultToText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  if (value instanceof Uint8Array) {
    return new TextDecoder().decode(value);
  }
  // JSON.stringify can return undefined (for example with a toJSON that returns undefined).
  if (Array.isArray(value)) {
    const json: unknown = JSON.stringify(value, null, 2);
    return typeof json === 'string' ? json : '';
  }
  if (typeof value === 'object') {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto === null || proto === Object.prototype) {
      const json: unknown = JSON.stringify(value, null, 2);
      return typeof json === 'string' ? json : '';
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- other objects use their own toString on purpose
  return String(value);
}

function toScriptError(error: unknown, file: string): ScriptError {
  if (error instanceof ScriptError) {
    return error;
  }
  if (error instanceof Error) {
    return new ScriptError(error.message, { file, cause: error });
  }
  return new ScriptError(String(error), { file, cause: error });
}

function transformSource(source: string, file: string): string {
  const transforms: ('typescript' | 'imports')[] = TYPESCRIPT_EXTENSIONS.has(
    path.extname(file).toLowerCase(),
  )
    ? ['typescript', 'imports']
    : ['imports'];
  try {
    return transform(source, { transforms, filePath: file }).code;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Sucrase ends syntax error messages with "(line:column)".
    const match = /\((\d+):(\d+)\)\s*$/.exec(message);
    throw new ScriptError(message, {
      file,
      cause: error,
      ...(match?.[1] !== undefined && match[2] !== undefined
        ? { line: Number(match[1]), column: Number(match[2]) }
        : {}),
    });
  }
}

function isInside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return !(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative));
}

function hasNodeModules(root: string, file: string): boolean {
  return path.relative(root, file).split(/[\\/]/).includes('node_modules');
}

function refuse(id: string, reason: string, file: string): never {
  throw new ScriptError(`The import '${id}' is not allowed: ${reason}`, { file });
}

// Lexical check, done before any read or realPath call: no file outside the app root is touched.
function checkLexical(file: string, id: string, root: string, from: string): void {
  if (!isInside(root, file)) {
    refuse(id, 'the file is outside the app folder.', from);
  }
  if (hasNodeModules(root, file)) {
    refuse(id, 'a relative import cannot go into a node_modules folder.', from);
  }
}

// Check of the real path (symbolic links) of a file that was found. The root holds the files that
// are in the approved content hash; other files are not checked by the user.
async function checkReal(file: string, id: string, host: ScriptHost, root: string): Promise<void> {
  const realPath = (value: string): Promise<string> =>
    host.realPath ? host.realPath(value) : fsRealpath(value);
  const real = await realPath(file);
  const realRoot = await realPath(root);
  checkLexical(real, id, realRoot, file);
}

// Ids that Node.js would load from a place the fence does not control.
function isEscapingId(id: string): boolean {
  return (
    path.isAbsolute(id) ||
    path.win32.isAbsolute(id) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(id) ||
    /^\.{1,2}\\/.test(id) ||
    id.startsWith('file:')
  );
}

function isRelativeId(id: string): boolean {
  return id === '.' || id === '..' || id.startsWith('./') || id.startsWith('../');
}

// Tries every candidate in order with readText and uses the first one that works.
async function readFirst(
  candidates: string[],
  host: ScriptHost,
): Promise<{ file: string; source: string } | undefined> {
  for (const file of candidates) {
    try {
      return { file, source: await host.readText(file) };
    } catch {
      // Not readable: try the next candidate.
    }
  }
  return undefined;
}

function candidatesFor(base: string): string[] {
  return [
    base,
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => path.join(base, 'index' + ext)),
  ];
}

// require() is synchronous but readText is not. So every relative import is read and
// transformed before the script runs.
async function prepare(
  file: string,
  source: string,
  host: ScriptHost,
  prepared: Map<string, PreparedModule>,
): Promise<void> {
  const code = transformSource(source, file);
  const deps = new Map<string, string>();
  prepared.set(file, { code, deps });
  for (const match of code.matchAll(RELATIVE_REQUIRE)) {
    const id = match[2];
    if (id === undefined || deps.has(id)) {
      continue;
    }
    const candidates = candidatesFor(path.resolve(path.dirname(file), id));
    const root = host.root;
    if (root !== undefined) {
      // Check the lexical path before any read, so a file outside the root is never read.
      for (const candidate of candidates) {
        checkLexical(candidate, id, root, file);
      }
    }
    const found = await readFirst(candidates, host);
    if (!found) {
      // The text may be in a comment or a string. Fail only if the script really requires it.
      continue;
    }
    if (root !== undefined) {
      await checkReal(found.file, id, host, root);
    }
    deps.set(id, found.file);
    if (!prepared.has(found.file)) {
      await prepare(found.file, found.source, host, prepared);
    }
  }
}

function instantiate(
  file: string,
  host: ScriptHost,
  prepared: Map<string, PreparedModule>,
  modules: Map<string, ModuleObject>,
): ModuleObject {
  const existing = modules.get(file);
  if (existing) {
    return existing;
  }
  const entry = prepared.get(file);
  if (!entry) {
    throw ScriptError.of('moduleNotLoaded', [], { file });
  }

  const module: ModuleObject = { exports: {} };
  // Set before running, so import cycles get the partial exports like in Node.js.
  modules.set(file, module);

  const nodeRequire = createRequire(file);
  const scriptRequire = (id: string): unknown => {
    if (host.virtualModules && Object.hasOwn(host.virtualModules, id)) {
      return host.virtualModules[id];
    }
    if (id === 'vscode') {
      return host.vscode;
    }
    if (isBuiltin(id)) {
      return nodeRequire(id);
    }
    if ((host.root !== undefined || host.nodeModulesPaths) && isEscapingId(id)) {
      refuse(id, 'absolute paths and URLs cannot be imported.', file);
    }
    if (isRelativeId(id)) {
      const resolved = entry.deps.get(id);
      if (resolved === undefined) {
        throw ScriptError.of('moduleNotFound', [id], { file });
      }
      return instantiate(resolved, host, prepared, modules).exports;
    }
    if (host.nodeModulesPaths) {
      return nodeRequire(resolveFromPaths(nodeRequire, id, host.nodeModulesPaths, file));
    }
    return nodeRequire(id);
  };

  const run = vm.compileFunction(
    entry.code,
    ['exports', 'require', 'module', '__filename', '__dirname'],
    { filename: file },
  );
  run.call(module.exports, module.exports, scriptRequire, module, file, path.dirname(file));
  return module;
}

// require.resolve with `paths` walks up from each folder and also reads NODE_PATH and the global
// folders. So the real path of the result must be inside <folder>/node_modules of one folder.
// Known limit: requires made by the package code itself use the Node.js lookup, and relative
// requires inside package files are not fenced. This is accepted: the package files come from
// the approved package.json and lock file, installed frozen with --ignore-scripts (a lock file
// pins the integrity hashes). Without a lock file the install warns.
function resolveFromPaths(
  nodeRequire: NodeJS.Require,
  id: string,
  folders: readonly string[],
  file: string,
): string {
  const resolved = nodeRequire.resolve(id, { paths: [...folders] });
  if (path.isAbsolute(resolved)) {
    const real = realpathSync(resolved);
    for (const folder of folders) {
      let base: string;
      try {
        base = realpathSync(path.join(folder, 'node_modules'));
      } catch {
        continue;
      }
      if (isInside(base, real)) {
        return resolved;
      }
    }
  }
  return refuse(id, 'the package is not in the installed packages of this app.', file);
}

function waitForCancel<T>(promise: Promise<T>, token: ScriptCancellationToken): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancelled = (): void => {
      reject(ScriptError.of('scriptCancelled', []));
    };
    let registration: unknown = undefined;
    const done = (): void => {
      const dispose = (registration as { dispose?: unknown } | null | undefined)?.dispose;
      if (typeof dispose === 'function') {
        Reflect.apply(dispose, registration, []);
      }
    };
    promise.then(
      (value) => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        // A non-Error keeps its text: toScriptError uses the message.
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
    // The handler above is attached first, so a late rejection is never unhandled.
    if (token.isCancellationRequested) {
      cancelled();
      done();
      return;
    }
    registration = token.onCancellationRequested(cancelled);
  });
}

/** Reads, transforms and runs a script file and returns its exports. */
export async function loadScriptModule(
  file: string,
  host: ScriptHost,
): Promise<Record<string, unknown>> {
  try {
    let source: string;
    try {
      source = await host.readText(file);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw ScriptError.of('cannotReadScript', [reason], { file, cause: error });
    }
    // A new map per load: a changed script is always loaded again.
    const prepared = new Map<string, PreparedModule>();
    await prepare(file, source, host, prepared);
    const module = instantiate(file, host, prepared, new Map());
    return (module.exports ?? {}) as Record<string, unknown>;
  } catch (error) {
    throw toScriptError(error, file);
  }
}

export async function runPromptScript(
  file: string,
  ctx: unknown,
  host: ScriptHost,
  token?: ScriptCancellationToken,
): Promise<string> {
  try {
    if (token?.isCancellationRequested) {
      throw ScriptError.of('scriptCancelled', []);
    }
    const exported = await loadScriptModule(file, host);
    const execute = exported.execute;
    if (typeof execute !== 'function') {
      throw ScriptError.of('noExecute', [], { file });
    }
    if (token?.isCancellationRequested) {
      throw ScriptError.of('scriptCancelled', []);
    }
    const running = Promise.resolve(Reflect.apply(execute, exported, [ctx]) as unknown);
    const result = token ? await waitForCancel(running, token) : await running;
    return resultToText(result);
  } catch (error) {
    throw toScriptError(error, file);
  }
}
