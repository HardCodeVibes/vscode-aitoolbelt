// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/promptVscode')>('./helpers/promptVscode')
  ).fakeVscode(),
);

import { FieldSession, type FieldSessionHost } from '../src/prompts/fieldSession';
import type { FieldView } from '../src/prompts/protocol';
import type { FieldDefinition } from '../src/prompts/template';
import { resetUi, ui } from './helpers/boardUiVscode';
import { host as vscodeHost, resetHost, uriOf } from './helpers/boardVscode';
import {
  type PromptFolders,
  MemoryState,
  letRunEnd,
  makeFolders,
  wasRun,
  writeScript,
} from './helpers/promptVscode';

let folders: PromptFolders;
let state: MemoryState;
let script: string;
let environment: { uri: unknown; name: string; index: number } | undefined;
const changed = vi.fn<(what: string) => void>();
const sessions: FieldSession[] = [];

const FIELD: FieldDefinition = { name: 'S', type: 'script', argument: './s.ts' };

beforeEach(() => {
  resetHost();
  resetUi();
  changed.mockReset();
  folders = makeFolders();
  state = new MemoryState();
  script = path.join(folders.prompts, 's.ts');
  environment = { uri: uriOf(folders.env), name: 'env', index: 0 };
});

afterEach(() => {
  sessions.splice(0).forEach((session) => {
    session.dispose();
  });
  rmSync(folders.root, { recursive: true, force: true });
});

function open(fields: FieldDefinition[], extra: Partial<FieldSessionHost> = {}): FieldSession {
  const session = new FieldSession({ workspaceState: state } as never, {
    documentUri: uriOf(folders.prompts, 'api.yaml') as never,
    environment: () => environment as never,
    changed,
    ...extra,
  });
  sessions.push(session);
  session.setFields(fields);
  return session;
}

async function viewOf(session: FieldSession): Promise<FieldView | undefined> {
  return (await session.resolve()).views[0];
}

async function approve(session: FieldSession): Promise<void> {
  vscodeHost.progress.message.mockResolvedValueOnce('Always Run');
  await session.approveScripts();
}

/** Waits until the script is in its run with this number. */
async function inRun(file: string, run: number): Promise<void> {
  await vi.waitFor(() => {
    expect(readFileSync(`${file}.runs`, 'utf8')).toHaveLength(run);
  });
}

const ended = (file: string): Promise<void> =>
  vi.waitFor(() => {
    expect(existsSync(`${file}.ended`)).toBe(true);
  });

it('runs a script on its own only after the approval', async () => {
  writeScript(script);
  const session = open([FIELD]);
  expect(await viewOf(session)).toMatchObject({ status: 'needsApproval' });
  await session.refreshScripts();
  // The user closes the dialog.
  await session.approveScripts();
  await session.resolve();
  await session.refreshScripts();
  expect(wasRun(script)).toBe(false);
  expect(changed).not.toHaveBeenCalled();

  await approve(session);
  expect(changed.mock.calls).toEqual([['approval']]);
  expect(await viewOf(session)).toMatchObject({ status: 'running' });
  await vi.waitFor(async () => {
    expect(await viewOf(session)).toMatchObject({ status: 'ok', value: 'run 1' });
  });
  // One call for the start and one for the end of the run.
  expect(changed.mock.calls.slice(1)).toEqual([['script'], ['script']]);
});

it('refreshScripts runs approved scripts again and waits for them', async () => {
  writeScript(script);
  const session = open([FIELD]);
  await approve(session);
  await session.refreshScripts();
  expect(await viewOf(session)).toMatchObject({ status: 'ok', value: 'run 1' });
  await session.refreshScripts();
  expect(await viewOf(session)).toMatchObject({ status: 'ok', value: 'run 2' });
});

it('a second run makes the result of the first one void', async () => {
  writeScript(script, true);
  const session = open([FIELD]);
  await session.resolve();
  session.runScript('S');
  await inRun(script, 1);
  session.runScript('S');
  await inRun(script, 2);
  letRunEnd(script, 1);
  await ended(script);
  expect(await viewOf(session)).toMatchObject({ status: 'running' });
  letRunEnd(script, 2);
  await vi.waitFor(async () => {
    expect(await viewOf(session)).toMatchObject({ status: 'ok', value: 'run 2' });
  });
});

it('cancels a run and ignores its late result', async () => {
  writeScript(script, true);
  const session = open([FIELD]);
  await session.resolve();
  session.runScript('S');
  await inRun(script, 1);
  session.cancelScript('S');
  letRunEnd(script, 1);
  await ended(script);
  expect(await viewOf(session)).toMatchObject({
    status: 'error',
    message: 'The script was cancelled.',
  });
});

it('drops the result when the argument or the environment changes', async () => {
  writeScript(script);
  writeScript(path.join(folders.prompts, 'other.ts'));
  const session = open([FIELD]);
  await session.resolve();
  session.runScript('S');
  await vi.waitFor(async () => {
    expect(await viewOf(session)).toMatchObject({ status: 'ok' });
  });
  session.setFields([{ ...FIELD }]);
  expect(await viewOf(session)).toMatchObject({ status: 'ok' });
  session.setFields([{ ...FIELD, argument: './other.ts' }]);
  expect(await viewOf(session)).toMatchObject({ status: 'needsApproval' });

  session.runScript('S');
  await vi.waitFor(async () => {
    expect(await viewOf(session)).toMatchObject({ status: 'ok' });
  });
  environment = undefined;
  expect(await viewOf(session)).toMatchObject({ status: 'error' });
  environment = { uri: uriOf(folders.env), name: 'env', index: 0 };
  expect(await viewOf(session)).toMatchObject({ status: 'needsApproval' });
});

it('runs nothing in an untrusted workspace, also when the scripts are approved', async () => {
  writeScript(script);
  const session = open([FIELD]);
  await approve(session);
  vscodeHost.progress.trusted = false;
  session.runScript('S');
  await session.refreshScripts();
  expect(await viewOf(session)).toMatchObject({ status: 'needsApproval' });
  await session.refreshScripts();
  expect(wasRun(script)).toBe(false);
});

it('does not run a script that a link takes out of the environment', async () => {
  const target = path.join(folders.outside, 'out.ts');
  writeScript(target);
  symlinkSync(target, script);
  const session = open([FIELD]);
  await approve(session);
  await session.refreshScripts();
  expect(wasRun(target)).toBe(false);
  expect(await viewOf(session)).toMatchObject({ status: 'error' });
});

it('cancels the scripts at dispose and does not call the host again', async () => {
  writeScript(script, true);
  const session = open([FIELD, { ...FIELD, name: 'Next', argument: './next.ts' }]);
  writeScript(path.join(folders.prompts, 'next.ts'));
  session.runScript('S');
  session.runScript('Next');
  await inRun(script, 1);
  changed.mockClear();
  session.dispose();
  // The queue goes on at once: the running script was cancelled.
  await session.refreshScripts();
  letRunEnd(script, 1);
  await ended(script);
  expect(changed).not.toHaveBeenCalled();
  expect(wasRun(path.join(folders.prompts, 'next.ts'))).toBe(false);
});

it('choosePath stores the path', async () => {
  const notes = path.join(folders.prompts, 'notes.txt');
  writeFileSync(notes, 'My notes');
  const session = open([
    { name: 'F', type: 'file' },
    { name: 'Fixed', type: 'file', argument: './notes.txt' },
    { name: 'T', type: 'text' },
  ]);
  await session.choosePath('F');
  expect(changed).not.toHaveBeenCalled();
  ui.openDialog.mockResolvedValue([uriOf(notes)]);
  await session.choosePath('F');
  expect(changed.mock.calls).toEqual([['path']]);
  // Like VS Code, `fsPath` has a small drive letter on Windows.
  expect(Object.values(state.get('aitoolbelt.promptValues') as object)).toEqual([
    { F: uriOf(notes).fsPath },
  ]);
  expect((await session.resolve()).values).toMatchObject({ F: 'My notes' });

  await session.choosePath('Fixed');
  await session.choosePath('T');
  await session.choosePath('Unknown');
  expect(ui.openDialog).toHaveBeenCalledTimes(2);
});

it('setValue takes only text and multiline fields', async () => {
  const types = [
    'text',
    'multiline',
    'file',
    'path',
    'script',
    'env',
    'secret',
    'dotenv',
    'upload',
  ] as const;
  const session = open(types.map((type) => ({ name: type, type })));
  const taken: string[] = [];
  for (const type of types) {
    if (await session.setValue(type, 'typed')) {
      taken.push(type);
    }
  }
  expect(taken).toEqual(['text', 'multiline']);
  expect(await session.setValue('unknown', 'typed')).toBe(false);
  expect(await session.setValue('text', 'x'.repeat(1_000_001))).toBe(false);
  expect(Object.values(state.get('aitoolbelt.promptValues') as object)).toEqual([
    { text: 'typed', multiline: 'typed' },
  ]);
});

it('reads a file of the root folder of the host without an environment', async () => {
  environment = undefined;
  writeFileSync(path.join(folders.prompts, 'notes.txt'), 'My notes');
  const fields: FieldDefinition[] = [{ name: 'F', type: 'file', argument: './notes.txt' }];
  const withRoot = open(fields, { fileRoot: () => folders.prompts });
  expect((await withRoot.resolve()).values['F']).toBe('My notes');
  // The prompt form gives no root.
  expect(await viewOf(open(fields))).toMatchObject({
    status: 'error',
    message: 'This file is not in a coding environment.',
  });
});

it('asks for secrets and .env values only when a field needs them', async () => {
  const secrets = vi.fn(() => Promise.resolve(new Set(['token'])));
  const dotenv = vi.fn(() =>
    Promise.resolve({ fileName: '.env.staging', values: new Map([['KEY', 'dotenv-value']]) }),
  );
  const session = open([{ name: 'T', type: 'text' }], { secrets, dotenv });
  await session.resolve();
  expect(secrets).not.toHaveBeenCalled();
  expect(dotenv).not.toHaveBeenCalled();

  session.setFields([
    { name: 'token', type: 'secret' },
    { name: 'KEY', type: 'dotenv' },
    { name: 'GONE', type: 'dotenv' },
  ]);
  const { views, values } = await session.resolve();
  expect(views.map((view) => [view.status, view.value, view.message])).toEqual([
    ['ok', '', undefined],
    ['ok', '', undefined],
    ['error', '', 'GONE is not in .env.staging.'],
  ]);
  expect(values).toMatchObject({ token: '', KEY: 'dotenv-value', GONE: '' });
});

it('gives a script the other values, but no secrets and no .env values', async () => {
  writeFileSync(script, 'export const execute = (ctx) => Object.entries(ctx.values).join("|");');
  const session = open(
    [
      FIELD,
      { name: 'T', type: 'text' },
      { name: 'token', type: 'secret' },
      { name: 'KEY', type: 'dotenv' },
    ],
    {
      secrets: () => Promise.resolve(new Set(['token'])),
      dotenv: () => Promise.resolve({ fileName: '.env', values: new Map([['KEY', 'hidden']]) }),
    },
  );
  await session.setValue('T', 'typed');
  await approve(session);
  await session.refreshScripts();
  expect(await viewOf(session)).toMatchObject({ status: 'ok', value: 'T,typed' });
});

it.each([
  ['secret', 'token'],
  ['dotenv', 'KEY'],
] as const)('a script that reads a %s field ends with an error', async (type, name) => {
  writeFileSync(script, `export const execute = (ctx) => 'Bearer ' + ctx.values.${name};`);
  const session = open([FIELD, { name, type }], {
    secrets: () => Promise.resolve(new Set(['token'])),
    dotenv: () => Promise.resolve({ fileName: '.env', values: new Map([['KEY', 'hidden']]) }),
  });
  await approve(session);
  await session.refreshScripts();
  const { views, values } = await session.resolve();
  expect(views[0]).toMatchObject({
    status: 'error',
    value: '',
    message: `Scripts cannot read the secret or .env value ${name}.`,
  });
  expect(values['S']).toBe('');
});

it('keeps the result of a run that starts before the first resolve', async () => {
  writeScript(script);
  const session = open([FIELD]);
  session.runScript('S');
  await session.waitForScripts();
  expect(await viewOf(session)).toMatchObject({ status: 'ok', value: 'run 1' });
});

it('drops the result of a run when the argument changes in the middle of it', async () => {
  writeScript(script, true);
  const session = open([FIELD]);
  await session.resolve();
  session.runScript('S');
  await inRun(script, 1);
  changed.mockClear();
  session.setFields([{ ...FIELD, argument: './other.ts' }]);
  writeScript(path.join(folders.prompts, 'other.ts'));
  letRunEnd(script, 1);
  await ended(script);
  await session.waitForScripts();
  expect(changed).not.toHaveBeenCalled();
  expect(await viewOf(session)).toMatchObject({ status: 'needsApproval', value: '' });
});

it('uses a default until the user types a value, also an empty one', async () => {
  writeFileSync(path.join(folders.prompts, 'note.txt'), 'hello');
  const session = open([]);
  session.setFields(
    [
      { name: 'user', type: 'text' },
      { name: 'note', type: 'file' },
      { name: 'AITOOLBELT_TEST_NOT_SET', type: 'env' },
    ],
    new Map([
      ['user', 'me'],
      ['note', './note.txt'],
      ['AITOOLBELT_TEST_NOT_SET', 'eu'],
    ]),
  );
  const { views, values } = await session.resolve(false);
  expect(values).toMatchObject({ user: 'me', note: 'hello', AITOOLBELT_TEST_NOT_SET: 'eu' });
  expect(views).toMatchObject([
    { name: 'user', value: 'me', usedDefault: true },
    { name: 'note', path: './note.txt', fixed: false, usedDefault: true },
    { name: 'AITOOLBELT_TEST_NOT_SET', status: 'ok' },
  ]);
  await session.setValue('user', '');
  expect((await session.resolve(false)).values['user']).toBe('');
});

it('chooses the file of an upload, and takes its default path', async () => {
  const photo = path.join(folders.prompts, 'photo.png');
  writeFileSync(photo, 'abc');
  const session = open([]);
  session.setFields([{ name: 'P', type: 'upload' }], new Map([['P', './photo.png']]));
  const withDefault = await session.resolve(false);
  expect(withDefault.views[0]).toMatchObject({ status: 'ok', size: 3, usedDefault: true });
  expect(withDefault.uploads.get('P')?.hostPath).toBe(uriOf(photo).fsPath);

  ui.openDialog.mockResolvedValue([uriOf(photo)]);
  await session.choosePath('P');
  expect(changed.mock.calls).toEqual([['path']]);
  const chosen = await session.resolve(false);
  expect(chosen.values).toMatchObject({ P: 'photo.png' });
  expect(chosen.views[0]?.usedDefault).toBeUndefined();
  expect(new TextDecoder().decode(await chosen.uploads.get('P')?.read())).toBe('abc');
});

it('gives a script nothing of an upload', async () => {
  writeFileSync(path.join(folders.prompts, 'photo.png'), 'abc');
  writeFileSync(script, 'export const execute = (ctx) => Object.keys(ctx.values).join();');
  const session = open([
    FIELD,
    { name: 'T', type: 'text' },
    { name: 'P', type: 'upload', argument: './photo.png' },
  ]);
  session.runScript('S');
  await session.waitForScripts();
  expect(await viewOf(session)).toMatchObject({ status: 'ok', value: 'T' });
});

it('a script that reads an upload field ends with an error', async () => {
  writeFileSync(path.join(folders.prompts, 'photo.png'), 'abc');
  writeFileSync(script, "export const execute = (ctx) => 'x' + ctx.values.P;");
  const session = open([FIELD, { name: 'P', type: 'upload', argument: './photo.png' }]);
  session.runScript('S');
  await session.waitForScripts();
  expect(await viewOf(session)).toMatchObject({
    status: 'error',
    value: '',
    message: 'Scripts cannot read the file of the field P.',
  });
});
