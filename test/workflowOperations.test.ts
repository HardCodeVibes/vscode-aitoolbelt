// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import { readWorkflows } from '../src/workflows/format';
import {
  changeWorkflows,
  freeId,
  newFileText,
  type WorkflowOperation,
} from '../src/workflows/operations';
import type { Workflow } from '../src/workflows/types';

const other = {
  id: 'other',
  title: 'Other',
  mine: true,
  steps: [{ id: 'login', type: 'request', request: 'GET /${steps.login.body}' }],
};
const data = {
  version: 1,
  extra: { a: 1 },
  workflows: [
    {
      title: 'W',
      note: 'keep',
      id: 'w',
      steps: [
        { id: 'login', type: 'request', color: 'red', request: ['GET /a?x=${steps.login.body}'] },
        {
          id: 'cart',
          type: 'request',
          request: [
            'GET /c',
            'A: ${steps.login.body.token}',
            'B: $${steps.login.x} ${steps.loginX.y}',
            'C: ${ steps.login }',
          ],
        },
        { id: 'check', type: 'script', language: 'python', script: 'ctx.steps["login"]' },
      ],
    },
    other,
  ],
};
const text = JSON.stringify(data, null, 4);

function change(operation: WorkflowOperation, before = text) {
  const result = changeWorkflows(before, operation);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return { ...result, data: JSON.parse(result.text) as typeof data };
}
const ids = (result: ReturnType<typeof change>) => result.data.workflows[0]?.steps.map((s) => s.id);
const refused = (operation: WorkflowOperation) => {
  const result = changeWorkflows(text, operation);
  return result.ok ? undefined : result.message;
};

describe('changeWorkflows', () => {
  it('writes lines and keeps unknown fields, key order, indent and other workflows', () => {
    const result = change({
      op: 'updateStep',
      workflow: 'w',
      id: 'login',
      change: { request: 'GET /b\nA: 1', title: 'In' },
    });
    const [first, second] = result.data.workflows;
    expect(first?.steps[0]).toEqual({
      id: 'login',
      type: 'request',
      color: 'red',
      request: ['GET /b', 'A: 1'],
      title: 'In',
    });
    expect(Object.keys(first ?? {})).toEqual(['title', 'note', 'id', 'steps']);
    expect(result.data.extra).toEqual({ a: 1 });
    expect(second).toEqual(other);
    expect(result.text.split('\n')[1]).toBe('    "version": 1,');
    expect(result.text.endsWith('}')).toBe(true);
  });

  it('keeps CRLF and uses 2 spaces for a new file', () => {
    const before = text.replaceAll('\n', '\r\n') + '\r\n';
    const after = change({ op: 'deleteStep', workflow: 'w', id: 'check' }, before).text;
    expect(after.replaceAll('\r\n', '')).not.toContain('\n');
    expect(after.endsWith('}\r\n')).toBe(true);
    const made = change(
      { op: 'addWorkflow', workflow: { id: 'n', title: 'N', steps: [] } },
      '',
    ).text;
    expect(made.startsWith('{\n  "version": 1,')).toBe(true);
    expect(made.endsWith('}\n')).toBe(true);
  });

  it('gives the same text when nothing changes', () => {
    expect(change({ op: 'moveStep', workflow: 'w', id: 'login', to: -1 }).text).toBe(text);
    expect(change({ op: 'moveStep', workflow: 'w', id: 'check', to: 9 }).text).toBe(text);
  });

  it('moves, adds, copies and deletes steps', () => {
    expect(ids(change({ op: 'moveStep', workflow: 'w', id: 'check', to: -5 }))).toEqual([
      'check',
      'login',
      'cart',
    ]);
    expect(ids(change({ op: 'moveStep', workflow: 'w', id: 'login', to: 9 }))).toEqual([
      'cart',
      'check',
      'login',
    ]);
    const added = change({
      op: 'addStep',
      workflow: 'w',
      at: 1,
      step: { id: 'n', type: 'script', language: 'typescript', script: 'a\nb' },
    });
    expect(ids(added)).toEqual(['login', 'n', 'cart', 'check']);
    expect(added.data.workflows[0]?.steps[1]).toMatchObject({ script: ['a', 'b'] });
    const copied = change({ op: 'copyStep', workflow: 'w', id: 'login' });
    expect(ids(copied)).toEqual(['login', 'login2', 'cart', 'check']);
    expect(copied.data.workflows[0]?.steps[1]).toMatchObject({ color: 'red' });
    expect(ids(change({ op: 'deleteStep', workflow: 'w', id: 'cart' }))).toEqual([
      'login',
      'check',
    ]);
  });

  it('copies, updates and deletes workflows', () => {
    const copied = change({ op: 'copyWorkflow', id: 'w' });
    expect(copied.data.workflows.map((w) => w.id)).toEqual(['w', 'w-2', 'other']);
    expect(copied.data.workflows[1]).toMatchObject({ note: 'keep' });
    const updated = change({
      op: 'updateWorkflow',
      id: 'w',
      change: { id: 'x', description: 'D', hosts: ['https://a.b'] },
    });
    expect(updated.data.workflows[0]).toMatchObject({
      id: 'x',
      description: 'D',
      hosts: ['https://a.b'],
    });
    const cleared = change(
      { op: 'updateWorkflow', id: 'x', change: { description: '', hosts: [] } },
      updated.text,
    );
    expect(Object.keys(cleared.data.workflows[0] ?? {})).toEqual(['title', 'note', 'id', 'steps']);
    expect(change({ op: 'deleteWorkflow', id: 'w' }).data.workflows).toEqual([other]);
  });

  it('renames the placeholders of later request steps and names the scripts', () => {
    const result = change({ op: 'updateStep', workflow: 'w', id: 'login', change: { id: 'auth' } });
    const [first, second] = result.data.workflows;
    expect(first?.steps[0]).toMatchObject({
      id: 'auth',
      request: ['GET /a?x=${steps.login.body}'],
    });
    expect(first?.steps[1]).toMatchObject({
      request: [
        'GET /c',
        'A: ${steps.auth.body.token}',
        'B: $${steps.login.x} ${steps.loginX.y}',
        'C: ${ steps.auth }',
      ],
    });
    expect(first?.steps[2]).toMatchObject({ script: 'ctx.steps["login"]' });
    expect(result.scripts).toEqual(['check']);
    expect(second).toEqual(other);
  });

  it('refuses what would break the file', () => {
    expect(
      refused({ op: 'updateStep', workflow: 'w', id: 'login', change: { id: 'cart' } }),
    ).toContain('cart');
    expect(refused({ op: 'updateWorkflow', id: 'w', change: { id: 'other' } })).toContain('other');
    expect(refused({ op: 'updateWorkflow', id: 'w', change: { title: '' } })).toContain('title');
    expect(refused({ op: 'addWorkflow', workflow: { id: 'w', title: 'T', steps: [] } })).toContain(
      'twice',
    );
    expect(refused({ op: 'deleteStep', workflow: 'w', id: 'no' })).toContain('no');
    expect(refused({ op: 'deleteWorkflow', id: 'no' })).toContain('no');
    expect(changeWorkflows('{', { op: 'deleteWorkflow', id: 'w' }).ok).toBe(false);
  });
});

describe('changeWorkflows: special cases', () => {
  const special = `{"version":1,"__proto__":{"a":1},"constructor":2,"workflows":[{"id":"w","title":"W","__proto__":{"b":1},"constructor":3,"fields":[{"name":"f","type":"text","mine":1}],"steps":[{"id":"a","type":"request","request":["GET /a"],"__proto__":{"c":1},"constructor":4}]}]}`;
  const count = (value: string, part: string) => value.replace(/\s/g, '').split(part).length - 1;

  it.each<[string, WorkflowOperation, number]>([
    ['change', { op: 'updateStep', workflow: 'w', id: 'a', change: { title: 'T' } }, 1],
    ['rename', { op: 'updateStep', workflow: 'w', id: 'a', change: { id: 'b' } }, 1],
    ['step copy', { op: 'copyStep', workflow: 'w', id: 'a' }, 2],
    ['workflow copy', { op: 'copyWorkflow', id: 'w' }, 2],
  ])('keeps the keys __proto__ and constructor after a %s', (name, operation, steps) => {
    const after = change(operation, special).text;
    const workflows = name === 'workflow copy' ? 2 : 1;
    expect(count(after, '"__proto__":{"a":1}')).toBe(1);
    expect(count(after, '"constructor":2')).toBe(1);
    expect(count(after, '"__proto__":{"b":1}')).toBe(workflows);
    expect(count(after, '"constructor":3')).toBe(workflows);
    expect(count(after, '"__proto__":{"c":1}')).toBe(steps);
    expect(count(after, '"constructor":4')).toBe(steps);
  });

  it('keeps unknown fields inside of an entry of fields', () => {
    const after = change({ op: 'updateWorkflow', id: 'w', change: { title: 'T' } }, special).text;
    expect(count(after, '"mine":1')).toBe(1);
  });

  it('names only the scripts of later steps after a rename', () => {
    const script = (id: string) => ({
      id,
      type: 'script',
      language: 'python',
      script: 'ctx.steps["old"]; old',
    });
    const before = JSON.stringify({
      version: 1,
      workflows: [
        { id: 'w', title: 'W', steps: [script('before'), script('old'), script('after')] },
      ],
    });
    const result = change(
      { op: 'updateStep', workflow: 'w', id: 'old', change: { id: 'new' } },
      before,
    );
    expect(result.scripts).toEqual(['after']);
  });

  it('refuses a new workflow without steps', () => {
    const workflow = { id: 'n', title: 'N' } as Workflow;
    expect(refused({ op: 'addWorkflow', workflow })).toContain('steps');
  });
});

describe('freeId and newFileText', () => {
  it('makes ids from names', () => {
    expect(freeId('Buy a product', [], 'workflow')).toBe('buy-a-product');
    expect(freeId('Prüfe: Über!', ['prufe-uber'], 'workflow')).toBe('prufe-uber-2');
    expect(freeId('Check total', [], 'step')).toBe('checkTotal');
    expect(freeId('checkTotal', ['checkTotal', 'checkTotal2'], 'step')).toBe('checkTotal3');
    expect(freeId('1 item', [], 'step')).toBe('step1Item');
    expect(freeId('!', [], 'step')).toBe('step');
    expect(freeId('', [], 'workflow')).toBe('workflow');
  });

  it('makes the text of a new file', () => {
    expect(newFileText()).toBe('{\n  "version": 1,\n  "workflows": []\n}\n');
    expect(readWorkflows(newFileText('a.yaml'))).toMatchObject({
      ok: true,
      file: { openapi: 'a.yaml' },
    });
  });
});
