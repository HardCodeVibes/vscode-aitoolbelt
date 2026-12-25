// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/progressVscode')>('./helpers/progressVscode')
  ).fakeVscode(),
);

import { agentOfClient } from '../src/environment/agents';
import { RECORD_MAX_AGE_MS } from '../src/progress/model';
import {
  progressTool,
  resetProgressCalls,
  type ProgressToolName,
} from '../src/progress/progressTools';
import { ProgressStore } from '../src/progress/store';
import {
  GET_LIMIT_TEXT,
  NOT_FOUND_TEXT,
  OPEN_LIMIT_TEXT,
  UNTRUSTED_TEXT,
} from '../src/progress/texts';
import { host, resetHost, uriOf } from './helpers/progressVscode';

let root: string;
let store: ProgressStore;
let environment: vscode.Uri;
let other: vscode.Uri;

beforeEach(async () => {
  resetHost();
  resetProgressCalls();
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-progress-'));
  environment = uriOf(root, 'my-env') as unknown as vscode.Uri;
  other = uriOf(root, 'other') as unknown as vscode.Uri;
  await fs.mkdir(path.join(root, 'my-env', 'workspace'), { recursive: true });
  host.folders = [{ uri: uriOf(root, 'my-env'), name: 'My Env' }];
  store = newStore();
});

afterEach(async () => {
  store.dispose();
  await fs.rm(root, { recursive: true, force: true });
});

function newStore(): ProgressStore {
  return new ProgressStore({
    globalStorageUri: uriOf(root, 'storage'),
  } as unknown as vscode.ExtensionContext);
}

const folder = (): string => path.join(root, 'storage', 'progress');
const call = (tool: ProgressToolName, args: Record<string, unknown>, env = environment) =>
  progressTool(store, env, tool, args, 'claude-code');
const tasks = [
  { id: 'T1', title: 'One', status: 'running' },
  { id: 'T2', title: 'Two' },
];

async function open(env = environment, title = 'Work'): Promise<string> {
  const { text, isError } = await call('open', { title, tasks }, env);
  expect(isError).toBe(false);
  const id = /Id: ([0-9a-f-]{36})/.exec(text)?.[1];
  expect(id).toBeDefined();
  return id ?? '';
}

describe('agentOfClient', () => {
  it('knows the names that the agents send', () => {
    expect(agentOfClient('claude-code')).toBe('claude');
    expect(agentOfClient('opencode')).toBe('opencode');
    expect(agentOfClient('pi')).toBe('pi');
    expect(agentOfClient('pirate')).toBeUndefined();
    expect(agentOfClient(undefined)).toBeUndefined();
  });
});

describe('progress tools', () => {
  it('open, update, get and close a progress', async () => {
    host.workspaceFile = uriOf(root, 'a.code-workspace');
    const id = await open();
    expect(await store.read(id)).toMatchObject({
      agent: 'claude',
      environment: {
        uri: environment.toString(),
        name: 'My Env',
        workspaceFile: uriOf(root, 'a.code-workspace').toString(),
      },
    });
    expect(await call('update', { id, tasks: [{ id: 'T1', status: 'done' }] })).toEqual({
      isError: false,
      text: 'Updated: 1 of 2 tasks finished. Continue with your work.',
    });
    const list = JSON.parse((await call('get', {})).text) as { id: string }[];
    expect(list.map((item) => item.id)).toEqual([id]);
    expect((await call('close', { id, result: 'done' })).text).toBe(
      'Progress closed. Tasks that are skipped now: Two.',
    );
    expect(JSON.parse((await call('get', {})).text)).toEqual([]);
    expect(host.executeCommand).not.toHaveBeenCalled();
    expect(await fs.readdir(folder())).toEqual([`${id}.json`]);
  });

  it('refuse a closed progress', async () => {
    const id = await open();
    await call('close', { id, result: 'done' });
    for (const again of [
      await call('update', { id, title: 'New' }),
      await call('close', { id, result: 'failed' }),
    ]) {
      expect(again.isError).toBe(true);
      expect(again.text).toContain('closed');
    }
  });

  it('do not find ids of others, unknown ids and paths', async () => {
    const foreign = await open(other);
    await fs.writeFile(path.join(root, 'storage', 'x.json'), '{}');
    for (const id of [foreign, '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31', '../x', 'x']) {
      expect(await call('update', { id, title: 'New' })).toEqual({
        isError: true,
        text: NOT_FOUND_TEXT,
      });
      expect((await call('close', { id, result: 'done' })).text).toBe(NOT_FOUND_TEXT);
    }
  });

  it('do not bring back a card that the user removed', async () => {
    const id = await open();
    await store.remove(id);
    expect((await call('update', { id, title: 'New' })).text).toBe(NOT_FOUND_TEXT);
    expect(await fs.readdir(folder())).toEqual([]);
    expect(store.all()).toEqual([]);
  });

  it('allow 10 open progresses per environment', async () => {
    let last = '';
    for (let i = 0; i < 10; i++) {
      last = await open();
    }
    expect((await call('open', { title: 'Work', tasks })).text).toBe(OPEN_LIMIT_TEXT);
    await open(other);
    await call('close', { id: last, result: 'done' });
    await open();
  });

  it('answer "get" three times in a row', async () => {
    const id = await open();
    for (let i = 0; i < 3; i++) {
      expect((await call('get', {})).isError).toBe(false);
    }
    expect(await call('get', {})).toEqual({ isError: true, text: GET_LIMIT_TEXT });
    await call('update', { id, title: 'New' });
    expect((await call('get', {})).isError).toBe(false);
  });

  it('keep the changes of two updates at the same time', async () => {
    const id = await open();
    await Promise.all([
      call('update', { id, tasks: [{ id: 'T1', status: 'done' }] }),
      call('update', { id, tasks: [{ id: 'T2', status: 'failed' }] }),
    ]);
    expect((await store.read(id))?.tasks.map((task) => task.status)).toEqual(['done', 'failed']);
  });

  it('refuse everything in a folder without trust', async () => {
    host.trusted = false;
    for (const tool of ['open', 'update', 'close', 'get'] as const) {
      expect(await call(tool, {})).toEqual({ isError: true, text: UNTRUSTED_TEXT });
    }
    await store.refresh();
    expect(await fs.readdir(folder())).toEqual([]);
  });
});

describe('handover', () => {
  const handovers = (): string => path.join(root, 'my-env', 'workspace', '.aitools', 'handovers');

  it('is written, linked and opened without the focus', async () => {
    const id = await open();
    const { text, isError } = await call('close', {
      id,
      result: 'done',
      handover: { summary: 'S' },
    });
    expect(isError).toBe(false);
    const [name] = await fs.readdir(handovers());
    expect(text).toContain(`Handover: /workspace/.aitools/handovers/${name ?? '?'}`);
    const uri = uriOf(handovers(), name ?? '?').toString();
    expect((await store.read(id))?.handover).toBe(uri);
    const [command, opened, viewType, options] = host.executeCommand.mock.calls[0] ?? [];
    expect([command, String(opened), viewType]).toEqual([
      'vscode.openWith',
      uri,
      'aitoolbelt.handover',
    ]);
    expect(options).toMatchObject({ preserveFocus: true, preview: false });
    const file = JSON.parse(await fs.readFile(path.join(handovers(), name ?? '?'), 'utf8')) as {
      agent: string;
      tasks: { status: string }[];
    };
    expect(file.agent).toBe('Claude Code');
    expect(file.tasks.map((task) => task.status)).toEqual(['skipped', 'skipped']);
  });

  it('with an error keeps the progress open', async () => {
    const id = await open();
    const result = await call('close', { id, result: 'done', handover: { summary: '' } });
    expect(result.isError).toBe(true);
    expect((await store.read(id))?.closedAt).toBeUndefined();
    await expect(fs.readdir(handovers())).rejects.toThrow();
  });

  it('that cannot be opened does not fail the call', async () => {
    host.executeCommand.mockRejectedValue(new Error('no editor'));
    const id = await open();
    const result = await call('close', { id, result: 'done', handover: { summary: 'S' } });
    expect(result.isError).toBe(false);
  });
});

describe('ProgressStore', () => {
  it('skips broken files', async () => {
    const id = await open();
    await fs.writeFile(path.join(folder(), '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31.json'), '{"ver');
    await fs.copyFile(path.join(folder(), `${id}.json`), path.join(folder(), 'copy.json'));
    await store.refresh();
    expect(store.all().map((record) => record.id)).toEqual([id]);
  });

  it('sees the changes of another window', async () => {
    const second = newStore();
    const changed = vi.fn();
    second.onDidChange(changed);
    const id = await open();
    host.watcher.fire();
    await vi.waitFor(() => {
      expect(second.all().map((record) => record.id)).toEqual([id]);
    });
    expect(changed).toHaveBeenCalled();
    second.dispose();
  });

  it('deletes old progresses after 7 days', async () => {
    const id = await open();
    const { updatedAt } = (await store.read(id)) ?? { updatedAt: 0 };
    await store.prune(updatedAt + RECORD_MAX_AGE_MS - 1);
    expect(await store.read(id)).toBeDefined();
    await store.prune(updatedAt + RECORD_MAX_AGE_MS);
    expect(await store.read(id)).toBeUndefined();
  });
});
