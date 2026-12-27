// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { hostsOfWorkflow, needsServer } from '../src/workflows/hosts';
import type { Workflow, WorkflowStep } from '../src/workflows/types';

function workflowOf(requests: string[], scripts: string[] = [], hosts?: string[]): Workflow {
  const steps: WorkflowStep[] = [
    ...requests.map((request, index): WorkflowStep => ({
      id: 'r' + String(index),
      type: 'request',
      request,
    })),
    ...scripts.map((script, index): WorkflowStep => ({
      id: 'x' + String(index),
      type: 'script',
      language: 'typescript',
      script,
    })),
  ];
  return { id: 'w', title: 'W', steps, ...(hosts ? { hosts } : {}) };
}

const SERVER = 'https://api.example/v1';

describe('the hosts of a workflow', () => {
  it('has the hosts of the request steps and of the server', () => {
    const requests = ['GET https://a.b/x', 'GET /y', 'GET https://A.b:443', 'GET http://a.b:81/z'];
    expect(hostsOfWorkflow(workflowOf(requests), SERVER)).toEqual({
      hosts: ['https://a.b', 'https://api.example', 'http://a.b:81'],
      open: [],
    });
  });

  it('has only the hosts of "hosts" when they are there', () => {
    const workflow = workflowOf(['GET https://a.b/x', 'GET /y'], [], ['https://C.d:443/']);
    expect(hostsOfWorkflow(workflow, SERVER)).toEqual({ hosts: ['https://c.d'], open: [] });
    expect(hostsOfWorkflow(workflowOf(['GET /y'], [], []), SERVER).hosts).toEqual([]);
  });

  it.each([
    ['ctx.request("GET", "/x")', true],
    ["const path = ctx.steps.a.body.next;\nctx.request('GET', path)", true],
    ["const { request } = ctx;\nrequest('GET', path)", true],
    ["ctx.request('GET', 'https://a.b/x')", true],
    ["// ctx.request('GET', '/x')", false],
    ['return { a: 1 };', false],
  ])('has the server for the script %j: %s', (script, isUsed) => {
    const { hosts } = hostsOfWorkflow(workflowOf([], [script]), SERVER);
    expect(hosts).toEqual(isUsed ? ['https://api.example'] : []);
  });

  it('has no server that the workflow does not use', () => {
    expect(hostsOfWorkflow(workflowOf(['GET https://a.b/x']), SERVER).hosts).toEqual([
      'https://a.b',
    ]);
  });

  it.each([
    '${baseUrl}/x',
    '${steps.a.body.url}',
    'https://${name}.example/x',
    'https://api.example${steps.a.body.x}/y',
    'https://api.example:${port}/y',
    'https://user@${host}/y',
    '${scheme}://a.b/x',
  ])('names a step with the host of a placeholder: %s', (address) => {
    expect(hostsOfWorkflow(workflowOf(['GET ' + address]), undefined)).toEqual({
      hosts: [],
      open: ['r0'],
    });
  });

  it('knows the host when a placeholder is in another part', () => {
    const addresses = [
      'https://a.b/${steps.a.body.id}?q=${q}#${h}',
      'https://${user}:${password:secret}@c.d/x',
    ];
    const workflow = workflowOf(addresses.map((address) => 'GET ' + address));
    expect(hostsOfWorkflow(workflow, undefined)).toEqual({
      hosts: ['https://a.b', 'https://c.d'],
      open: [],
    });
  });

  it('names a step when the host of the server is a placeholder', () => {
    expect(hostsOfWorkflow(workflowOf(['GET /x']), '${BASE:dotenv}/v1')).toEqual({
      hosts: [],
      open: ['r0'],
    });
  });

  it('has no host for an address that is broken or has no server', () => {
    expect(hostsOfWorkflow(workflowOf(['GET /x', 'GET', 'GET x y']), undefined)).toEqual({
      hosts: [],
      open: [],
    });
  });
});

describe('a workflow that needs a server', () => {
  it('finds an address with "/" in a request step', () => {
    expect(needsServer(workflowOf(['GET https://a.b/x', 'GET /products']))).toBe(true);
    expect(needsServer(workflowOf(['GET https://a.b/x', 'GET ${base}/x']))).toBe(false);
  });

  it.each([
    "ctx.request('GET', '/x')",
    'await ctx.request("POST", `/x/${id}`)',
    "ctx.request(\n  'GET',\n  '/x',\n)",
    'ctx.request("GET", f"/x/{id}")',
    'ctx.request(method="GET", address="/x")',
  ])('finds it in the script %j', (script) => {
    expect(needsServer(workflowOf([], [script]))).toBe(true);
  });

  it.each([
    "ctx.request('GET', 'https://a.b/x')",
    "text.split('/')",
    "// ctx.request('GET', '/x')",
    "/* ctx.request('GET', '/x') */ return 1;",
    "/**\n * ctx.request('GET', '/x')\n */",
    "return 1; // ctx.request('GET', '/x')",
    "const a = 'it\\'s'; // ctx.request('GET', '/x')",
  ])('finds nothing in the script %j', (script) => {
    expect(needsServer(workflowOf([], [script]))).toBe(false);
  });

  it.each([
    "const a = 'see // and /* here'; ctx.request('GET', '/x')",
    "const a = `\n // `; ctx.request('GET', '/x')",
    "ctx.request('GET', '/x', { headers: { Accept: '*/*' } }) // all",
  ])('keeps the code beside a text or a comment: %j', (script) => {
    expect(needsServer(workflowOf([], [script]))).toBe(true);
  });

  it.each([
    ["  # ctx.request('GET', '/x')", false],
    ["return 1  # ctx.request('GET', '/x')", false],
    ["a = ' # '; await ctx.request('GET', '/x')", true],
    ["a = 7 // 2; await ctx.request('GET', '/x')", true],
    ['a = """\n it\'s # """; await ctx.request(\'GET\', \'/x\')', true],
  ])('reads the Python script %j: %s', (script, isFound) => {
    const steps: WorkflowStep[] = [{ id: 'p', type: 'script', language: 'python', script }];
    expect(needsServer({ id: 'w', title: 'W', steps })).toBe(isFound);
  });

  it('reads a big script fast', () => {
    const start = performance.now();
    needsServer(workflowOf([], ['request('.repeat(25_000), 'request ('.repeat(20_000)]));
    hostsOfWorkflow(workflowOf([], ['request('.repeat(25_000)]), SERVER);
    for (const part of ['/*', '`\\', '"\\', "'", '//', '/* *', '"""', ' #']) {
      needsServer(workflowOf([], [part.repeat(200_000 / part.length)]));
    }
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
