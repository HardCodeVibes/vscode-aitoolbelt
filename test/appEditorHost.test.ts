// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadAppEditor } from '../src/apps/editorHost';
import { loadScriptModule, ScriptError, type ScriptHost } from '../src/prompts/scriptRunner';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aitoolbelt-editor-')));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const host: ScriptHost = {
  readText: (f: string) => readFile(f, 'utf8'),
  vscode: { version: 'test' },
  realPath: (f: string) => realpath(f),
};

const nodeModule = {
  __FILENAME__: '/a/editor.ts',
  __DIRNAME__: '/a',
  APP: { id: 1 },
  storageUri: 'u',
};

function write(file: string, code: string): string {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, code);
  return file;
}

describe('loadScriptModule', () => {
  it('returns virtual modules from require', async () => {
    const file = write(
      join(dir, 'v1', 'a.ts'),
      "import x from 'virtual-x';\nexport const got = x;",
    );
    const mod = await loadScriptModule(file, { ...host, virtualModules: { 'virtual-x': 42 } });
    expect(mod.got).toBe(42);
  });

  it('checks virtual modules before built-ins', async () => {
    const file = write(join(dir, 'v2', 'a.js'), "exports.got = require('node:os');");
    const mod = await loadScriptModule(file, { ...host, virtualModules: { 'node:os': 'fake' } });
    expect(mod.got).toBe('fake');
  });

  it('refuses a relative import outside root', async () => {
    write(join(dir, 'r1', 'outside.ts'), 'export const x = 1;');
    const file = write(
      join(dir, 'r1', 'app', 'e.ts'),
      "import { x } from '../outside';\nexport { x };",
    );
    await expect(
      loadScriptModule(file, { ...host, root: join(dir, 'r1', 'app') }),
    ).rejects.toBeInstanceOf(ScriptError);
  });

  it('refuses a relative import that a symbolic link moves outside root', async () => {
    write(join(dir, 'r2', 'outside.ts'), 'export const x = 1;');
    mkdirSync(join(dir, 'r2', 'app'), { recursive: true });
    symlinkSync(join(dir, 'r2', 'outside.ts'), join(dir, 'r2', 'app', 'link.ts'));
    const file = write(
      join(dir, 'r2', 'app', 'e.ts'),
      "import { x } from './link';\nexport { x };",
    );
    await expect(loadScriptModule(file, { ...host, root: join(dir, 'r2', 'app') })).rejects.toThrow(
      /outside/,
    );
  });

  it('refuses a relative import into node_modules below root', async () => {
    write(join(dir, 'r3', 'node_modules', 'p', 'index.js'), 'exports.x = 1;');
    const file = write(
      join(dir, 'r3', 'e.ts'),
      "import { x } from './node_modules/p';\nexport { x };",
    );
    await expect(loadScriptModule(file, { ...host, root: join(dir, 'r3') })).rejects.toThrow(
      /node_modules/,
    );
  });

  it('allows relative imports inside root', async () => {
    write(join(dir, 'r4', 'lib', 'h.ts'), 'export const x: number = 7;');
    const file = write(join(dir, 'r4', 'e.ts'), "import { x } from './lib/h';\nexport { x };");
    const mod = await loadScriptModule(file, { ...host, root: join(dir, 'r4') });
    expect(mod.x).toBe(7);
  });

  it('resolves bare packages only in nodeModulesPaths', async () => {
    write(
      join(dir, 'n1', 'cache', 'node_modules', 'pkg-a', 'package.json'),
      '{"name":"pkg-a","main":"i.js"}',
    );
    write(join(dir, 'n1', 'cache', 'node_modules', 'pkg-a', 'i.js'), "exports.name = 'a';");
    write(join(dir, 'n1', 'app', 'node_modules', 'pkg-b', 'index.js'), "exports.name = 'b';");
    const file = write(
      join(dir, 'n1', 'app', 'e.js'),
      "exports.a = require('pkg-a').name; exports.b = () => require('pkg-b');",
    );
    const mod = await loadScriptModule(file, {
      ...host,
      nodeModulesPaths: [join(dir, 'n1', 'cache')],
    });
    expect(mod.a).toBe('a');
    expect(() => (mod.b as () => unknown)()).toThrow(/pkg-b/);
  });

  it('uses Node resolution without nodeModulesPaths', async () => {
    write(join(dir, 'n2', 'node_modules', 'pkg-c', 'index.js'), "exports.name = 'c';");
    const file = write(join(dir, 'n2', 'e.js'), "exports.c = require('pkg-c').name;");
    expect((await loadScriptModule(file, host)).c).toBe('c');
  });
});

describe('loadAppEditor', () => {
  it('gives the node module to the script', async () => {
    const file = write(
      join(dir, 'e1', 'editor.ts'),
      `import { APP, __DIRNAME__ } from '@vscode-aitoolbelt/node';
export async function onMessageReceive(e: { data: unknown; postMessage(d: unknown): Promise<boolean> }) {
  await e.postMessage({ echo: e.data, app: APP, dir: __DIRNAME__ });
}`,
    );
    const editor = await loadAppEditor(file, host, nodeModule);
    const posted: unknown[] = [];
    await editor?.onMessageReceive('hi', (d) => {
      posted.push(d);
      return Promise.resolve(true);
    });
    expect(posted).toEqual([{ echo: 'hi', app: { id: 1 }, dir: '/a' }]);
  });

  it('is an error without onMessageReceive', async () => {
    const file = write(join(dir, 'e2', 'editor.ts'), 'export const x = 1;');
    await expect(loadAppEditor(file, host, nodeModule)).rejects.toThrow(/onMessageReceive/);
  });

  it('treats onClose as optional', async () => {
    const file = write(join(dir, 'e3', 'editor.ts'), 'export async function onMessageReceive() {}');
    const editor = await loadAppEditor(file, host, nodeModule);
    await expect(editor?.onClose()).resolves.toBeUndefined();
  });

  it('calls onClose when it exists', async () => {
    const file = write(
      join(dir, 'e4', 'editor.js'),
      'let n = 0; exports.onMessageReceive = async (e) => { n += (e.data === 1 && typeof e.postMessage === "function") ? 1 : 0; };' +
        'exports.onClose = async () => { globalThis.__closed = n; };',
    );
    const editor = await loadAppEditor(file, host, nodeModule);
    await editor?.onMessageReceive(1, () => Promise.resolve(true));
    await editor?.onClose();
    expect((globalThis as { __closed?: number }).__closed).toBe(1);
  });

  it('returns undefined when there is no editor file', async () => {
    expect(await loadAppEditor(join(dir, 'none', 'editor.ts'), host, nodeModule)).toBeUndefined();
  });

  it('reports a syntax error', async () => {
    const file = write(join(dir, 'e5', 'editor.ts'), 'export const = ;');
    await expect(loadAppEditor(file, host, nodeModule)).rejects.toBeInstanceOf(ScriptError);
  });
});

describe('fence hardening', () => {
  const noReal: ScriptHost = { readText: (f: string) => host.readText(f), vscode: host.vscode };

  it.each([
    ['an absolute path', '/etc/hostname'],
    ['a Windows path', 'C:\\\\x\\\\y'],
    ['a file URL', 'file:///etc/hostname'],
    ['a backslash path', '.\\\\x'],
    ['a dot id', '.'],
    ['a double dot id', '..'],
  ])('refuses %s when root is set', async (_name, id) => {
    const file = write(
      join(dir, 'f1', 'app', 'e.js'),
      `exports.x = () => require(${JSON.stringify(id)});`,
    );
    const mod = await loadScriptModule(file, { ...host, root: join(dir, 'f1', 'app') }).catch(
      (error: unknown) => error,
    );
    if (mod instanceof Error) {
      expect(mod).toBeInstanceOf(ScriptError);
      return;
    }
    expect(() => (mod as { x: () => unknown }).x()).toThrow(ScriptError);
  });

  it('refuses an absolute id when nodeModulesPaths is set', async () => {
    const file = write(join(dir, 'f2', 'e.js'), "exports.x = () => require('/etc/hostname');");
    const mod = await loadScriptModule(file, { ...host, nodeModulesPaths: [join(dir, 'f2')] });
    expect(() => (mod.x as () => unknown)()).toThrow(/not allowed/);
  });

  it('refuses a package that only a parent folder of the cache folder has', async () => {
    write(join(dir, 'f3', 'node_modules', 'pkg-up', 'index.js'), 'exports.n = 1;');
    mkdirSync(join(dir, 'f3', 'cache', 'node_modules'), { recursive: true });
    const file = write(join(dir, 'f3', 'app', 'e.js'), "exports.x = () => require('pkg-up');");
    const mod = await loadScriptModule(file, {
      ...host,
      nodeModulesPaths: [join(dir, 'f3', 'cache')],
    });
    expect(() => (mod.x as () => unknown)()).toThrow(/not allowed/);
  });

  it('refuses a package that NODE_PATH has', async () => {
    write(join(dir, 'f4', 'np', 'pkg-np', 'index.js'), 'exports.n = 1;');
    mkdirSync(join(dir, 'f4', 'cache', 'node_modules'), { recursive: true });
    const file = write(join(dir, 'f4', 'app', 'e.js'), "exports.x = () => require('pkg-np');");
    const old = process.env.NODE_PATH;
    process.env.NODE_PATH = join(dir, 'f4', 'np');
    try {
      const mod = await loadScriptModule(file, {
        ...host,
        nodeModulesPaths: [join(dir, 'f4', 'cache')],
      });
      expect(() => (mod.x as () => unknown)()).toThrow();
    } finally {
      if (old === undefined) {
        delete process.env.NODE_PATH;
      } else {
        process.env.NODE_PATH = old;
      }
    }
  });

  it('refuses a symbolic link outside root without a realPath callback', async () => {
    write(join(dir, 'f5', 'outside.ts'), 'export const x = 1;');
    mkdirSync(join(dir, 'f5', 'app'), { recursive: true });
    symlinkSync(join(dir, 'f5', 'outside.ts'), join(dir, 'f5', 'app', 'link.ts'));
    const file = write(
      join(dir, 'f5', 'app', 'e.ts'),
      "import { x } from './link';\nexport { x };",
    );
    await expect(
      loadScriptModule(file, { ...noReal, root: join(dir, 'f5', 'app') }),
    ).rejects.toThrow(/outside/);
  });

  it('gives the fence error for a missing file outside root', async () => {
    const file = write(
      join(dir, 'f6', 'app', 'e.ts'),
      "import { x } from '../missing';\nexport { x };",
    );
    await expect(loadScriptModule(file, { ...host, root: join(dir, 'f6', 'app') })).rejects.toThrow(
      /outside the app folder/,
    );
  });

  it('returns undefined only for a missing editor file', async () => {
    const throwing: ScriptHost = {
      ...host,
      readText: () => Promise.reject(new Error('EACCES: denied')),
    };
    await expect(loadAppEditor(join(dir, 'x', 'editor.ts'), throwing, nodeModule)).rejects.toThrow(
      /denied/,
    );
  });
});
