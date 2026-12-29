// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Checks a workflow before its run, without a view. Files, values and approvals are real.

import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () =>
  (await vi.importActual<typeof import('./helpers/apiVscode')>('./helpers/apiVscode')).fakeVscode(),
);

import { type Preparation, RunPreparation } from '../src/workflows/runPreparation';
import type { Workflow } from '../src/workflows/types';
import { WorkflowInput } from '../src/workflows/workflowInput';
import type { ReviewTarget } from '../src/workflows/workflowParts';
import { host, uriOf } from './helpers/boardVscode';
import { openWorkflowWindow, type WorkflowWindow } from './helpers/workflowWindow';

const SECRET = 'top-secret-token';
const SERVER = 'https://api.shop.test';
const buy: Workflow = {
  id: 'buy',
  title: 'Buy',
  fields: [
    { name: 'user', type: 'text', default: 'me' },
    { name: 'note', type: 'multiline' },
    { name: 'key', type: 'secret' },
    { name: 'REGION', type: 'env', default: 'eu' },
    { name: 'doc', type: 'file', default: './doc.txt' },
  ],
  steps: [
    {
      id: 'load',
      type: 'request',
      request: 'POST /${user}?note=${note:multiline}\nX-Key: ${key:secret}\n\n${doc:file}',
    },
    { id: 'second', type: 'request', request: 'GET /second' },
  ],
};

let shop: WorkflowWindow;
let input: WorkflowInput;
let preparation: RunPreparation;

beforeEach(() => {
  shop = openWorkflowWindow();
  shop.write([buy], { server: SERVER });
  writeFileSync(path.join(shop.folder, 'doc.txt'), 'hello');
  input = new WorkflowInput(shop.parts.context, shop.parts.secrets, shop.uri, () => undefined);
  preparation = new RunPreparation(shop.parts, shop.uri, input, () => Promise.resolve(undefined));
});

afterEach(() => {
  // It never decides what the user sees.
  expect(host.progress.message).not.toHaveBeenCalled();
  input.dispose();
  shop.close();
});

function expectKind<K extends Preparation['kind']>(
  result: Preparation,
  kind: K,
): Extract<Preparation, { kind: K }> {
  expect(result).toMatchObject({ kind });
  return result as Extract<Preparation, { kind: K }>;
}

const approve = ({ key, workflow, hash, hosts }: ReviewTarget): Promise<void> =>
  shop.parts.approvals.approve(key, workflow.id, hash, hosts, workflow);

async function approveNow(): Promise<void> {
  await approve(
    expectKind(await preparation.prepare('buy', { allowEmpty: true }), 'review').target,
  );
}

const problemOf = async (...args: Parameters<RunPreparation['prepare']>): Promise<string> =>
  expectKind(await preparation.prepare(...args), 'problem').text;

describe('prepare', () => {
  it('asks for a review first, before the workflow is approved', async () => {
    const { target, views } = expectKind(
      await preparation.prepare('buy', { allowEmpty: true }),
      'review',
    );
    expect(target).toMatchObject({ state: 'new', workflow: buy, hosts: [SERVER], server: SERVER });
    expect(views.fields.map(({ name }) => name)).toEqual(['user', 'note', 'key', 'REGION', 'doc']);
  });

  it('gives the checked run of an approved workflow, and no secret in the views', async () => {
    await approveNow();
    await shop.parts.secrets.set(shop.uri.toString(), 'key', SECRET);
    const { run, target, views } = expectKind(
      await preparation.prepare('buy', { allowEmpty: true, upTo: 'load' }),
      'ready',
    );
    expect(target.state).toBe('approved');
    expect(run).toMatchObject({
      input: {
        workflow: buy,
        server: SERVER,
        hosts: [SERVER],
        values: { user: 'me', note: '', key: SECRET, REGION: 'eu', doc: 'hello' },
      },
      environment: undefined,
    });
    expect(views.problems).toEqual([]);
    expect(JSON.stringify([views, target])).not.toContain(SECRET);
  });

  it('reads files of the environment only for a run of the user, not for one of an agent', async () => {
    const environment = path.join(shop.folder, '..', '..');
    writeFileSync(path.join(environment, 'host.txt'), 'of the host');
    const [first] = buy.steps;
    if (!first) {
      throw new Error('There is no step.');
    }
    const fields = [{ name: 'doc', type: 'file' as const, default: '../../host.txt' }];
    shop.write([{ ...buy, fields, steps: [{ ...first, request: 'POST /x\n\n${doc:file}' }] }], {
      server: SERVER,
    });
    await approveNow();
    const { run } = expectKind(await preparation.prepare('buy', {}), 'ready');
    expect(run.input.values).toMatchObject({ doc: 'of the host' });

    const ofAgent = new WorkflowInput(
      ...([shop.parts.context, shop.parts.secrets, shop.uri, () => undefined] as const),
      uriOf(environment, 'workspace') as never,
    );
    const agentRun = new RunPreparation(shop.parts, shop.uri, ofAgent, () =>
      Promise.resolve(undefined),
    );
    expect(expectKind(await agentRun.prepare('buy', {}), 'problem').text).toBe(
      'doc: The path must be inside the "workspace" folder of the coding environment.',
    );
    ofAgent.dispose();
  });

  describe('with a file to send', () => {
    const OUTSIDE =
      'photo: The path must be inside the "workspace" folder of the coding environment.';
    let environment: string;
    let ofAgent: WorkflowInput;
    let agentRun: RunPreparation;

    beforeEach(() => {
      environment = path.join(shop.folder, '..', '..');
      writeFileSync(path.join(environment, 'host.png'), 'of the host');
      writeFileSync(path.join(shop.folder, 'a.png'), 'of the workspace');
      ofAgent = new WorkflowInput(
        ...([shop.parts.context, shop.parts.secrets, shop.uri, () => undefined] as const),
        uriOf(environment, 'workspace') as never,
      );
      agentRun = new RunPreparation(shop.parts, shop.uri, ofAgent, () =>
        Promise.resolve(undefined),
      );
    });
    afterEach(() => {
      ofAgent.dispose();
    });

    async function use(file: string): Promise<void> {
      const fields = [{ name: 'photo', type: 'upload' as const, default: file }];
      const steps = [{ id: 'send', type: 'request', request: 'POST /x\n\n${photo:upload}' }];
      shop.write([{ ...buy, fields, steps }], { server: SERVER });
      await approveNow();
    }
    const readPhoto = async (run: Extract<Preparation, { kind: 'ready' }>['run']) =>
      Buffer.from((await run.input.uploads.get('photo')?.read()) ?? []).toString();

    it('gives the file to the run, and no host path to the views', async () => {
      await use('./a.png');
      for (const each of [preparation, agentRun]) {
        const { run, views, target } = expectKind(await each.prepare('buy', {}), 'ready');
        expect(run.input.values).toMatchObject({ photo: 'a.png' });
        expect(await readPhoto(run)).toBe('of the workspace');
        expect(views.fields).toMatchObject([{ name: 'photo', path: './a.png', size: 16 }]);
        expect(JSON.stringify([views, target, run])).not.toContain(path.join(shop.folder, 'a.png'));
      }
    });

    it('reads a file outside of "workspace" only for a run of the user', async () => {
      await use('../../host.png');
      const { run } = expectKind(await preparation.prepare('buy', {}), 'ready');
      expect(await readPhoto(run)).toBe('of the host');
      expect(expectKind(await agentRun.prepare('buy', {}), 'problem').text).toBe(OUTSIDE);
    });

    it('refuses a link that leads out in a run of an agent, also when it is new', async () => {
      const link = path.join(shop.folder, 'link.png');
      symlinkSync(path.join(environment, 'host.png'), link);
      await use('./link.png');
      expect(expectKind(await agentRun.prepare('buy', {}), 'problem').text).toBe(OUTSIDE);

      await use('./a.png');
      const { run } = expectKind(await agentRun.prepare('buy', {}), 'ready');
      rmSync(path.join(shop.folder, 'a.png'));
      symlinkSync(path.join(environment, 'host.png'), path.join(shop.folder, 'a.png'));
      await expect(readPhoto(run)).rejects.toThrow('must be inside the "workspace" folder');
    });

    it('refuses a value for it', async () => {
      await use('./a.png');
      expect(await problemOf('buy', { values: { photo: './a.png' } })).toBe(
        '"photo" is not a text field of this workflow, so it cannot get a value.',
      );
    });
  });

  it('names the empty fields, before it looks at the approval', async () => {
    const { names, views } = expectKind(await preparation.prepare('buy', {}), 'empty');
    expect(names).toEqual(['note', 'key']);
    expect(views.fields).toHaveLength(5);
  });

  it('says why a workflow cannot run', async () => {
    expect(await problemOf('gone', {})).toContain('no longer in the file');
    expect(await problemOf('buy', { upTo: 'gone' })).toContain('no longer in the file');
    shop.write([buy]);
    expect(await problemOf('buy', {})).toContain('there is no server');
    shop.write([{ ...buy, fields: [{ name: 'user', type: 'secret' }] }], { server: SERVER });
    const { text, views } = expectKind(await preparation.prepare('buy', {}), 'problem');
    expect(text).toMatch(/^Step "load", line 1: /);
    expect(views?.problems).toMatchObject([{ step: 'load', line: 1 }]);
    host.progress.trusted = false;
    expect(await problemOf('buy', {})).toBe('Trust this folder to run workflows.');
  });
});

describe('values for one run', () => {
  it('change the run and the views, but not the stored values', async () => {
    await approveNow();
    await input.setValue(
      expectKind(await preparation.prepare('buy', { allowEmpty: true }), 'ready').run.input.fields,
      'note',
      'typed',
    );
    const stored = JSON.stringify([...shop.state.data]);
    const values = { user: 'sam', note: 'a\nb' };
    const { run, views } = expectKind(
      await preparation.prepare('buy', { allowEmpty: true, values }),
      'ready',
    );
    expect(run.input.values).toMatchObject({ user: 'sam', note: 'a\nb' });
    expect(views.fields).toMatchObject([
      { name: 'user', value: 'sam' },
      { value: 'a\nb' },
      {},
      {},
      {},
    ]);
    expect(views.fields[0]).not.toHaveProperty('usedDefault');
    expect(JSON.stringify([...shop.state.data])).toBe(stored);

    const next = expectKind(await preparation.prepare('buy', { allowEmpty: true }), 'ready');
    expect(next.run.input.values).toMatchObject({ user: 'me', note: 'typed' });
  });

  it('can empty a field', async () => {
    await shop.parts.secrets.set(shop.uri.toString(), 'key', SECRET);
    const values = { user: '', note: 'x' };
    expect(expectKind(await preparation.prepare('buy', { values }), 'empty').names).toEqual([
      'user',
    ]);
  });

  it.each(['key', 'REGION', 'doc', 'HOST', 'unknown', 'constructor'])(
    'refuses a value for %s',
    async (name) => {
      const step = { id: 'env', type: 'request', request: 'GET /\nX-Host: ${HOST:dotenv}' };
      shop.write([{ ...buy, steps: [...buy.steps, step] }], { server: SERVER });
      const values = { user: 'sam', [name]: '/etc/passwd' };
      expect(await problemOf('buy', { allowEmpty: true, values })).toContain(`"${name}"`);
    },
  );

  it('asks for a review when a value changes the host', async () => {
    const steps: Workflow['steps'] = [{ id: 'load', type: 'request', request: 'GET /' }];
    const fields: Workflow['fields'] = [{ name: 'shop', type: 'text', default: 'api' }];
    shop.write([{ ...buy, fields, steps }], { server: 'https://${shop}.shop.test' });
    await approveNow();
    expectKind(await preparation.prepare('buy', {}), 'ready');
    const { target } = expectKind(
      await preparation.prepare('buy', { values: { shop: 'evil' } }),
      'review',
    );
    expect(target).toMatchObject({ state: 'newHost', hosts: ['https://evil.shop.test'] });
    expectKind(await preparation.prepare('buy', {}), 'ready');
  });
});
