// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type * as vscode from 'vscode';
import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  approveScripts,
  getPromptValues,
  isScriptsApproved,
  setPromptValue,
} from '../src/prompts/promptState';
import {
  MAX_BODY_BYTES,
  MAX_FILE_BYTES,
  UploadError,
  constantValues,
  fieldHostPath,
  fieldSignature,
  isCurrentRun,
  readEnvironmentVariable,
  resolveFields,
  selectEnvironmentKey,
  summarizeViews,
  type ResolveInput,
  type ResolveResult,
  type ResolverIo,
  type ScriptRunState,
  type UploadFile,
} from '../src/prompts/resolver';
import type { FieldDefinition } from '../src/prompts/template';

class MemoryMemento {
  private readonly data = new Map<string, unknown>();
  keys(): readonly string[] {
    return [...this.data.keys()];
  }
  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.data.has(key) ? (this.data.get(key) as T) : defaultValue;
  }
  update(key: string, value: unknown): Promise<void> {
    if (value === undefined) {
      this.data.delete(key);
    } else {
      // A copy, like VS Code: the stored value is JSON.
      this.data.set(key, JSON.parse(JSON.stringify(value)) as unknown);
    }
    return Promise.resolve();
  }
}

function memento(): vscode.Memento {
  return new MemoryMemento();
}

describe('isCurrentRun', () => {
  it('is false for an old generation', () => {
    expect(isCurrentRun(1, 2, true)).toBe(false);
  });
  it('is false when the field was removed', () => {
    expect(isCurrentRun(3, 3, false)).toBe(false);
  });
  it('is true for the same generation and an existing field', () => {
    expect(isCurrentRun(3, 3, true)).toBe(true);
  });
});

describe('promptState', () => {
  it('keeps values per file', async () => {
    const state = memento();
    await setPromptValue(state, 'file:///a.ai-prompt', 'Name', 'one');
    await setPromptValue(state, 'file:///a.ai-prompt', 'Other', 'two');
    await setPromptValue(state, 'file:///b.ai-prompt', 'Name', 'three');
    expect(getPromptValues(state, 'file:///a.ai-prompt')).toEqual({ Name: 'one', Other: 'two' });
    expect(getPromptValues(state, 'file:///b.ai-prompt')).toEqual({ Name: 'three' });
  });

  it('changes one value and leaves other files unchanged', async () => {
    const state = memento();
    await setPromptValue(state, 'file:///a.ai-prompt', 'Name', 'one');
    await setPromptValue(state, 'file:///b.ai-prompt', 'Name', 'three');
    await setPromptValue(state, 'file:///a.ai-prompt', 'Name', 'new');
    expect(getPromptValues(state, 'file:///a.ai-prompt')).toEqual({ Name: 'new' });
    expect(getPromptValues(state, 'file:///b.ai-prompt')).toEqual({ Name: 'three' });
  });

  it('returns an empty object for unknown files and broken data', async () => {
    const state = memento();
    expect(getPromptValues(state, 'file:///x.ai-prompt')).toEqual({});
    await state.update('aitoolbelt.promptValues', { 'file:///x.ai-prompt': { a: 1, b: 'ok' } });
    expect(getPromptValues(state, 'file:///x.ai-prompt')).toEqual({ b: 'ok' });
    await state.update('aitoolbelt.promptValues', 'broken');
    expect(getPromptValues(state, 'file:///x.ai-prompt')).toEqual({});
  });

  it('stores a field named __proto__ as a normal value', async () => {
    const state = memento();
    await setPromptValue(state, 'file:///a.ai-prompt', '__proto__', 'value');
    const values = getPromptValues(state, 'file:///a.ai-prompt');
    expect(Object.hasOwn(values, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(values)).toBe(Object.prototype);
  });

  it('approves scripts per file', async () => {
    const state = memento();
    expect(isScriptsApproved(state, 'file:///a.ai-prompt')).toBe(false);
    await approveScripts(state, 'file:///a.ai-prompt');
    expect(isScriptsApproved(state, 'file:///a.ai-prompt')).toBe(true);
    expect(isScriptsApproved(state, 'file:///b.ai-prompt')).toBe(false);
  });
});

const roots: string[] = [];

afterAll(() => {
  roots.forEach((root) => {
    rmSync(root, { recursive: true, force: true });
  });
});

// A real folder: <env>/docker-compose.yaml, <env>/workspace/..., <env>/prompts/x.ai-prompt
function makeEnvironment(): { env: string; workspace: string; promptDir: string; outside: string } {
  // The native realpath, like fs/promises realpath in the code: on Windows it also expands
  // 8.3 short names (RUNNER~1), so the expected paths match the paths that the code reads.
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'aitoolbelt-resolver-')));
  roots.push(root);
  const env = path.join(root, 'env');
  const workspace = path.join(env, 'workspace');
  const promptDir = path.join(workspace, 'prompts');
  const outside = path.join(root, 'outside');
  mkdirSync(promptDir, { recursive: true });
  mkdirSync(path.join(workspace, 'src'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(env, 'docker-compose.yaml'), 'services: {}\n');
  writeFileSync(path.join(promptDir, 'notes.txt'), 'Hello notes');
  writeFileSync(path.join(promptDir, 'binary.bin'), Buffer.from([65, 0, 66]));
  writeFileSync(path.join(promptDir, 'big.txt'), Buffer.alloc(MAX_FILE_BYTES + 1, 97));
  writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  symlinkSync(path.join(outside, 'secret.txt'), path.join(promptDir, 'link.txt'));
  return { env, workspace, promptDir, outside };
}

const io: ResolverIo = {
  realpath,
  stat: async (p) => {
    const s = await stat(p);
    return { size: s.size, isFile: s.isFile() };
  },
  readFile: async (p) => new Uint8Array(await readFile(p)),
};

function input(
  dirs: ReturnType<typeof makeEnvironment>,
  fields: FieldDefinition[],
  extra: Partial<ResolveInput> = {},
): ResolveInput {
  return {
    fields,
    stored: {},
    environment: { name: 'my-env', dir: dirs.env },
    promptDir: dirs.promptDir,
    scripts: new Map(),
    trusted: true,
    approved: true,
    processEnv: {},
    platform: 'linux',
    translate: (key, ...args) => [key, ...args].join(' | '),
    ...extra,
  };
}

describe('resolveFields', () => {
  it('uses stored text values and marks empty ones', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(
        dirs,
        [
          { name: 'A', type: 'text' },
          { name: 'B', type: 'multiline' },
        ],
        { stored: { A: 'alpha' } },
      ),
      io,
    );
    expect(result.values).toMatchObject({ A: 'alpha', B: '' });
    expect(result.views.map((v) => v.status)).toEqual(['ok', 'empty']);
  });

  it('reads env values, with the default as fallback', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(
        dirs,
        [
          { name: 'HOME_X', type: 'env' },
          { name: 'MISSING', type: 'env', argument: 'dev' },
        ],
        { processEnv: { HOME_X: '/home/x' } },
      ),
      io,
    );
    expect(result.values).toMatchObject({ HOME_X: '/home/x', MISSING: 'dev' });
    expect(result.views[1]?.usedDefault).toBe(true);
    expect(result.views[0]?.usedDefault).toBeUndefined();
  });

  it('finds env names without case on Windows only', async () => {
    const dirs = makeEnvironment();
    const field: FieldDefinition = { name: 'Path', type: 'env' };
    const win = await resolveFields(
      input(dirs, [field], { processEnv: { PATH: 'p' }, platform: 'win32' }),
      io,
    );
    const linux = await resolveFields(input(dirs, [field], { processEnv: { PATH: 'p' } }), io);
    expect(win.values['Path']).toBe('p');
    expect(linux.values['Path']).toBe('');
  });

  it('reads a fixed file relative to the prompt file', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [{ name: 'F', type: 'file', argument: './notes.txt' }]),
      io,
    );
    expect(result.values['F']).toBe('Hello notes');
    expect(result.views[0]).toMatchObject({ status: 'ok', fixed: true, value: '' });
  });

  it('reads a chosen file (host path in the stored values)', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [{ name: 'F', type: 'file' }], {
        stored: { F: path.join(dirs.promptDir, 'notes.txt') },
      }),
      io,
    );
    expect(result.values['F']).toBe('Hello notes');
    expect(result.views[0]).toMatchObject({ status: 'ok', fixed: false, path: './notes.txt' });
  });

  it('marks a file field without a choice as empty', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(input(dirs, [{ name: 'F', type: 'file' }]), io);
    expect(result.views[0]?.status).toBe('empty');
    expect(summarizeViews(result.views).missingChoices).toBe(1);
  });

  it('refuses binary, too big, missing and outside files', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [
        { name: 'Bin', type: 'file', argument: './binary.bin' },
        { name: 'Big', type: 'file', argument: './big.txt' },
        { name: 'Gone', type: 'file', argument: './gone.txt' },
        { name: 'Link', type: 'file', argument: './link.txt' },
        { name: 'Out', type: 'file', argument: path.join(dirs.outside, 'secret.txt') },
      ]),
      io,
    );
    expect(result.views.map((v) => v.status)).toEqual([
      'error',
      'error',
      'error',
      'error',
      'error',
    ]);
    expect(result.views.map((v) => v.message)).toEqual([
      'binary',
      'tooBig',
      'missing',
      'outsideEnvironment',
      'outsideEnvironment',
    ]);
    expect(Object.values(result.values).join('')).not.toContain('secret');
    expect(summarizeViews(result.views).fieldErrors).toBe(5);
  });

  it('allows files of the environment folder outside the workspace folder', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [{ name: 'C', type: 'file', argument: '../../docker-compose.yaml' }]),
      io,
    );
    expect(result.values['C']).toBe('services: {}\n');
  });

  it('reads only files of "agentFileRoot" when it is set, also without an environment', async () => {
    const dirs = makeEnvironment();
    symlinkSync('../docker-compose.yaml', path.join(dirs.workspace, 'compose.txt'));
    const fields: FieldDefinition[] = [
      { name: 'In', type: 'file', argument: './notes.txt' },
      { name: 'Up', type: 'file', argument: '../../docker-compose.yaml' },
      { name: 'Link', type: 'file', argument: '../compose.txt' },
      { name: 'Chosen', type: 'file' },
    ];
    const more: Partial<ResolveInput> = {
      stored: { Chosen: path.join(dirs.env, 'docker-compose.yaml') },
      agentFileRoot: dirs.workspace,
    };
    const { environment } = input(dirs, fields);
    for (const place of [environment, undefined]) {
      const { views, values } = await resolveFields(
        // The whole environment folder is no root any more.
        input(dirs, fields, { ...more, environment: place, fileRoot: dirs.env }),
        io,
      );
      expect(views.map(({ message }) => message)).toEqual([
        ...[undefined, 'outsideWorkspace', 'outsideWorkspace', 'outsideWorkspace'],
      ]);
      expect(values).toMatchObject({ In: 'Hello notes', Up: '', Link: '', Chosen: '' });
    }
  });

  it('turns a path into a container path', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [
        { name: 'P', type: 'path', argument: '../src' },
        { name: 'W', type: 'path', argument: '/workspace' },
        { name: 'C', type: 'path', argument: '../../docker-compose.yaml' },
      ]),
      io,
    );
    expect(result.values['P']).toBe('/workspace/src');
    expect(result.values['W']).toBe('/workspace');
    expect(result.views[2]).toMatchObject({ status: 'error', message: 'outsideWorkspace' });
  });

  it('shows the script state', async () => {
    const dirs = makeEnvironment();
    writeFileSync(path.join(dirs.promptDir, 's.ts'), 'export const execute = () => 1;');
    const scripts = new Map<string, ScriptRunState>([
      ['Done', { kind: 'done', value: '42', durationMs: 7 }],
      ['Busy', { kind: 'running' }],
      ['Bad', { kind: 'error', message: 'boom' }],
    ]);
    const fields: FieldDefinition[] = [
      { name: 'Done', type: 'script', argument: './s.ts' },
      { name: 'Busy', type: 'script', argument: './s.ts' },
      { name: 'Bad', type: 'script', argument: './s.ts' },
      { name: 'New', type: 'script', argument: './s.ts' },
    ];
    const approved = await resolveFields(input(dirs, fields, { scripts }), io);
    expect(approved.values['Done']).toBe('42');
    expect(approved.views.map((v) => v.status)).toEqual(['ok', 'running', 'error', 'empty']);
    expect(approved.views[0]?.durationMs).toBe(7);
    expect(summarizeViews(approved.views)).toMatchObject({
      running: 1,
      fieldErrors: 1,
      needsApproval: 1,
    });

    const notApproved = await resolveFields(input(dirs, fields, { scripts, approved: false }), io);
    // A manual result counts; scripts without a result need approval.
    expect(notApproved.views.map((v) => v.status)).toEqual([
      'ok',
      'running',
      'error',
      'needsApproval',
    ]);

    const untrusted = await resolveFields(
      input(dirs, fields, { scripts: new Map(), trusted: false }),
      io,
    );
    expect(untrusted.views.every((v) => v.status === 'needsApproval')).toBe(true);
    expect(untrusted.views[0]?.message).toBe('untrusted');
    expect(summarizeViews(untrusted.views, false).untrusted).toBe(true);
    expect(summarizeViews(approved.views, true).untrusted).toBe(false);
  });

  it('marks untrusted only when the template has a script field', () => {
    const text = { name: 'A', type: 'text', value: '', fixed: false, status: 'empty' } as const;
    expect(summarizeViews([text], false).untrusted).toBe(false);
    expect(summarizeViews([{ ...text, type: 'script' }], false).untrusted).toBe(true);
  });

  it('treats a typed (relative) value of a former text field as not chosen', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [{ name: 'F', type: 'file' }], { stored: { F: 'notes.txt' } }),
      io,
    );
    expect(result.views[0]).toMatchObject({ status: 'empty' });
    expect(result.views[0]?.path).toBeUndefined();
    expect(result.values['F']).toBe('');
    expect(summarizeViews(result.views).missingChoices).toBe(1);
  });

  it('reads a file by its real path (a link inside the environment)', async () => {
    const dirs = makeEnvironment();
    symlinkSync(path.join(dirs.promptDir, 'notes.txt'), path.join(dirs.promptDir, 'inner.txt'));
    const readPaths: string[] = [];
    const spy: ResolverIo = {
      ...io,
      readFile: (p) => {
        readPaths.push(p);
        return io.readFile(p);
      },
    };
    const result = await resolveFields(
      input(dirs, [{ name: 'F', type: 'file', argument: './inner.txt' }]),
      spy,
    );
    expect(result.values['F']).toBe('Hello notes');
    expect(readPaths).toEqual([path.join(dirs.promptDir, 'notes.txt')]);
  });

  it('refuses a file whose path changes between the check and the read', async () => {
    const dirs = makeEnvironment();
    const target = path.join(dirs.promptDir, 'notes.txt');
    let readDone = false;
    // After the read, the path resolves to another place (a folder was swapped for a link).
    const swapping: ResolverIo = {
      ...io,
      realpath: async (p) =>
        readDone && p === target ? path.join(dirs.outside, 'secret.txt') : realpath(p),
      readFile: async (p) => {
        const bytes = await io.readFile(p);
        readDone = true;
        return bytes;
      },
    };
    const result = await resolveFields(
      input(dirs, [{ name: 'F', type: 'file', argument: './notes.txt' }]),
      swapping,
    );
    expect(result.views[0]).toMatchObject({ status: 'error', message: 'changed' });
    expect(result.values['F']).toBe('');
  });

  it('gives errors for path fields without an environment', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [{ name: 'F', type: 'file', argument: './notes.txt' }], {
        environment: undefined,
      }),
      io,
    );
    expect(result.views[0]).toMatchObject({ status: 'error', message: 'noEnvironment' });
  });

  it('reads files below fileRoot without an environment, but no path and no script', async () => {
    const dirs = makeEnvironment();
    writeFileSync(path.join(dirs.workspace, 'x.txt'), 'x');
    const extra = { environment: undefined, fileRoot: dirs.promptDir };
    const result = await resolveFields(
      input(
        dirs,
        [
          { name: 'In', type: 'file', argument: './notes.txt' },
          { name: 'Above', type: 'file', argument: '../x.txt' },
          { name: 'Link', type: 'file', argument: './link.txt' },
          { name: 'Chosen', type: 'file' },
          { name: 'P', type: 'path', argument: './notes.txt' },
          { name: 'S', type: 'script', argument: './notes.txt' },
        ],
        { ...extra, stored: { Chosen: path.join(dirs.outside, 'secret.txt') } },
      ),
      io,
    );
    expect(result.values).toMatchObject({ In: 'Hello notes', Above: '', Link: '', Chosen: '' });
    expect(result.views.map((view) => [view.status, view.message])).toEqual([
      ['ok', undefined],
      ['error', 'outsideFolder'],
      ['error', 'outsideFolder'],
      ['error', 'outsideFolder'],
      ['error', 'noEnvironment'],
      ['error', 'noEnvironment'],
    ]);
  });

  it('uses the environment and not fileRoot when both are there', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [{ name: 'F', type: 'file', argument: path.join(dirs.outside, 'secret.txt') }], {
        fileRoot: dirs.outside,
      }),
      io,
    );
    expect(result.views[0]).toMatchObject({ status: 'error', message: 'outsideEnvironment' });
  });

  it('shows only if a secret is stored, never a value', async () => {
    const dirs = makeEnvironment();
    const fields: FieldDefinition[] = [
      { name: 'token', type: 'secret' },
      { name: 'other', type: 'secret' },
    ];
    // An old value: the field was a text field before.
    const stored = { token: 'old text', other: 'old text' };
    const result = await resolveFields(
      input(dirs, fields, { stored, secrets: new Set(['token']) }),
      io,
    );
    expect(result.views).toEqual([
      { name: 'token', type: 'secret', value: '', fixed: false, status: 'ok' },
      { name: 'other', type: 'secret', value: '', fixed: false, status: 'empty' },
    ]);
    expect(result.values).toMatchObject({ token: '', other: '' });
    const without = await resolveFields(input(dirs, fields, { stored }), io);
    expect(without.views.map((view) => view.status)).toEqual(['empty', 'empty']);
  });

  it('takes dotenv values only from the given file and never shows them', async () => {
    const dirs = makeEnvironment();
    const fields: FieldDefinition[] = [
      { name: 'API_TOKEN', type: 'dotenv' },
      { name: 'EMPTY', type: 'dotenv' },
      { name: 'GONE', type: 'dotenv' },
    ];
    const extra = { stored: { GONE: 'old text' }, processEnv: { GONE: 'from the computer' } };
    const values = new Map([
      ['API_TOKEN', 'abc'],
      ['EMPTY', ''],
    ]);
    const result = await resolveFields(
      input(dirs, fields, { ...extra, dotenv: { fileName: '.env.staging', values } }),
      io,
    );
    expect(result.values).toMatchObject({ API_TOKEN: 'abc', EMPTY: '', GONE: '' });
    expect(result.views).toEqual([
      { name: 'API_TOKEN', type: 'dotenv', value: '', fixed: false, status: 'ok' },
      { name: 'EMPTY', type: 'dotenv', value: '', fixed: false, status: 'empty' },
      {
        name: 'GONE',
        type: 'dotenv',
        value: '',
        fixed: false,
        status: 'error',
        message: 'notInDotenv | GONE | .env.staging',
      },
    ]);
    expect(summarizeViews(result.views).fieldErrors).toBe(1);
  });

  it('gives an error for dotenv fields without a file', async () => {
    const dirs = makeEnvironment();
    const fields: FieldDefinition[] = [{ name: 'KEY', type: 'dotenv' }];
    const problem = await resolveFields(
      input(dirs, fields, { dotenv: { problem: '.env.staging does not exist.' } }),
      io,
    );
    expect(problem.views[0]).toMatchObject({
      status: 'error',
      message: '.env.staging does not exist.',
    });
    const none = await resolveFields(input(dirs, fields), io);
    expect(none.views[0]).toMatchObject({ status: 'error', message: 'noDotenv | KEY' });
  });
});

describe('readEnvironmentVariable', () => {
  it('ignores the case of names on Windows only', () => {
    expect(readEnvironmentVariable({ PATH: 'p' }, 'win32', 'Path')).toBe('p');
    expect(readEnvironmentVariable({ PATH: 'p' }, 'linux', 'Path')).toBeUndefined();
    expect(readEnvironmentVariable({ PATH: 'p' }, 'linux', 'PATH')).toBe('p');
    expect(readEnvironmentVariable({}, 'linux', 'constructor')).toBeUndefined();
  });
});

describe('helpers', () => {
  it('constantValues', () => {
    expect(constantValues({ name: 'my-env', dir: '/x' })).toEqual({
      WORKSPACE_NAME: 'my-env',
      WORKSPACE_PATH: '/workspace',
    });
    expect(constantValues(undefined)).toEqual({ WORKSPACE_NAME: '', WORKSPACE_PATH: '/workspace' });
  });

  it('fieldHostPath prefers the argument over the stored choice', () => {
    const env = { name: 'e', dir: '/env' };
    expect(
      fieldHostPath({ name: 'F', type: 'file', argument: './a' }, { F: '/b' }, '/p', env),
    ).toBe(path.resolve('/p', './a'));
    expect(fieldHostPath({ name: 'F', type: 'file', argument: '' }, { F: '/b' }, '/p', env)).toBe(
      '/b',
    );
    expect(fieldHostPath({ name: 'F', type: 'file' }, {}, '/p', env)).toBeUndefined();
  });

  it('fieldHostPath ignores a stored value that is not an absolute path', () => {
    const env = { name: 'e', dir: '/env' };
    expect(
      fieldHostPath({ name: 'F', type: 'file' }, { F: 'notes.txt' }, '/p', env),
    ).toBeUndefined();
    expect(
      fieldHostPath({ name: 'F', type: 'script' }, { F: './s.ts' }, '/p', env),
    ).toBeUndefined();
  });

  it('fieldSignature changes with type, argument and choice', () => {
    const a = fieldSignature({ name: 'S', type: 'script', argument: './a.ts' }, {});
    expect(fieldSignature({ name: 'S', type: 'script', argument: './a.ts' }, {})).toBe(a);
    expect(fieldSignature({ name: 'S', type: 'script', argument: './b.ts' }, {})).not.toBe(a);
    expect(fieldSignature({ name: 'S', type: 'script' }, { S: '/x' })).not.toBe(
      fieldSignature({ name: 'S', type: 'script' }, { S: '/y' }),
    );
  });
});

describe('selectEnvironmentKey', () => {
  const base = {
    ownKey: undefined,
    chosenKey: undefined,
    environmentKeys: ['a', 'b'],
    targets: [],
  };

  it('uses the environment of the file first', () => {
    expect(selectEnvironmentKey({ ...base, ownKey: 'b', chosenKey: 'a' })).toBe('b');
  });
  it('keeps the choice of the user', () => {
    expect(
      selectEnvironmentKey({ ...base, chosenKey: 'a', targets: [{ key: 'b', visible: true }] }),
    ).toBe('a');
  });
  it('ignores a choice that is no environment', () => {
    expect(selectEnvironmentKey({ ...base, chosenKey: 'x' })).toBeUndefined();
  });
  it('uses the only visible target, else the only target', () => {
    expect(
      selectEnvironmentKey({
        ...base,
        targets: [
          { key: 'a', visible: false },
          { key: 'b', visible: true },
        ],
      }),
    ).toBe('b');
    expect(selectEnvironmentKey({ ...base, targets: [{ key: 'a', visible: false }] })).toBe('a');
  });
  it('uses the only environment of the window', () => {
    expect(selectEnvironmentKey({ ...base, environmentKeys: ['a'] })).toBe('a');
  });
  it('selects nothing with several environments and no clear target', () => {
    expect(selectEnvironmentKey(base)).toBeUndefined();
    expect(
      selectEnvironmentKey({
        ...base,
        targets: [
          { key: 'a', visible: false },
          { key: 'b', visible: false },
        ],
      }),
    ).toBeUndefined();
  });
});

describe('upload fields', () => {
  const PHOTO: FieldDefinition = { name: 'photo', type: 'upload', argument: './photo.png' };

  function withPhoto(): ReturnType<typeof makeEnvironment> {
    const dirs = makeEnvironment();
    writeFileSync(path.join(dirs.promptDir, 'photo.png'), Buffer.from([0, 255, 10]));
    return dirs;
  }

  function uploadOf({ uploads }: ResolveResult): UploadFile {
    const upload = uploads.get('photo');
    if (!upload) {
      throw new Error('There is no upload.');
    }
    return upload;
  }

  /** The error of a read() that must fail. */
  async function readError(result: ResolveResult): Promise<Error> {
    const error: unknown = await uploadOf(result)
      .read()
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect(error).toBeInstanceOf(UploadError);
    return error as Error;
  }

  it('checks an upload without reading it', async () => {
    const dirs = withPhoto();
    const readFileSpy = vi.fn(io.readFile);
    const result = await resolveFields(input(dirs, [PHOTO]), { ...io, readFile: readFileSpy });
    expect(result.views[0]).toMatchObject({ type: 'upload', status: 'ok', size: 3, value: '' });
    expect(result.views[0]?.path).toBe('./photo.png');
    expect(result.values).toMatchObject({ photo: 'photo.png' });
    expect(readFileSpy).not.toHaveBeenCalled();
    const upload = uploadOf(result);
    expect(upload).toMatchObject({
      fileName: 'photo.png',
      size: 3,
      hostPath: path.join(dirs.promptDir, 'photo.png'),
    });
    expect([...(await upload.read())]).toEqual([0, 255, 10]);
  });

  it('keeps the chosen path of a link, but reads the real file', async () => {
    const dirs = withPhoto();
    const link = path.join(dirs.promptDir, 'inner.png');
    symlinkSync(path.join(dirs.promptDir, 'photo.png'), link);
    const readFileSpy = vi.fn(io.readFile);
    const result = await resolveFields(
      input(dirs, [{ name: 'photo', type: 'upload' }], { stored: { photo: link } }),
      { ...io, readFile: readFileSpy },
    );
    expect(result.uploads.get('photo')).toMatchObject({ fileName: 'inner.png', hostPath: link });
    await uploadOf(result).read();
    expect(readFileSpy.mock.calls).toEqual([[path.join(dirs.promptDir, 'photo.png')]]);
  });

  it('has no value and no handle without a chosen file', async () => {
    const dirs = withPhoto();
    const result = await resolveFields(input(dirs, [{ name: 'photo', type: 'upload' }]), io);
    expect(result.views[0]).toMatchObject({ status: 'empty' });
    expect(result.values['photo']).toBe('');
    expect(result.uploads.size).toBe(0);
    expect(summarizeViews(result.views).missingChoices).toBe(1);
  });

  it('accepts an empty file', async () => {
    const dirs = makeEnvironment();
    writeFileSync(path.join(dirs.promptDir, 'photo.png'), '');
    const result = await resolveFields(input(dirs, [PHOTO]), io);
    expect(result.views[0]).toMatchObject({ status: 'ok', size: 0 });
    expect(await uploadOf(result).read()).toHaveLength(0);
  });

  it('refuses a file over the limit', async () => {
    const dirs = withPhoto();
    const huge: ResolverIo = {
      ...io,
      stat: () => Promise.resolve({ size: MAX_BODY_BYTES + 1, isFile: true }),
    };
    const result = await resolveFields(input(dirs, [PHOTO]), huge);
    expect(result.views[0]).toMatchObject({ status: 'error', message: 'uploadTooBig' });
    expect(result.values['photo']).toBe('');
    expect(result.uploads.size).toBe(0);
  });

  it('a folder is an error', async () => {
    const dirs = makeEnvironment();
    const result = await resolveFields(
      input(dirs, [{ name: 'photo', type: 'upload', argument: '../src' }]),
      io,
    );
    expect(result.views[0]).toMatchObject({ status: 'error', message: 'notAFile' });
    expect(result.uploads.size).toBe(0);
  });

  it('gives no reason when the check of the file fails', async () => {
    const dirs = withPhoto();
    const broken: ResolverIo = {
      ...io,
      stat: (p) => Promise.reject(new Error(`EACCES: ${p}`)),
    };
    const result = await resolveFields(input(dirs, [PHOTO]), broken);
    expect(result.views[0]).toMatchObject({ status: 'error', message: 'uploadFailed' });
  });

  it('read() fails when the file was replaced by a link that leads out', async () => {
    const dirs = withPhoto();
    const result = await resolveFields(input(dirs, [PHOTO]), io);
    const target = path.join(dirs.promptDir, 'photo.png');
    rmSync(target);
    symlinkSync(path.join(dirs.outside, 'secret.txt'), target);
    const { message } = await readError(result);
    expect(message).toBe('outsideEnvironment');
  });

  it('read() fails when the path changes between the check and the read', async () => {
    const dirs = withPhoto();
    const target = path.join(dirs.promptDir, 'photo.png');
    const swapping: ResolverIo = {
      ...io,
      readFile: async (p) => {
        const bytes = await io.readFile(p);
        rmSync(target);
        symlinkSync(path.join(dirs.outside, 'secret.txt'), target);
        return bytes;
      },
    };
    const result = await resolveFields(input(dirs, [PHOTO]), swapping);
    expect((await readError(result)).message).toBe('changed');
  });

  it('read() fails when the file grew over the limit', async () => {
    const dirs = withPhoto();
    let size = 3;
    const growing: ResolverIo = { ...io, stat: () => Promise.resolve({ size, isFile: true }) };
    const readFileSpy = vi.fn(io.readFile);
    const result = await resolveFields(input(dirs, [PHOTO]), { ...growing, readFile: readFileSpy });
    size = MAX_BODY_BYTES + 1;
    expect((await readError(result)).message).toBe('uploadTooBig');
    expect(readFileSpy).not.toHaveBeenCalled();
  });

  it('read() checks the bytes against the limit too', async () => {
    const dirs = withPhoto();
    const growing: ResolverIo = {
      ...io,
      readFile: () => Promise.resolve(new Uint8Array(MAX_BODY_BYTES + 1)),
    };
    const result = await resolveFields(input(dirs, [PHOTO]), growing);
    expect((await readError(result)).message).toBe('uploadTooBig');
  });

  it('read() has no path in its message, only in the cause', async () => {
    const dirs = withPhoto();
    const broken: ResolverIo = {
      ...io,
      readFile: (p) => Promise.reject(new Error(`EACCES: ${p}`)),
    };
    const result = await resolveFields(input(dirs, [PHOTO]), broken);
    const error = await readError(result);
    expect(error.message).toBe('uploadFailed');
    expect(String(error.cause)).toContain(dirs.promptDir);
  });

  it('read() fails when the file was deleted', async () => {
    const dirs = withPhoto();
    const result = await resolveFields(input(dirs, [PHOTO]), io);
    rmSync(path.join(dirs.promptDir, 'photo.png'));
    expect((await readError(result)).message).toBe('missing');
  });

  it('an agent run refuses a file outside of workspace, also through a link', async () => {
    const dirs = withPhoto();
    symlinkSync('../docker-compose.yaml', path.join(dirs.workspace, 'compose.txt'));
    const fields: FieldDefinition[] = [
      PHOTO,
      { name: 'Up', type: 'upload', argument: '../../docker-compose.yaml' },
      { name: 'Link', type: 'upload', argument: '../compose.txt' },
      { name: 'Chosen', type: 'upload' },
    ];
    const more: Partial<ResolveInput> = {
      stored: { Chosen: path.join(dirs.env, 'docker-compose.yaml') },
      agentFileRoot: dirs.workspace,
    };
    const { environment } = input(dirs, fields);
    for (const place of [environment, undefined]) {
      const { views, values, uploads } = await resolveFields(
        input(dirs, fields, { ...more, environment: place, fileRoot: dirs.env }),
        io,
      );
      expect(views.map(({ status, message }) => [status, message])).toEqual([
        ['ok', undefined],
        ['error', 'outsideWorkspace'],
        ['error', 'outsideWorkspace'],
        ['error', 'outsideWorkspace'],
      ]);
      expect(values).toMatchObject({ photo: 'photo.png', Up: '', Link: '', Chosen: '' });
      expect([...uploads.keys()]).toEqual(['photo']);
    }
  });

  it('read() of an agent run checks against "workspace" again', async () => {
    const dirs = withPhoto();
    const result = await resolveFields(input(dirs, [PHOTO], { agentFileRoot: dirs.workspace }), io);
    // Inside of the environment, but not of "workspace".
    const target = path.join(dirs.promptDir, 'photo.png');
    rmSync(target);
    symlinkSync(path.join(dirs.env, 'docker-compose.yaml'), target);
    expect((await readError(result)).message).toBe('outsideWorkspace');
  });

  it('reads an upload below fileRoot without an environment', async () => {
    const dirs = withPhoto();
    const result = await resolveFields(
      input(dirs, [PHOTO], { environment: undefined, fileRoot: dirs.promptDir }),
      io,
    );
    expect([...(await uploadOf(result).read())]).toEqual([0, 255, 10]);
  });
});
