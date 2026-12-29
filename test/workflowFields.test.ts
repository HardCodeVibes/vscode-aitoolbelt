// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readWorkflows } from '../src/workflows/format';
import { summaryOf } from '../src/workflows/summary';
import type { Workflow, WorkflowField, WorkflowStep } from '../src/workflows/types';
import { fieldsOfWorkflow } from '../src/workflows/workflowFields';

function workflowOf(requests: string[], fields?: WorkflowField[]): Workflow {
  const steps = requests.map((request, index): WorkflowStep => ({
    id: 's' + String(index + 1),
    type: 'request',
    request,
  }));
  return { id: 'w', title: 'W', steps, ...(fields ? { fields } : {}) };
}

const problemsOf = (requests: string[], fields?: WorkflowField[], server?: string) =>
  fieldsOfWorkflow(workflowOf(requests, fields), server).problems;

describe('the fields of a workflow', () => {
  it('has the names of "fields" and of all request steps once', () => {
    const { fields, details, problems } = fieldsOfWorkflow(
      workflowOf(
        [
          'GET https://a.b/${id}?w=${WORKSPACE_NAME}\nA: ${steps.x.body} $${no}',
          "POST https://a.b/${id}\nA: ${API_KEY:dotenv}\n\n${data:file:'./a.json'} ${user}",
        ],
        [
          { name: 'user', type: 'text', description: 'Name', default: 'tester' },
          { name: 'password', type: 'secret' },
        ],
      ),
      undefined,
    );
    expect(problems).toEqual([]);
    expect(fields).toEqual([
      { name: 'user', type: 'text' },
      { name: 'password', type: 'secret' },
      { name: 'id', type: 'text' },
      { name: 'API_KEY', type: 'dotenv' },
      { name: 'data', type: 'file', argument: './a.json' },
    ]);
    expect([...details]).toEqual([['user', { description: 'Name', default: 'tester' }]]);
  });

  it('takes the argument of a step for a name of "fields"', () => {
    const workflow = workflowOf(
      ["GET https://a.b\n\n${f:file:'./a'}"],
      [{ name: 'f', type: 'file' }],
    );
    expect(fieldsOfWorkflow(workflow, undefined)).toMatchObject({
      fields: [{ name: 'f', type: 'file', argument: './a' }],
      problems: [],
    });
  });

  it('has the placeholders of the server only when the workflow uses it', () => {
    const server = '${BASE:dotenv}/v1';
    const namesOf = (workflow: Workflow) =>
      fieldsOfWorkflow(workflow, server).fields.map(({ name }) => name);
    expect(namesOf(workflowOf(['GET /x']))).toEqual(['BASE']);
    expect(namesOf(workflowOf(['GET https://a.b/x']))).toEqual([]);
    const script = "export const execute = (ctx) => ctx.request('GET', '/x');";
    const steps: WorkflowStep[] = [{ id: 'a', type: 'script', language: 'typescript', script }];
    expect(namesOf({ id: 'w', title: 'W', steps })).toEqual(['BASE']);
  });

  it('refuses two types for one name, with step and line', () => {
    const message = 'The name "x" is already used with another type or argument.';
    expect(problemsOf(['GET https://a.b/${x}', 'GET https://a.b\nA: 1\nB: ${x:secret}'])).toEqual([
      { step: 's2', line: 3, message },
    ]);
    expect(problemsOf(['GET https://a.b/${x}'], [{ name: 'x', type: 'secret' }])).toEqual([
      { step: 's1', line: 1, message },
    ]);
  });

  it.each(['script', 'path'])('refuses the type %s', (type) => {
    const { fields, problems } = fieldsOfWorkflow(
      workflowOf(['GET https://a.b\n\n${x:' + type + '}']),
      undefined,
    );
    expect(fields).toEqual([]);
    expect(problems).toEqual([
      { step: 's1', line: 3, message: 'The type "' + type + '" does not work in workflows.' },
    ]);
  });

  it('refuses names of steps as a field, with another type and in the server', () => {
    const message = '"steps.a.b" is the value of a step. It cannot be a field or have a type.';
    expect(problemsOf([], [{ name: 'steps.a.b', type: 'text' }])).toEqual([{ message }]);
    expect(problemsOf(['GET https://a.b\nA: ${steps.a.b:secret}'])).toEqual([
      { step: 's1', line: 2, message },
    ]);
    expect(problemsOf(['GET /x'], [], 'https://a.b/${steps.a.b}')).toEqual([
      { message: 'The server cannot use "steps.a.b", the value of a step.' },
    ]);
  });

  it('refuses an empty part in the name of a value', () => {
    const messageOf = (name: string) =>
      '"' + name + '" has an empty part. Write it like "steps.login.body.token".';
    expect(problemsOf(['GET https://a.b/${steps.}\nA: ${steps.a.}\nB: ${steps.a..b}'])).toEqual([
      { step: 's1', line: 1, message: messageOf('steps.') },
      { step: 's1', line: 2, message: messageOf('steps.a.') },
      { step: 's1', line: 3, message: messageOf('steps.a..b') },
    ]);
  });

  it('names a broken placeholder', () => {
    expect(problemsOf(['GET https://a.b\nA: ${x'])).toEqual([
      { step: 's1', line: 2, message: 'The placeholder is not closed. Add "}".' },
    ]);
  });
});

describe('what a workflow does', () => {
  it('sums up the fixture', async () => {
    const path = join(__dirname, 'fixtures', 'api', 'shop-3.1.http-workflows');
    const read = readWorkflows(await readFile(path, 'utf8'));
    const workflow = read.ok ? read.file.workflows[0] : undefined;
    expect(workflow && summaryOf(workflow, 'https://api.shop.example/v2')).toEqual({
      hosts: ['https://api.shop.example'],
      open: [],
      changing: [{ method: 'POST', count: 2 }],
      secrets: ['password'],
      environment: [],
      files: [],
      scripts: [
        { language: 'typescript', count: 1 },
        { language: 'python', count: 1 },
      ],
    });
  });

  it('names environment, files and all methods that change data', () => {
    const summary = summaryOf(
      workflowOf([
        'GET https://a.b',
        'delete https://a.b/${A:env}',
        "PUT https://a.b/${B:dotenv}\n\n${f:file:'./data.json'}${g:file}",
        'QUERY https://a.b',
        'DELETE https://a.b',
      ]),
      undefined,
    );
    expect(summary).toEqual({
      hosts: ['https://a.b'],
      open: [],
      changing: [
        { method: 'DELETE', count: 2 },
        { method: 'PUT', count: 1 },
      ],
      secrets: [],
      environment: ['A', 'B'],
      files: [{ name: 'f', path: './data.json' }, { name: 'g' }],
      scripts: [],
    });
  });

  it('names the path of a file that is only in "fields"', () => {
    const { files } = summaryOf(
      workflowOf(
        ["GET https://a.b\n\n${b:file:'./b.json'}"],
        [
          { name: 'a', type: 'file', default: '../../.env' },
          { name: 'b', type: 'file', default: './other.json' },
          { name: 'c', type: 'file' },
        ],
      ),
      undefined,
    );
    expect(files).toEqual([
      { name: 'a', path: '../../.env' },
      { name: 'b', path: './b.json' },
      { name: 'c' },
    ]);
  });

  it('names the steps whose host is not known', () => {
    const workflow = workflowOf(['GET https://a.b', 'GET ${steps.s1.body.next}']);
    expect(summaryOf(workflow, undefined)).toMatchObject({ hosts: ['https://a.b'], open: ['s2'] });
  });
});

describe('upload in a workflow', () => {
  it('is a field with its path', () => {
    const workflow = workflowOf(["POST https://a.b\n\n${photo:upload:'./a.png'}"]);
    const { fields, problems } = fieldsOfWorkflow(workflow, undefined);
    expect(problems).toEqual([]);
    expect(fields).toEqual([{ name: 'photo', type: 'upload', argument: './a.png' }]);
    expect(summaryOf(workflow, undefined).files).toEqual([{ name: 'photo', path: './a.png' }]);
  });

  it('has the path of "fields"', () => {
    const workflow = workflowOf(
      ['POST https://a.b\n\n${p:upload}'],
      [{ name: 'p', type: 'upload', default: './a.png' }],
    );
    expect(fieldsOfWorkflow(workflow, undefined).problems).toEqual([]);
    expect(summaryOf(workflow, undefined).files).toEqual([{ name: 'p', path: './a.png' }]);
  });
});
