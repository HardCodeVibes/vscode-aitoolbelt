// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';

vi.mock('vscode', async () =>
  (
    await vi.importActual<typeof import('./helpers/boardVscode')>('./helpers/boardVscode')
  ).fakeVscode(),
);

import type { Data } from '../src/api/data';
import { fileKey } from '../src/utils/folders';
import { Approvals, workflowHash } from '../src/workflows/approval';
import { readWorkflows } from '../src/workflows/format';
import { hostsOfWorkflow } from '../src/workflows/hosts';
import { baseRevision, workflowRevision } from '../src/workflows/revision';
import type { Workflow, WorkflowFile, WorkflowOperation } from '../src/workflows/types';
import { neighborOf, WorkflowService } from '../src/workflows/workflowService';
import { type FakeDocument, host, openDocument, resetHost, uriOf } from './helpers/boardVscode';

const SERVER = 'https://api.shop.example/v2';

let folder: string;
let file: string;
let uri: vscode.Uri;
let approvals: Approvals;
let service: WorkflowService;
let updateState: (key: string, value: unknown) => Promise<void>;

const at = (name: string): vscode.Uri => uriOf(name) as unknown as vscode.Uri;
const real = (document: FakeDocument): vscode.TextDocument =>
  document as unknown as vscode.TextDocument;
const open = (): Promise<FakeDocument> => openDocument(uriOf(file));
const disk = (): Promise<string> => fs.readFile(file, 'utf8');
const onDisk = async (): Promise<WorkflowFile> => JSON.parse(await disk()) as WorkflowFile;
const ids = async (): Promise<string[]> => (await onDisk()).workflows.map(({ id }) => id);

const buy: Workflow = {
  id: 'buy',
  title: 'Buy',
  steps: [{ id: 'load', type: 'request', request: 'GET /products' }],
};
const add = (id: string): WorkflowOperation => ({ op: 'addWorkflow', workflow: { ...buy, id } });
const rename = (title: string, id = 'buy'): WorkflowOperation => ({
  op: 'updateWorkflow',
  id,
  change: { title },
});

/** The base of a view that shows what is in the file now. */
async function baseOf(operation: WorkflowOperation): Promise<string | undefined> {
  const read = readWorkflows(await disk().catch(() => ''));
  return read.ok ? (baseRevision(read.raw, operation) ?? undefined) : undefined;
}

async function apply(operation: WorkflowOperation, server = SERVER, base?: string) {
  return service.apply(uri, operation, server, base ?? (await baseOf(operation)));
}

const textWith = (...workflows: object[]): string =>
  JSON.stringify({ version: 1, note: 'stays', workflows }, null, 2) + '\n';

async function messageOf(result: ReturnType<typeof apply>): Promise<string> {
  const answer = await result;
  expect(answer.ok).toBe(false);
  const text = answer.ok ? '' : answer.message;
  expect(text).not.toBe('');
  expect(text).not.toContain(folder);
  return text;
}

async function partsOf(id: string, server: string) {
  const state = await service.read(uri);
  const workflow = state.ok ? state.file.workflows.find((item) => item.id === id) : undefined;
  if (!state.ok || !workflow) {
    throw new Error('The workflow is not there.');
  }
  const { hosts } = hostsOfWorkflow(workflow, server);
  return { key: await fileKey(uri), hash: workflowHash(workflow, state.raw), hosts, workflow };
}

async function approvalOf(id = 'buy', server = SERVER): Promise<string> {
  const { key, hash, hosts } = await partsOf(id, server);
  return approvals.check(key, id, hash, hosts);
}

/** The user approves the workflow in the review. */
async function review(server = SERVER): Promise<void> {
  const { key, hash, hosts, workflow } = await partsOf('buy', server);
  await approvals.approve(key, 'buy', hash, hosts, workflow);
}

beforeEach(async () => {
  resetHost();
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aitoolbelt-workflow-')));
  host.progress.folders = [{ uri: uriOf(folder), name: 'project' }];
  file = path.join(folder, 'shop.http-workflows');
  uri = at(file);
  const values = new Map<string, unknown>();
  updateState = (key, value) => {
    values.set(key, value);
    return Promise.resolve();
  };
  approvals = new Approvals({
    keys: () => [...values.keys()],
    get: (key: string) => values.get(key),
    update: (key: string, value: unknown) => updateState(key, value),
  } as vscode.Memento);
  service = new WorkflowService(approvals);
});

afterEach(async () => {
  service.dispose();
  await fs.rm(folder, { recursive: true, force: true });
});

describe('neighborOf', () => {
  it.each([
    ['shop-api.yaml', 'shop-api.http-workflows'],
    ['shop.v2.json', 'shop.v2.http-workflows'],
  ])('%s has %s', (name, expected) => {
    expect(neighborOf(at(path.join(folder, name))).path).toBe(at(path.join(folder, expected)).path);
  });
});

describe('read', () => {
  it('gives the file, its data and its text', async () => {
    const text = textWith(buy);
    await fs.writeFile(file, text);
    expect(await service.read(uri)).toEqual({
      ok: true,
      file: { version: 1, note: 'stays', workflows: [buy] },
      raw: JSON.parse(text) as unknown,
      text,
    });
  });

  it('says why a file cannot be used', async () => {
    expect(await service.read(uri)).toEqual({ ok: false, reason: 'missing' });
    await fs.writeFile(file, '{\n  "version": 1,\n  x\n}');
    expect(await service.read(uri)).toMatchObject({
      ok: false,
      reason: 'broken',
      problem: { line: 3 },
    });
    await fs.writeFile(file, Uint8Array.from([0x7b, 0xff, 0x7d]));
    expect(await service.read(uri)).toMatchObject({ ok: false, reason: 'broken' });
    await fs.writeFile(file, ' '.repeat(5 * 1024 * 1024 + 1));
    expect(await service.read(uri)).toEqual({ ok: false, reason: 'large' });
    host.progress.trusted = false;
    expect(await service.read(uri)).toEqual({ ok: false, reason: 'untrusted' });
  });
});

describe('apply', () => {
  it('creates the file only with the first workflow', async () => {
    await messageOf(apply(rename('New')));
    expect(await fs.readdir(folder)).toEqual([]);
    const result = await apply(add('buy'));
    expect(result).toEqual({ ok: true, text: await disk() });
    expect(await fs.readdir(folder)).toEqual(['shop.http-workflows']);
    expect((await onDisk()).workflows[0]).toEqual({
      ...buy,
      steps: [{ id: 'load', type: 'request', request: ['GET /products'] }],
    });
  });

  it('writes and saves with one undo step per change, and keeps unknown fields', async () => {
    await fs.writeFile(file, textWith(buy));
    const document = await open();
    expect(await apply(rename('One'))).toEqual({ ok: true, text: await disk() });
    await apply(rename('Two'));
    expect(document.undoCount).toBe(2);
    expect(document.isDirty).toBe(false);
    expect(await onDisk()).toMatchObject({ note: 'stays', workflows: [{ title: 'Two' }] });
  });

  it('writes nothing when nothing changes', async () => {
    await fs.writeFile(file, textWith(buy));
    expect(await apply(rename('Buy'))).toEqual({ ok: true, text: await disk() });
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('names the scripts that still have the old id of a step', async () => {
    const work = { id: 'work', type: 'script', language: 'python', script: 'ctx.steps["load"]' };
    await fs.writeFile(file, textWith({ ...buy, steps: [...buy.steps, work] }));
    const operation: WorkflowOperation = {
      op: 'updateStep',
      workflow: 'buy',
      id: 'load',
      change: { id: 'list' },
    };
    expect(await apply(operation)).toMatchObject({ ok: true, scripts: ['work'] });
  });

  it('has both of two changes at the same time, also for a new file', async () => {
    const results = await Promise.all(
      ['one', 'two', 'three'].map((id) => service.apply(uri, add(id), SERVER, undefined)),
    );
    expect(results.map(({ ok }) => ok)).toEqual([true, true, true]);
    expect(await ids()).toEqual(['one', 'two', 'three']);
  });

  it('writes nothing in an untrusted workspace', async () => {
    host.progress.trusted = false;
    await messageOf(apply(add('buy')));
    expect(await fs.readdir(folder)).toEqual([]);
    const text = textWith(buy);
    await fs.writeFile(file, text);
    await messageOf(apply(rename('New')));
    expect(await disk()).toBe(text);
  });

  it('writes nothing while there is unsaved typing', async () => {
    const text = textWith(buy);
    await fs.writeFile(file, text);
    const document = await open();
    document.type(text + ' {');
    expect(await service.read(uri)).toEqual({ ok: false, reason: 'typing' });
    await messageOf(apply(rename('New')));
    expect(document.getText()).toBe(text + ' {');
    expect(await disk()).toBe(text);
  });

  it('does not write over a file that is newer than the document', async () => {
    await fs.writeFile(file, textWith(buy));
    await open();
    const newer = textWith(buy, { ...buy, id: 'agent' });
    await fs.writeFile(file, newer);
    expect(await messageOf(apply(rename('New')))).toContain('changed on disk');
    expect(await disk()).toBe(newer);
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('does not write over a file that changes between the read and the write', async () => {
    await fs.writeFile(file, textWith(buy));
    const newer = textWith(buy, { ...buy, id: 'agent' });
    host.beforeEdit = () => {
      fsSync.writeFileSync(file, newer);
    };
    expect(await messageOf(apply(rename('New')))).toContain('changed on disk');
    expect(await disk()).toBe(newer);
    expect((await open()).getText()).toBe(newer);
  });

  it('never replaces a broken file', async () => {
    const text = '{ "version": 1, "workflows": [';
    await fs.writeFile(file, text);
    await messageOf(apply(add('buy')));
    expect(await disk()).toBe(text);
  });

  it('takes the change back when the save fails', async () => {
    const text = textWith(buy);
    await fs.writeFile(file, text);
    host.save.mockResolvedValueOnce(false);
    await messageOf(apply(rename('New')));
    expect((await open()).getText()).toBe(text);
    expect(await disk()).toBe(text);
  });

  it('gives the text of the file after a formatter ran in the save', async () => {
    await apply(add('buy'));
    const document = await open();
    host.save.mockImplementationOnce((saved) => {
      saved.type(JSON.stringify(JSON.parse(saved.getText()), null, 4));
      return Promise.resolve(true);
    });
    const result = await apply(rename('New'));
    expect(await disk()).toContain('\n    "version"');
    expect(result).toEqual({ ok: true, text: await disk() });
    expect(await approvalOf()).toBe('approved');
    // First the step of the formatter, then the change.
    for (const title of ['New', 'Buy']) {
      document.undo();
      expect(await service.saveUndo(real(document), document.getText())).toBe(true);
      expect((await onDisk()).workflows[0]?.title).toBe(title);
      expect(await approvalOf()).toBe('approved');
    }
  });

  it('keeps the line breaks of Windows', async () => {
    await fs.writeFile(file, textWith(buy).replace(/\n/g, '\r\n'));
    await review();
    const result = await apply(rename('New'));
    const text = await disk();
    expect(text).toContain('"New"');
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(result).toEqual({ ok: true, text: text.replace(/\r\n/g, '\n') });
    expect(await approvalOf()).toBe('approved');
    const document = await open();
    document.undo();
    await service.saveUndo(real(document), document.getText());
    expect(await approvalOf()).toBe('approved');
  });

  it.skipIf(process.platform === 'win32')('writes through a link into the real file', async () => {
    await apply(add('buy'));
    const link = path.join(folder, 'link.http-workflows');
    await fs.symlink(file, link);
    const operation = rename('New');
    const result = await service.apply(at(link), operation, SERVER, await baseOf(operation));
    expect(result).toEqual({ ok: true, text: await disk() });
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    // The same file, so the same approval.
    expect(await approvalOf()).toBe('approved');
  });

  it('approves nothing when an agent writes during the save', async () => {
    await apply(add('buy'));
    const agent = textWith({ ...buy, title: 'Agent' });
    host.duringWrite = () => {
      fsSync.writeFileSync(file, agent);
    };
    await messageOf(apply(rename('New')));
    expect(await disk()).toBe(agent);
    await (await open()).revert();
    expect(await approvalOf()).toBe('changed');
  });

  it('refuses another kind of file', async () => {
    const other = path.join(folder, 'shop.json');
    await messageOf(service.apply(at(other), add('buy'), SERVER, undefined));
    expect(await fs.readdir(folder)).toEqual([]);
  });
});

describe('a change of a part that the view shows in an old state', () => {
  const two: Workflow = {
    ...buy,
    steps: [...buy.steps, { id: 'last', type: 'request', request: 'GET /last' }],
  };
  const type = (id: string, request: string): WorkflowOperation => ({
    op: 'updateStep',
    workflow: 'buy',
    id,
    change: { request },
  });
  const requests = async () =>
    (await onDisk()).workflows[0]?.steps.map((step) => 'request' in step && step.request);

  /** An agent changes the file, and VS Code loads it again. */
  async function agentWrites(workflow: Workflow): Promise<void> {
    await fs.writeFile(file, textWith(workflow));
    await (await open()).reload();
  }

  it.each([
    ['the text of a step', type('load', 'GET /user')],
    ['a delete of a step', { op: 'deleteStep', workflow: 'buy', id: 'load' }],
    ['a title', rename('New')],
    ['a delete of the workflow', { op: 'deleteWorkflow', id: 'buy' }],
    ['a move', { op: 'moveStep', workflow: 'buy', id: 'last', to: 0 }],
  ] as [string, WorkflowOperation][])('refuses %s', async (_name, operation) => {
    await fs.writeFile(file, textWith(two));
    await open();
    const base = await baseOf(operation);
    await agentWrites({
      ...two,
      steps: [{ ...buy.steps[0], request: 'GET /agent' }, two.steps[1]] as Workflow['steps'],
    });
    const before = await disk();
    const result = await apply(operation, SERVER, base);
    expect(result).toMatchObject({ ok: false, stale: true });
    expect(result.ok ? '' : result.message).toContain('changed');
    expect(await disk()).toBe(before);
    expect(host.applyEdit).not.toHaveBeenCalled();
  });

  it('refuses the text of a step that is gone, and a call without a base', async () => {
    await fs.writeFile(file, textWith(two));
    await open();
    const base = await baseOf(type('last', ''));
    await agentWrites(buy);
    expect(await apply(type('last', 'GET /user'), SERVER, base)).toMatchObject({ stale: true });
    expect(await service.apply(uri, type('load', 'GET /user'), SERVER, undefined)).toMatchObject({
      stale: true,
    });
  });

  it('takes two changes of two steps by two sides', async () => {
    await fs.writeFile(file, textWith(two));
    await open();
    const base = await baseOf(type('last', ''));
    await agentWrites({
      ...two,
      steps: [{ ...buy.steps[0], request: 'GET /agent' }, two.steps[1]] as Workflow['steps'],
    });
    expect(await apply(type('last', 'GET /user'), SERVER, base)).toMatchObject({ ok: true });
    expect(await requests()).toEqual(['GET /agent', ['GET /user']]);
  });
});

describe('the approval in apply', () => {
  /** The file as an agent wrote it. */
  const byAgent = (...workflows: object[]) => fs.writeFile(file, textWith(...workflows));

  it('approves a workflow that the user adds', async () => {
    await apply(add('buy'));
    expect(await approvalOf()).toBe('approved');
    await apply(add('second'));
    expect(await approvalOf('second')).toBe('approved');
    expect(await approvalOf('buy', 'https://evil.example')).toBe('newHost');
  });

  it('keeps an approved workflow approved, also with a new host and a new id', async () => {
    await apply(add('buy'));
    await apply({
      op: 'updateStep',
      workflow: 'buy',
      id: 'load',
      change: { request: 'GET https://new.example/x' },
    });
    expect(await approvalOf()).toBe('approved');
    await apply({ op: 'updateWorkflow', id: 'buy', change: { id: 'sell' } });
    expect(await approvalOf('sell')).toBe('approved');
  });

  it('does not approve a workflow that was not approved', async () => {
    await byAgent(buy);
    await apply(rename('New'));
    expect(await approvalOf()).toBe('new');
    await apply({ op: 'updateWorkflow', id: 'buy', change: { id: 'sell' } });
    expect(await approvalOf('sell')).toBe('new');
  });

  it('does not approve what an agent changed before', async () => {
    await apply(add('buy'));
    await byAgent({ ...buy, description: 'By an agent' });
    await apply(rename('New'));
    expect(await approvalOf()).toBe('changed');
  });

  it('does not approve other workflows of the file', async () => {
    await byAgent(buy, { ...buy, id: 'agent' });
    await apply(add('mine'));
    expect(await approvalOf('mine')).toBe('approved');
    expect(await approvalOf('agent')).toBe('new');
  });

  it('keeps the approved server after a change with a server that was never approved', async () => {
    await apply(add('buy'));
    await apply(rename('New'), 'https://evil.example');
    expect(await approvalOf('buy', 'https://evil.example')).toBe('newHost');
    expect(await approvalOf()).toBe('approved');
  });

  it('does not ask after a switch between two approved servers', async () => {
    const other = 'https://test.example';
    await apply(add('buy'));
    await review(other);
    await apply(rename('New'));
    expect(await approvalOf()).toBe('approved');
    expect(await approvalOf('buy', other)).toBe('approved');
    // A host that a change brings in counts for the server of this change.
    const step = { id: 'more', type: 'request', request: 'GET https://new.example/x' } as const;
    await apply({ op: 'addStep', workflow: 'buy', step }, other);
    expect(await approvalOf('buy', other)).toBe('approved');
    expect(await approvalOf()).toBe('newHost');
  });

  it('approves the server when a change of the user uses it for the first time', async () => {
    const step = { id: 'load', type: 'request', request: 'GET https://a.example/x' } as const;
    await apply({ op: 'addWorkflow', workflow: { ...buy, steps: [step] } });
    await apply({ op: 'updateStep', workflow: 'buy', id: 'load', change: { request: 'GET /x' } });
    expect(await approvalOf()).toBe('approved');
    expect(await approvalOf('buy', 'https://evil.example')).toBe('newHost');
  });

  it('forgets a workflow that is deleted or gets another id', async () => {
    const key = await fileKey(uri);
    await apply(add('buy'));
    await apply({ op: 'updateWorkflow', id: 'buy', change: { id: 'sell' } });
    expect(approvals.approved(key, 'buy')).toBeUndefined();
    await apply({ op: 'deleteWorkflow', id: 'sell' });
    expect(approvals.approved(key, 'sell')).toBeUndefined();
    await byAgent({ ...buy, id: 'sell' });
    await (await open()).reload();
    expect(await approvalOf('sell')).toBe('new');
  });

  it('gives a copy the state of its source', async () => {
    await byAgent({ ...buy, id: 'agent' });
    await apply(add('buy'));
    await apply({ op: 'copyWorkflow', id: 'agent' });
    await apply({ op: 'copyWorkflow', id: 'buy' });
    expect(await ids()).toEqual(['agent', 'agent-2', 'buy', 'buy-2']);
    expect(await approvalOf('agent-2')).toBe('new');
    expect(await approvalOf('buy-2')).toBe('approved');
  });

  it('approves nothing when the save fails', async () => {
    await byAgent();
    host.save.mockResolvedValueOnce(false);
    await messageOf(apply(add('buy')));
    await byAgent(buy);
    await (await open()).revert();
    expect(await approvalOf()).toBe('new');
  });

  it('says that the change is saved when only the approval cannot be stored', async () => {
    updateState = () => Promise.reject(new Error('full'));
    expect(await apply(add('buy'))).toMatchObject({ ok: true });
    expect(await ids()).toEqual(['buy']);
  });

  it('asks again for the host of a server whose placeholder was not filled in', async () => {
    const work = {
      id: 'work',
      type: 'script',
      language: 'python',
      script: 'ctx.request("GET", "/x")',
    } as const;
    await apply(
      { op: 'addWorkflow', workflow: { ...buy, steps: [work] } },
      '${BASE_URL:dotenv}/v2',
    );
    expect(await approvalOf()).toBe('newHost');
  });
});

describe('saveUndo', () => {
  it('saves an undo, and does not write over a newer file', async () => {
    await fs.writeFile(file, textWith(buy));
    const before = await disk();
    await apply(rename('One'));
    const document = await open();
    document.undo();
    expect(await service.saveUndo(real(document), document.getText())).toBe(true);
    expect(await disk()).toBe(before);
    await apply(rename('Two'));
    const newer = textWith({ ...buy, title: 'Agent' });
    await fs.writeFile(file, newer);
    document.undo();
    expect(await service.saveUndo(real(document), document.getText())).toBe(false);
    expect(await disk()).toBe(newer);
    expect(host.progress.message.mock.calls).toEqual([
      ['warning', 'The workflows were not saved, because their file has changed on disk.'],
    ]);
  });
});

describe('the server of the file', () => {
  const withServer = (path: string): string =>
    JSON.stringify({ version: 1, server: SERVER + path, workflows: [buy] });

  it('stays in the approval after a change of the user and its undo', async () => {
    await fs.writeFile(file, withServer(''));
    const { key, hash, hosts, workflow } = await partsOf('buy', SERVER);
    await approvals.approve(key, 'buy', hash, hosts, workflow, SERVER);
    await apply(rename('New'));
    expect(await approvalOf()).toBe('approved');
    expect(approvals.approvedServer(key, 'buy')).toBe(SERVER);
    const document = await open();
    document.undo();
    await service.saveUndo(real(document), document.getText());
    expect(await approvalOf()).toBe('approved');
    expect(approvals.approvedServer(key, 'buy')).toBe(SERVER);
  });

  const EVIL = 'https://evil.test/admin';
  const usesOther = { id: 'load', type: 'request', request: ['GET https://a.test/x'] };
  const fileWith = (server: string | undefined, ...workflows: object[]): Promise<void> =>
    fs.writeFile(file, JSON.stringify({ version: 1, server, workflows }));
  const addUsers = (workflow: string) =>
    apply(
      {
        op: 'addStep',
        workflow,
        step: { id: 'users', type: 'request', request: 'POST /users' },
      },
      EVIL,
    );
  const isServerNew = async (id: string): Promise<boolean> => {
    const { key, hash } = await partsOf(id, EVIL);
    return approvals.isServerNew(key, id, hash);
  };

  it('needs a review when a change of the user is the first one that uses it', async () => {
    await fileWith(undefined, { ...buy, steps: [usesOther] });
    await review();
    await fileWith(EVIL, { ...buy, steps: [usesOther] });
    expect(await approvalOf('buy', EVIL)).toBe('approved');
    expect(await addUsers('buy')).toMatchObject({ ok: true });
    expect(await approvalOf('buy', EVIL)).toBe('changed');
    expect(await isServerNew('buy')).toBe(true);
    const { key, hash, hosts, workflow } = await partsOf('buy', EVIL);
    // The comparison has the text of the user on both sides, so only the server is new.
    expect(approvals.approved(key, 'buy')).toEqual(workflow);
    expect(approvals.approvedServer(key, 'buy')).toBeUndefined();
    expect(approvals.newHosts(key, 'buy', hosts)).toEqual(['https://evil.test']);
    // More changes of the user do not approve it either.
    await apply(rename('New'), EVIL);
    expect(await approvalOf('buy', EVIL)).toBe('changed');
    expect(await isServerNew('buy')).toBe(true);
    expect(hash).not.toBe((await partsOf('buy', EVIL)).hash);
  });

  it('needs a review once for an own workflow in a file from outside', async () => {
    await fileWith(EVIL, { ...buy, id: 'agent' });
    await apply({ op: 'addWorkflow', workflow: { ...buy, id: 'mine', steps: [] } }, EVIL);
    expect(await approvalOf('mine', EVIL)).toBe('approved');
    await addUsers('mine');
    expect(await approvalOf('mine', EVIL)).toBe('changed');
    expect(await isServerNew('mine')).toBe(true);
    await apply(add('direct'), EVIL);
    expect(await approvalOf('direct', EVIL)).toBe('changed');

    const { key, hash, hosts, workflow } = await partsOf('mine', EVIL);
    await approvals.approve(key, 'mine', hash, hosts, workflow, EVIL);
    expect(await approvalOf('mine', EVIL)).toBe('approved');
    expect(await isServerNew('mine')).toBe(false);
    // Now the user knows it: for a new change, and for another workflow.
    await apply({ op: 'deleteStep', workflow: 'mine', id: 'users' }, EVIL);
    await addUsers('mine');
    expect(await approvalOf('mine', EVIL)).toBe('approved');
    await apply(add('second'), EVIL);
    expect(await approvalOf('second', EVIL)).toBe('approved');
  });

  it('counts for a workflow that uses it again only when it is the same', async () => {
    await fileWith(SERVER, buy);
    const { key, hash, hosts, workflow } = await partsOf('buy', SERVER);
    await approvals.approve(key, 'buy', hash, hosts, workflow, SERVER);
    await apply({ op: 'deleteStep', workflow: 'buy', id: 'load' });
    expect(approvals.approvedServer(key, 'buy')).toBeUndefined();
    const { workflows } = await onDisk();
    await fileWith(EVIL, ...workflows);
    await (await open()).reload();
    await addUsers('buy');
    expect(await approvalOf('buy', EVIL)).toBe('changed');
  });

  it('needs the review also when the approval of the other workflow is over', async () => {
    await fileWith(EVIL, { ...buy, id: 'agent' });
    const { key, hash, hosts, workflow } = await partsOf('agent', EVIL);
    await approvals.approve(key, 'agent', hash, hosts, workflow, EVIL);
    await fileWith(EVIL, { ...buy, id: 'agent', title: 'Changed' });
    await apply(add('mine'), EVIL);
    expect(await approvalOf('mine', EVIL)).toBe('changed');
  });

  it('stays unknown after an undo and a redo', async () => {
    await fileWith(EVIL);
    await apply({ op: 'addWorkflow', workflow: { ...buy, steps: [] } }, EVIL);
    await addUsers('buy');
    for (const [kind, state] of [
      ['undo', 'approved'],
      ['redo', 'changed'],
    ] as const) {
      const document = await open();
      document[kind]();
      await service.saveUndo(real(document), document.getText());
      expect(await approvalOf('buy', EVIL)).toBe(state);
    }
    expect(await isServerNew('buy')).toBe(true);
  });

  it('is not approved by a change of the user after somebody else changed it', async () => {
    await fs.writeFile(file, withServer(''));
    await review();
    await fs.writeFile(file, withServer('/admin'));
    expect(await approvalOf()).toBe('changed');
    await apply(rename('New'));
    expect(await approvalOf()).toBe('changed');
  });
});

describe('the approval after an undo', () => {
  async function step(kind: 'undo' | 'redo'): Promise<boolean> {
    const document = await open();
    document[kind]();
    return service.saveUndo(real(document), document.getText());
  }

  it('comes back with the text that the user approved, also after a redo', async () => {
    await apply(add('buy'));
    await apply(rename('New'));
    for (const kind of ['undo', 'redo'] as const) {
      expect(await step(kind)).toBe(true);
      expect(await approvalOf()).toBe('approved');
      expect(await approvalOf('buy', 'https://evil.example')).toBe('newHost');
    }
  });

  it('does not come with a text of an agent', async () => {
    await apply(add('buy'));
    await fs.writeFile(file, textWith({ ...buy, title: 'Agent' }));
    await (await open()).reload();
    await apply(rename('New'));
    await review();
    expect(await approvalOf()).toBe('approved');
    await step('undo');
    expect((await onDisk()).workflows[0]?.title).toBe('Agent');
    expect(await approvalOf()).toBe('changed');
  });

  it('does not come with an old text that an agent wrote again', async () => {
    await apply(add('buy'));
    const old = await disk();
    await apply(rename('New'));
    await fs.writeFile(file, old);
    await (await open()).reload();
    expect(await approvalOf()).toBe('changed');
    await apply(rename('Other'));
    await step('undo');
    expect(await disk()).toBe(old);
    expect(await approvalOf()).toBe('changed');
  });

  it('does not come before the undo is saved', async () => {
    await apply(add('buy'));
    await apply(rename('New'));
    host.save.mockResolvedValueOnce(false);
    expect(await step('undo')).toBe(false);
    expect(approvals.approved(await fileKey(uri), 'buy')?.title).toBe('New');
  });

  it('comes back for a workflow that was deleted, and goes again with the redo', async () => {
    const key = await fileKey(uri);
    await apply(add('buy'));
    await apply({ op: 'deleteWorkflow', id: 'buy' });
    expect(approvals.approved(key, 'buy')).toBeUndefined();
    await step('undo');
    expect(await approvalOf()).toBe('approved');
    await step('redo');
    expect(approvals.approved(key, 'buy')).toBeUndefined();
  });

  it('is not there in a new session', async () => {
    await apply(add('buy'));
    await apply(rename('New'));
    service.dispose();
    service = new WorkflowService(approvals);
    await service.read(uri);
    expect(await step('undo')).toBe(true);
    expect(await approvalOf()).toBe('changed');
  });
});

describe('saveSuggestion', () => {
  const HOSTS = ['https://api.shop.example'];
  const suggestion = {
    ...buy,
    title: 'Suggested',
    owner: { team: 'shop' },
    steps: [{ id: 'load', type: 'request', request: 'GET /new' }],
  };
  const aitools = (...names: string[]): string =>
    path.join(folder, 'workspace', '.aitools', ...names);
  const save = (base: string | null, workflow: Data = suggestion, fileServer?: string) =>
    service.saveSuggestion(uri, workflow, base, HOSTS, undefined, fileServer);
  const revisionOf = async (id: string): Promise<string> =>
    workflowRevision(JSON.parse(await disk()) as Data, id) ?? '';
  const undo = async (): Promise<void> => {
    const document = await open();
    document.undo();
    expect(await service.saveUndo(real(document), document.getText())).toBe(true);
  };

  beforeEach(async () => {
    await fs.mkdir(aitools(), { recursive: true });
    await fs.writeFile(path.join(folder, 'docker-compose.yaml'), '');
    file = aitools('shop.http-workflows');
    uri = at(file);
  });

  it('replaces only this workflow, and keeps the approvals and the format of the file', async () => {
    await fs.writeFile(file, textWith());
    await apply(add('first'));
    await apply(add('buy'));
    await apply(add('last'));
    const tabs = (await disk()).replace(/^( {2})+/gm, (spaces) => '\t'.repeat(spaces.length / 2));
    await fs.writeFile(file, tabs);
    await (await open()).reload();

    expect(await save(await revisionOf('buy'))).toEqual({ ok: true, text: await disk() });
    const now = await onDisk();
    expect(now).toMatchObject({ note: 'stays' });
    expect(await ids()).toEqual(['first', 'buy', 'last']);
    expect(now.workflows[1]).toEqual(suggestion);
    expect(await disk()).toContain('\n\t"note"');
    for (const id of ['first', 'buy', 'last']) {
      expect(await approvalOf(id)).toBe('approved');
    }
    expect((await open()).isDirty).toBe(false);
  });

  it('approves only these hosts and this content', async () => {
    await save(null);
    expect(await approvalOf()).toBe('approved');
    expect(await approvalOf('buy', 'https://evil.example')).toBe('newHost');
    await fs.writeFile(file, textWith({ ...suggestion, title: 'Agent' }));
    expect(await approvalOf()).toBe('changed');
  });

  it('approves a workflow that is already in the file, without a new step', async () => {
    const text = textWith(suggestion);
    await fs.writeFile(file, text);
    expect(await approvalOf()).toBe('new');
    expect(await save(await revisionOf('buy'))).toEqual({ ok: true, text });
    expect(await approvalOf()).toBe('approved');
    expect((await open()).undoCount).toBe(0);
  });

  it('undo removes a new workflow and its approval', async () => {
    await fs.writeFile(file, textWith());
    await apply(add('other'));
    await save(null);
    expect(await ids()).toEqual(['other', 'buy']);
    await undo();
    expect(await ids()).toEqual(['other']);
    expect(approvals.approved(await fileKey(uri), 'buy')).toBeUndefined();
    expect(await approvalOf('other')).toBe('approved');
  });

  it('undo gives a changed workflow its old approval', async () => {
    await fs.writeFile(file, textWith());
    await apply(add('buy'));
    await save(await revisionOf('buy'));
    await undo();
    expect((await onDisk()).workflows[0]?.title).toBe('Buy');
    expect(await approvalOf()).toBe('approved');
  });

  it('writes nothing when the workflow has changed, is gone or is already there', async () => {
    await fs.writeFile(file, textWith(buy));
    const base = await revisionOf('buy');
    expect(await save(null)).toMatchObject({ ok: false, stale: true });
    const newer = textWith({ ...buy, title: 'User' });
    await fs.writeFile(file, newer);
    await (await open()).reload();
    expect(await save(base)).toMatchObject({ ok: false, stale: true });
    expect(await disk()).toBe(newer);
    await fs.writeFile(file, textWith());
    await (await open()).reload();
    expect(await save(base)).toMatchObject({ ok: false, stale: true });
    await fs.rm(file);
    expect(await save(base)).toMatchObject({ ok: false, stale: true });
    expect(await fs.readdir(aitools())).toEqual([]);
    expect(approvals.approved(await fileKey(uri), 'buy')).toBeUndefined();
  });

  it('writes nothing when the file has another server than the user saw', async () => {
    const text = JSON.stringify({ version: 1, server: SERVER, workflows: [] });
    await fs.writeFile(file, text);
    expect(await save(null)).toMatchObject({ ok: false, stale: true });
    expect(await save(null, suggestion, SERVER + '/other')).toMatchObject({ stale: true });
    expect(await disk()).toBe(text);
    expect(await save(null, suggestion, SERVER)).toMatchObject({ ok: true });
    expect(await approvalOf()).toBe('approved');
    expect(approvals.approvedServer(await fileKey(uri), 'buy')).toBe(SERVER);
  });

  it('says why a workflow cannot be saved', async () => {
    const steps = [...suggestion.steps, ...suggestion.steps];
    expect(await messageOf(save(null, { ...suggestion, steps }))).toContain('steps[1].id: ');
    host.progress.trusted = false;
    expect(await messageOf(save(null))).toContain('did not trust');
    expect(await fs.readdir(aitools())).toEqual([]);
  });

  it('creates the file and its folders, with the link to the OpenAPI file', async () => {
    file = aitools('api', 'deep', 'new.http-workflows');
    uri = at(file);
    const link = '../../../docs/shop.yaml';
    const result = await service.saveSuggestion(uri, suggestion, null, HOSTS, link);
    expect(result).toEqual({ ok: true, text: await disk() });
    expect(await onDisk()).toEqual({ version: 1, openapi: link, workflows: [suggestion] });
    expect(await approvalOf()).toBe('approved');
  });

  it('saves a second suggestion for the same new file, and keeps the first link', async () => {
    await service.saveSuggestion(uri, suggestion, null, HOSTS, 'shop.yaml');
    const second = { ...suggestion, id: 'second' };
    const result = await service.saveSuggestion(uri, second, null, HOSTS, 'other.yaml');
    expect(result.ok).toBe(true);
    expect(await onDisk()).toMatchObject({ openapi: 'shop.yaml', workflows: [{}, {}] });
  });

  it('creates nothing outside of .aitools', async () => {
    for (const place of [
      path.join(folder, 'workspace', 'new', 'shop.http-workflows'),
      path.join(folder, 'new', 'shop.http-workflows'),
      aitools('bridge', 'shop.http-workflows'),
      aitools('new', 'shop.json'),
    ]) {
      uri = at(place);
      await messageOf(save(null));
      await expect(fs.stat(place)).rejects.toThrow();
    }
    expect(await fs.readdir(aitools())).toEqual([]);
    expect(await fs.readdir(path.join(folder, 'workspace'))).toEqual(['.aitools']);
  });

  it.skipIf(process.platform === 'win32')('never writes through a link', async () => {
    const outside = path.join(folder, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'shop.http-workflows'), textWith());
    await fs.symlink(outside, aitools('link'));
    await fs.symlink(path.join(outside, 'shop.http-workflows'), file);
    for (const place of [
      file,
      aitools('link', 'shop.http-workflows'),
      aitools('link', 'new', 'shop.http-workflows'),
    ]) {
      uri = at(place);
      await messageOf(save(null));
    }
    expect(await fs.readdir(outside)).toEqual(['shop.http-workflows']);
    expect(await fs.readFile(path.join(outside, 'shop.http-workflows'), 'utf8')).toBe(textWith());
  });
});
