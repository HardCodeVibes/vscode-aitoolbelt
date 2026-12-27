// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { isApiMessage } from '../src/api/protocol';
import { isWorkflowsMessage } from '../src/workflows/protocol';

const ID = '1767000000000-0a1b2c3d-0000-4000-8000-000000000000';
const request = { id: 'load', type: 'request', request: 'GET /products' };
const script = {
  id: 'check',
  type: 'script',
  language: 'python',
  script: 'def execute(ctx): pass',
};
const workflow = { id: 'buy', title: 'Buy', steps: [request, script] };
const apply = (operation: unknown, more: object = {}): unknown => ({
  type: 'apply',
  request: 1,
  operation,
  ...more,
});
/** Like a message of VS Code: "__proto__" is a normal key. */
const parsed = (json: string): unknown => JSON.parse(json);

const GOOD: [string, unknown][] = [
  ['ready', { type: 'ready' }],
  ['openJson', { type: 'openJson' }],
  ['cancel', { type: 'cancel' }],
  ['clearRuns', { type: 'clearRuns' }],
  ['select', { type: 'select', workflow: 'buy' }],
  ['setValue', { type: 'setValue', name: 'user', value: '' }],
  ['useSecret', { type: 'useSecret', name: 'token' }],
  ['choosePath', { type: 'choosePath', name: 'file' }],
  ['run', { type: 'run', workflow: 'buy', allowEmpty: false }],
  ['run to here', { type: 'run', workflow: 'buy', upTo: 'load', allowEmpty: true }],
  ['review', { type: 'review', workflow: 'buy' }],
  ['openRun', { type: 'openRun', id: ID }],
  ['deleteRun', { type: 'deleteRun', id: ID }],
  ['saveRun', { type: 'saveRun', id: ID }],
  ['openResponse', { type: 'openResponse', id: ID, step: 'load' }],
  ['saveResponse', { type: 'saveResponse', id: ID, step: 'load', choice: 'body' }],
  ['addWorkflow', apply({ op: 'addWorkflow', workflow })],
  ['addWorkflow without steps', apply({ op: 'addWorkflow', workflow: { ...workflow, steps: [] } })],
  [
    'addWorkflow with all fields',
    apply({
      op: 'addWorkflow',
      workflow: {
        ...workflow,
        description: 'Text',
        hosts: ['https://a.test'],
        fields: [{ name: 'user', type: 'text', description: 'Who', default: 'me' }],
      },
    }),
  ],
  [
    'updateWorkflow',
    apply({ op: 'updateWorkflow', id: 'buy', change: { title: 'New', hosts: [] } }, { base: 'ab' }),
  ],
  ['copyWorkflow', apply({ op: 'copyWorkflow', id: 'buy' }, { base: 'ab' })],
  ['deleteWorkflow', apply({ op: 'deleteWorkflow', id: 'buy' }, { base: 'ab' })],
  ['addStep', apply({ op: 'addStep', workflow: 'buy', step: script, at: 0 })],
  [
    'updateStep',
    apply({ op: 'updateStep', workflow: 'buy', id: 'load', change: { request: 'GET /' } }),
  ],
  [
    'updateStep that removes fields',
    apply({
      op: 'updateStep',
      workflow: 'buy',
      id: 'load',
      change: { title: '', timeoutMs: null, continueOnError: null, expectStatus: [] },
    }),
  ],
  ['copyStep', apply({ op: 'copyStep', workflow: 'buy', id: 'load' })],
  ['deleteStep', apply({ op: 'deleteStep', workflow: 'buy', id: 'load' })],
  ['moveStep', apply({ op: 'moveStep', workflow: 'buy', id: 'load', to: 1 })],
];

const BIG = 'x'.repeat(200 * 1024 + 1);
const BAD: [string, unknown][] = [
  ['no object', 'ready'],
  ['null', null],
  ['an unknown type', { type: 'other' }],
  ['select without a workflow', { type: 'select' }],
  ['an empty workflow', { type: 'select', workflow: '' }],
  ['a number as value', { type: 'setValue', name: 'user', value: 1 }],
  ['a value that is too long', { type: 'setValue', name: 'user', value: 'x'.repeat(1_000_001) }],
  ['useSecret without a name', { type: 'useSecret', name: '' }],
  ['choosePath without a name', { type: 'choosePath' }],
  ['run without allowEmpty', { type: 'run', workflow: 'buy' }],
  ['run with a wrong upTo', { type: 'run', workflow: 'buy', allowEmpty: false, upTo: 1 }],
  ['review with a wrong workflow', { type: 'review', workflow: 1 }],
  ['an id that is a path', { type: 'openRun', id: '../../x' }],
  ['deleteRun without an id', { type: 'deleteRun' }],
  ['saveRun with an empty id', { type: 'saveRun', id: '' }],
  ['openResponse without a step', { type: 'openResponse', id: ID }],
  ['a wrong choice', { type: 'saveResponse', id: ID, step: 'load', choice: 'x' }],
  [
    'a wrong request number',
    { type: 'apply', request: '1', operation: { op: 'copyWorkflow', id: 'a' } },
  ],
  ['a wrong base', apply({ op: 'copyWorkflow', id: 'buy' }, { base: 1 })],
  ['no operation', apply(undefined)],
  ['an unknown operation', apply({ op: 'clear' })],
  [
    'addWorkflow with a missing list of steps',
    apply({ op: 'addWorkflow', workflow: { id: 'a', title: 'A' } }),
  ],
  ['addWorkflow without a title', apply({ op: 'addWorkflow', workflow: { id: 'a', steps: [] } })],
  [
    'more than 100 steps',
    apply({ op: 'addWorkflow', workflow: { ...workflow, steps: Array(101).fill(request) } }),
  ],
  ['hosts that are no texts', apply({ op: 'updateWorkflow', id: 'buy', change: { hosts: [1] } })],
  [
    'a wrong type of a field',
    apply({ op: 'updateWorkflow', id: 'buy', change: { fields: [{ name: 'a', type: 'script' }] } }),
  ],
  ['updateWorkflow with steps', apply({ op: 'updateWorkflow', id: 'buy', change: { steps: [] } })],
  [
    'a step with a wrong type',
    apply({ op: 'addStep', workflow: 'buy', step: { id: 'a', type: 'x' } }),
  ],
  [
    'a script without a language',
    apply({ op: 'addStep', workflow: 'buy', step: { id: 'a', type: 'script', script: '' } }),
  ],
  [
    'a request that is too long',
    apply({ op: 'addStep', workflow: 'buy', step: { ...request, request: BIG } }),
  ],
  [
    'a changed script that is too long',
    apply({ op: 'updateStep', workflow: 'buy', id: 'check', change: { script: BIG } }),
  ],
  [
    'a wrong status',
    apply({ op: 'updateStep', workflow: 'buy', id: 'load', change: { expectStatus: ['200'] } }),
  ],
  ['a change that is a list', apply({ op: 'updateStep', workflow: 'buy', id: 'load', change: [] })],
  ['a wrong place', apply({ op: 'moveStep', workflow: 'buy', id: 'load', to: 1.5 })],
  ['a negative place', apply({ op: 'addStep', workflow: 'buy', step: request, at: -1 })],
  [
    '__proto__ in a change',
    parsed(
      '{"type":"apply","request":1,"operation":{"op":"updateStep","workflow":"buy","id":"load","change":{"__proto__":{"type":"script"}}}}',
    ),
  ],
  [
    '__proto__ deep in a workflow',
    parsed(
      '{"type":"apply","request":1,"operation":{"op":"addWorkflow","workflow":{"id":"a","title":"A","steps":[{"id":"b","type":"request","request":"","x":[{"__proto__":1}]}]}}}',
    ),
  ],
];

describe('isWorkflowsMessage', () => {
  it.each(GOOD)('accepts %s', (_name, message) => {
    expect(isWorkflowsMessage(message)).toBe(true);
    expect(isApiMessage({ type: 'workflows', message })).toBe(true);
  });

  it.each(BAD)('refuses %s', (_name, message) => {
    expect(isWorkflowsMessage(message)).toBe(false);
    expect(isApiMessage({ type: 'workflows', message })).toBe(false);
  });
});
