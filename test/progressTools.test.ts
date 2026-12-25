// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { isHttpUrl } from '../src/bridge/checks';
import { BRIDGE_TOOLS } from '../src/bridge/tools';
import { parseCloseArgs, parseGetArgs, parseOpenArgs, parseUpdateArgs } from '../src/progress/args';
import {
  CLOSE_PROGRESS_TOOL,
  GET_PROGRESS_TOOL,
  OPEN_PROGRESS_TOOL,
  UPDATE_PROGRESS_TOOL,
} from '../src/progress/tools';
import type { ToolProperty } from '../src/bridge/protocol';

const TOOLS = [OPEN_PROGRESS_TOOL, UPDATE_PROGRESS_TOOL, CLOSE_PROGRESS_TOOL, GET_PROGRESS_TOOL];
const ID = '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31';
const RTL = String.fromCodePoint(0x202e);
const NUL = String.fromCodePoint(0);
const task = { id: '1', title: 'T' };

const errorOf = (parsed: { ok: boolean; error?: string }): string => parsed.error ?? '';
const openError = (args: unknown): string => errorOf(parseOpenArgs(args));
const closeError = (handover: unknown): string =>
  errorOf(parseCloseArgs({ id: ID, result: 'done', handover }));

function allProperties(properties: Record<string, ToolProperty>): ToolProperty[] {
  return Object.values(properties).flatMap((property) => [
    property,
    ...allProperties(property.properties ?? {}),
    ...allProperties(property.items ? { items: property.items } : {}),
  ]);
}

describe('progress tools', () => {
  it('are offered with an example and full descriptions', () => {
    for (const tool of TOOLS) {
      expect(BRIDGE_TOOLS).toContain(tool);
      expect(tool.name).toMatch(/^vscode_\w+_progress$/);
      expect(tool.description).toContain('Example:');
      for (const property of allProperties(tool.inputSchema.properties)) {
        expect(property.description.length).toBeGreaterThan(20);
      }
    }
  });

  it('tell the agent when to use them and when to stop', () => {
    for (const { description } of [OPEN_PROGRESS_TOOL, UPDATE_PROGRESS_TOOL]) {
      expect(description).toContain('3 or more steps');
      expect(description).toContain('only when the status of a task changes');
      expect(description).toContain('"waiting" before you ask the user');
    }
    expect(GET_PROGRESS_TOOL.description).toContain('Do not call this tool in a loop');
    expect(GET_PROGRESS_TOOL.description).toContain(
      'Change only a progress that you opened, or that belongs to the work you continue',
    );
  });
});

describe('isHttpUrl', () => {
  it.each(['https://a.b/c', 'http://localhost:3000'])('accepts %s', (url) => {
    expect(isHttpUrl(url)).toBe(true);
  });
  it.each([
    'javascript:alert(1)',
    'file:///a',
    'vscode://x',
    '//a.b',
    'https://user:pw@a.b',
    // VS Code and browsers read this host in different ways.
    'https://github.com\\@evil.example/login',
    'https://a.b\\c',
    'https://a.b/\nc',
    ' https://a.b',
    '',
    'https://a.b/' + 'x'.repeat(2000),
  ])('refuses %j', (url) => {
    expect(isHttpUrl(url)).toBe(false);
  });
});

describe('parseOpenArgs', () => {
  it('uses "queued" as the default status', () => {
    expect(parseOpenArgs({ title: 'A', tasks: [task] })).toEqual({
      ok: true,
      value: { title: 'A', tasks: [{ ...task, status: 'queued' }] },
    });
  });

  it('accepts the maximum of every limit and refuses more', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: String(i), title: 'T' }));
    const cases: [(size: number) => unknown, number][] = [
      [(n) => ({ title: 'x'.repeat(n), tasks: [task] }), 100],
      [(n) => ({ title: 'A', tasks: many(n) }), 100],
      [(n) => ({ title: 'A', tasks: [{ ...task, id: 'x'.repeat(n) }] }), 50],
      [(n) => ({ title: 'A', tasks: [{ ...task, title: 'x'.repeat(n) }] }), 200],
      [(n) => ({ title: 'A', tasks: [{ ...task, note: 'x'.repeat(n) }] }), 300],
    ];
    for (const [make, max] of cases) {
      expect(openError(make(max))).toBe('');
      expect(openError(make(max + 1))).not.toBe('');
    }
    expect(openError({ title: 'A', tasks: [] })).toContain('tasks');
    expect(openError({ title: ' ', tasks: [task] })).toContain('title');
  });

  it.each([
    ['a line break in a title', { title: 'a\nb' }, 'tasks[1].title'],
    ['an invisible character', { title: 'a' + RTL }, 'tasks[1].title'],
    ['a line break in a note', { note: 'a\nb' }, 'tasks[1].note'],
    ['an unknown status', { status: 'paused' }, 'tasks[1].status'],
    ['a status of the prototype', { status: 'constructor' }, 'tasks[1].status'],
    ['a script URL', { url: 'javascript:alert(1)' }, 'tasks[1].url'],
    ['an unknown field', { color: 'red' }, 'tasks[1]'],
    ['the same id twice', { id: '1' }, 'tasks[1].id'],
  ])('refuses %s and names the field', (_name, change, field) => {
    const error = openError({ title: 'A', tasks: [task, { id: '2', title: 'U', ...change }] });
    expect(error).toContain(field);
  });

  it('refuses wrong calls', () => {
    for (const args of [undefined, null, [], 'x', { title: 'A' }, { tasks: [task] }]) {
      expect(openError(args)).not.toBe('');
    }
    expect(openError({ title: 'A', tasks: [task], extra: 1 })).toContain('extra');
    expect(parseGetArgs({}).ok).toBe(true);
    expect(parseGetArgs({ id: 1 }).ok).toBe(false);
  });
});

describe('parseUpdateArgs', () => {
  it('needs a change', () => {
    expect(errorOf(parseUpdateArgs({ id: ID }))).toContain('nothing to change');
    expect(errorOf(parseUpdateArgs({ tasks: [task] }))).toContain('id');
  });

  it('keeps empty texts, because they remove the value', () => {
    expect(parseUpdateArgs({ id: ID, url: '', tasks: [{ id: '1', note: '', url: '' }] })).toEqual({
      ok: true,
      value: { id: ID, url: '', tasks: [{ id: '1', note: '', url: '' }], removeTaskIds: [] },
    });
  });

  it('refuses a task that is changed twice, or changed and removed', () => {
    const patch = { id: '1', status: 'done' };
    expect(errorOf(parseUpdateArgs({ id: ID, tasks: [patch, patch] }))).toContain('twice');
    expect(errorOf(parseUpdateArgs({ id: ID, tasks: [patch], removeTaskIds: ['1'] }))).toContain(
      'removeTaskIds',
    );
  });
});

describe('parseCloseArgs', () => {
  it('fills missing lists and keeps Markdown with several lines', () => {
    const summary = '# A\n\n- b';
    expect(parseCloseArgs({ id: ID, result: 'done', handover: { summary } })).toEqual({
      ok: true,
      value: {
        id: ID,
        result: 'done',
        handover: { summary, openPoints: [], nextSteps: [], decisions: [], files: [], checks: [] },
      },
    });
    expect(parseCloseArgs({ id: ID, result: 'failed' })).toEqual({
      ok: true,
      value: { id: ID, result: 'failed' },
    });
  });

  it('needs a result', () => {
    expect(errorOf(parseCloseArgs({ id: ID }))).toContain('result');
    expect(errorOf(parseCloseArgs({ id: ID, result: 'skipped' }))).toContain('result');
  });

  it('refuses hidden characters in the summary', () => {
    expect(closeError({ summary: 'a' + NUL })).toContain('handover.summary');
    expect(closeError({ summary: 'a' + RTL })).toContain('handover.summary');
    expect(closeError({ summary: '' })).toContain('handover.summary');
    expect(closeError({})).toContain('handover.summary');
  });

  it('allows only files below /workspace', () => {
    const withPath = (path: string): string =>
      closeError({ summary: 'S', files: [{ path, change: 'added' }] });
    expect(withPath('/workspace/src/a.ts')).toBe('');
    for (const path of ['src/a.ts', '/etc/passwd', '/workspace/../etc']) {
      expect(withPath(path)).toContain('handover.files[0].path');
    }
  });

  it('checks the limits of the lists', () => {
    const list = <T>(size: number, item: T): T[] => Array.from({ length: size }, () => item);
    const cases: [string, unknown, number][] = [
      ['openPoints', 'x', 50],
      ['nextSteps', 'x', 50],
      ['decisions', { text: 'x' }, 50],
      ['checks', { name: 'x', result: 'done' }, 50],
      ['files', { path: '/workspace/a', change: 'changed' }, 200],
    ];
    for (const [name, item, max] of cases) {
      expect(closeError({ summary: 'S', [name]: list(max, item) })).toBe('');
      expect(closeError({ summary: 'S', [name]: list(max + 1, item) })).toContain(name);
    }
    expect(closeError({ summary: 'S', openPoints: ['x'.repeat(500)] })).toBe('');
    expect(closeError({ summary: 'S', openPoints: ['x'.repeat(501)] })).toContain('openPoints[0]');
    expect(closeError({ summary: 'x'.repeat(5000) })).toBe('');
    expect(closeError({ summary: 'x'.repeat(5001) })).toContain('summary');
  });
});
