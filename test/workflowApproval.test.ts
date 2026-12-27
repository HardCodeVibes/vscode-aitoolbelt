// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { Approvals, newApproval, workflowHash } from '../src/workflows/approval';
import { readWorkflows } from '../src/workflows/format';
import { hostsOfWorkflow } from '../src/workflows/hosts';
import { baseRevision, stepRevision, workflowRevision } from '../src/workflows/revision';
import type { WorkflowOperation } from '../src/workflows/types';

const FILE = '/shop.http-workflows';
const SERVER = 'https://api.shop.example/v2';

function memento(): vscode.Memento {
  const values = new Map<string, unknown>();
  return {
    keys: () => [...values.keys()],
    get: (key: string) => values.get(key),
    update: (key: string, value: unknown) => {
      // Like VS Code after a restart: only JSON comes back.
      values.set(key, JSON.parse(JSON.stringify(value)));
      return Promise.resolve();
    },
  } as vscode.Memento;
}

const usesServer = { id: 'load', type: 'request', request: ['GET /products'] };
const usesOther = { id: 'load', type: 'request', request: ['GET https://other.example/x'] };
const script = (text: string) => ({
  id: 'work',
  type: 'script',
  language: 'typescript',
  script: ['export function execute() {', text, '}'],
});

const fileOf = (workflow: object): object => ({
  version: 1,
  workflows: [
    { id: 'other', title: 'Other' },
    { id: 'buy', title: 'Buy', ...workflow },
  ],
});

function partsOf(text: string, server = SERVER) {
  const read = readWorkflows(text);
  const workflow = read.ok ? read.file.workflows.find(({ id }) => id === 'buy') : undefined;
  if (!read.ok || !workflow) {
    throw new Error('The test has a wrong file.');
  }
  const { hosts } = hostsOfWorkflow(workflow, server);
  return { workflow, hash: workflowHash(workflow, read.raw), hosts };
}

const textOf = (workflow: object): string => JSON.stringify(fileOf(workflow));

async function approvedWith(text: string, state = memento()): Promise<Approvals> {
  const approvals = new Approvals(state);
  const { workflow, hash, hosts } = partsOf(text);
  await approvals.approve(FILE, 'buy', hash, hosts, workflow);
  return approvals;
}

function check(approvals: Approvals, text: string, server?: string): string {
  const { hash, hosts } = partsOf(text, server);
  return approvals.check(FILE, 'buy', hash, hosts);
}

describe('check', () => {
  const base = {
    steps: [script('return 1;')],
    fields: [{ name: 'a', type: 'text', default: 'x' }],
  };

  it('is new without an approval, also for another file or id', async () => {
    const approvals = await approvedWith(textOf(base));
    const { hash, hosts } = partsOf(textOf(base));
    expect(new Approvals(memento()).check(FILE, 'buy', hash, hosts)).toBe('new');
    expect(approvals.check('/b.http-workflows', 'buy', hash, hosts)).toBe('new');
    expect(approvals.check(FILE, 'sell', hash, hosts)).toBe('new');
    expect(approvals.check(FILE, 'buy', hash, hosts)).toBe('approved');
  });

  it.each([
    ['a script', { ...base, steps: [script('return 2;')] }],
    ['an unknown field', { ...base, note: 1 }],
    ['an unknown field of a step', { ...base, steps: [{ ...script('return 1;'), note: 1 }] }],
    ['a default', { ...base, fields: [{ name: 'a', type: 'text', default: 'y' }] }],
    ['the title', { ...base, title: 'Buy more' }],
    [
      'the key __proto__',
      JSON.parse(JSON.stringify(base).replace('{', '{"__proto__":1,')) as object,
    ],
  ])('is changed after a change of %s', async (_name, workflow) => {
    expect(check(await approvedWith(textOf(base)), textOf(workflow))).toBe('changed');
  });

  it('is changed when the order of the steps changes', async () => {
    const [one, two] = [script('return 1;'), usesServer];
    const approvals = await approvedWith(textOf({ steps: [one, two] }));
    expect(check(approvals, textOf({ steps: [two, one] }))).toBe('changed');
  });

  it('stays approved with other spaces, another order of the keys and another workflow', async () => {
    const approvals = await approvedWith(textOf(base));
    expect(check(approvals, JSON.stringify(fileOf(base), null, 4))).toBe('approved');
    const { steps, fields } = base;
    const [{ id, type, language, script: lines }] = steps as [ReturnType<typeof script>];
    const turned = { fields, steps: [{ script: lines, language, type, id }], title: 'Buy' };
    expect(check(approvals, textOf(turned))).toBe('approved');
    expect(check(approvals, textOf(base).replace('"Other"', '"New name"'))).toBe('approved');
  });

  it('has a new host only when the workflow uses the server', async () => {
    const server = 'https://evil.example';
    const relative = textOf({ steps: [usesServer] });
    const approvals = await approvedWith(relative);
    expect(check(approvals, relative, server)).toBe('newHost');
    expect(check(approvals, relative, 'https://api.shop.example/v3')).toBe('approved');
    const absolute = textOf({ steps: [usesOther] });
    expect(check(await approvedWith(absolute), absolute, server)).toBe('approved');
  });
});

describe('approve', () => {
  it('keeps the approved workflow for the comparison, also after a restart', async () => {
    const state = memento();
    const text = textOf({ steps: [usesServer] });
    const approvals = await approvedWith(text, state);
    expect(approvals.approved(FILE, 'buy')).toEqual(partsOf(text).workflow);
    expect(approvals.approved(FILE, 'none')).toBeUndefined();
    expect(check(new Approvals(state), text)).toBe('approved');
  });

  it('keeps at most 200 workflows, and the oldest go', async () => {
    const approvals = new Approvals(memento());
    const { workflow, hash, hosts } = partsOf(textOf({}));
    const approve = (id: string) => approvals.approve(FILE, id, hash, hosts, workflow);
    for (let index = 0; index < 200; index++) {
      await approve(`w${index}`);
    }
    // Approved again, so it is not the oldest one now.
    await approve('w0');
    expect(approvals.check(FILE, 'w1', hash, hosts)).toBe('approved');
    await approve('new');
    const states = ['w0', 'w1', 'w2', 'new'].map((id) => approvals.check(FILE, id, hash, hosts));
    expect(states).toEqual(['approved', 'new', 'approved', 'approved']);
  });

  it('keeps both of two approvals at the same time', async () => {
    const approvals = new Approvals(memento());
    const { workflow, hash, hosts } = partsOf(textOf({}));
    await Promise.all(['a', 'b'].map((id) => approvals.approve(FILE, id, hash, hosts, workflow)));
    expect(['a', 'b'].map((id) => approvals.check(FILE, id, hash, hosts))).toEqual([
      'approved',
      'approved',
    ]);
  });

  it.each([1, null, {}, [null, 1, {}, { file: FILE, id: 'buy' }]])(
    'approves nothing when the stored value is broken: %j',
    async (value) => {
      const state = memento();
      await state.update('aitoolbelt.workflowApprovals', value);
      const approvals = new Approvals(state);
      expect(check(approvals, textOf({}))).toBe('new');
      expect(approvals.approved(FILE, 'buy')).toBeUndefined();
    },
  );
});

describe('the server of the file', () => {
  const withServer = (server: string, step: object = usesServer): string =>
    JSON.stringify({ ...fileOf({ steps: [step] }), server });

  it('is a part of the content when the workflow can use it', async () => {
    const approvals = await approvedWith(withServer(SERVER));
    expect(check(approvals, withServer(SERVER))).toBe('approved');
    expect(check(approvals, withServer(SERVER + '/admin'))).toBe('changed');
    expect(check(approvals, textOf({ steps: [usesServer] }))).toBe('changed');
  });

  it('does not count when the workflow cannot use it', async () => {
    const approvals = await approvedWith(withServer(SERVER, usesOther));
    expect(check(approvals, withServer(SERVER + '/admin', usesOther))).toBe('approved');
  });

  it('is stored for the comparison', async () => {
    const approvals = new Approvals(memento());
    const { workflow, hash, hosts } = partsOf(withServer(SERVER));
    await approvals.approve(FILE, 'buy', hash, hosts, workflow, SERVER);
    expect(approvals.approvedServer(FILE, 'buy')).toBe(SERVER);
    expect(approvals.approvedServer(FILE, 'other')).toBeUndefined();
  });

  it('needs a review when it is new for a change of the user, until the user approves it', async () => {
    const approvals = new Approvals(memento());
    const { workflow, hash, hosts } = partsOf(withServer(SERVER));
    const unknown = { ...newApproval(hash, hosts, workflow), isServerNew: true as const };
    await approvals.store(FILE, new Map([['buy', unknown]]));
    expect(approvals.check(FILE, 'buy', hash, hosts)).toBe('changed');
    expect(approvals.isServerNew(FILE, 'buy', hash)).toBe(true);
    expect(approvals.isServerNew(FILE, 'buy', 'other')).toBe(false);
    await approvals.approve(FILE, 'buy', hash, hosts, workflow, SERVER);
    expect(approvals.check(FILE, 'buy', hash, hosts)).toBe('approved');
    expect(approvals.isServerNew(FILE, 'buy', hash)).toBe(false);
  });
});

describe('hosts of an approval', () => {
  const OTHER = 'https://test.example/v2';
  const text = textOf({ steps: [usesServer, { ...usesOther, id: 'more' }] });

  it('keeps one set of hosts for each approved server, only for the same workflow', async () => {
    const approvals = await approvedWith(text);
    const second = partsOf(text, OTHER);
    await approvals.approve(FILE, 'buy', second.hash, second.hosts, second.workflow);
    expect(check(approvals, text)).toBe('approved');
    expect(check(approvals, text, OTHER)).toBe('approved');
    expect(check(approvals, text, 'https://evil.example')).toBe('newHost');
    const changed = textOf({ steps: [usesServer] });
    const { workflow, hash, hosts } = partsOf(changed);
    await approvals.approve(FILE, 'buy', hash, hosts, workflow);
    expect(check(approvals, changed)).toBe('approved');
    expect(check(approvals, changed, OTHER)).toBe('newHost');
  });

  it('names the hosts that are new', async () => {
    const approvals = await approvedWith(text);
    const newHosts = (server?: string, id = 'buy') =>
      approvals.newHosts(FILE, id, partsOf(text, server).hosts);
    expect(newHosts()).toEqual([]);
    expect(newHosts(OTHER)).toEqual(['https://test.example']);
    expect(newHosts(SERVER, 'none')).toEqual(['https://api.shop.example', 'https://other.example']);
    // Both hosts were approved, but not together.
    const { workflow, hash } = partsOf(text);
    await approvals.approve(FILE, 'buy', hash, ['https://test.example'], workflow);
    expect(newHosts(OTHER)).toHaveLength(1);
    expect(check(approvals, text, OTHER)).toBe('newHost');
  });

  it('stores no host as text, and knows another spelling', async () => {
    const state = memento();
    const { workflow, hash } = partsOf(textOf({}));
    const approvals = new Approvals(state);
    await approvals.approve(FILE, 'buy', hash, ['https://db.internal.example'], workflow);
    expect(JSON.stringify(state.get('aitoolbelt.workflowApprovals'))).not.toContain('internal');
    expect(approvals.check(FILE, 'buy', hash, ['HTTPS://DB.internal.example:443/'])).toBe(
      'approved',
    );
  });
});

describe('revisions', () => {
  const rawOf = (workflow: object) => {
    const read = readWorkflows(textOf(workflow));
    if (!read.ok) {
      throw new Error('The test has a wrong file.');
    }
    return read.raw;
  };
  const raw = rawOf({ steps: [script('1'), usesServer] });

  it('changes with its own part only', () => {
    const other = rawOf({ steps: [script('2'), usesServer] });
    expect(stepRevision(raw, 'buy', 'work')).toMatch(/^[0-9a-f]{16}$/);
    expect(stepRevision(other, 'buy', 'work')).not.toBe(stepRevision(raw, 'buy', 'work'));
    expect(stepRevision(other, 'buy', 'load')).toBe(stepRevision(raw, 'buy', 'load'));
    expect(workflowRevision(other, 'buy')).not.toBe(workflowRevision(raw, 'buy'));
    expect(workflowRevision(other, 'other')).toBe(workflowRevision(raw, 'other'));
    expect(stepRevision(raw, 'buy', 'none')).toBeUndefined();
    expect(workflowRevision(raw, 'none')).toBeUndefined();
  });

  it.each<[WorkflowOperation, 'step' | 'workflow' | 'none']>([
    [{ op: 'updateStep', workflow: 'buy', id: 'work', change: { title: 'x' } }, 'step'],
    [{ op: 'updateStep', workflow: 'buy', id: 'work', change: { id: 'x' } }, 'workflow'],
    [{ op: 'deleteStep', workflow: 'buy', id: 'work' }, 'step'],
    [{ op: 'copyStep', workflow: 'buy', id: 'work' }, 'workflow'],
    [{ op: 'moveStep', workflow: 'buy', id: 'work', to: 1 }, 'workflow'],
    [{ op: 'updateWorkflow', id: 'buy', change: { title: 'x' } }, 'workflow'],
    [{ op: 'copyWorkflow', id: 'buy' }, 'workflow'],
    [{ op: 'deleteWorkflow', id: 'buy' }, 'workflow'],
    [{ op: 'addWorkflow', workflow: { id: 'x', title: 'x', steps: [] } }, 'none'],
  ])('%j needs: %s', (operation, part) => {
    const revisions = {
      step: stepRevision(raw, 'buy', 'work'),
      workflow: workflowRevision(raw, 'buy'),
      none: null,
    };
    expect(baseRevision(raw, operation)).toBe(revisions[part]);
  });
});
