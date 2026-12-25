// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { createHandover, handoverFileName, parseHandoverFile } from '../src/handovers/format';
import { closeRecord, openRecord } from '../src/progress/model';

const DATE = new Date(2026, 11, 25, 17, 58);
const name = (title: string, attempt = 1): string => handoverFileName(title, DATE, attempt);

const record = closeRecord(
  openRecord(
    {
      title: 'Checkout redesign',
      url: 'https://a.b/1',
      tasks: [
        { id: 'T1', title: 'One', status: 'done', note: 'N' },
        { id: 'T2', title: 'Two', status: 'failed', url: 'https://a.b/2' },
      ],
    },
    {
      id: '5f0c2a9e-3b1d-4c7e-9a42-1f6d8e0b7c31',
      environment: { uri: 'file:///secret/env', name: 'env' },
      agent: 'claude',
    },
    Date.UTC(2026, 11, 25, 16, 20),
  ),
  'done',
  undefined,
  Date.UTC(2026, 11, 25, 16, 58),
).record;

const input = {
  summary: '# Done\n\n- a',
  openPoints: ['Set the key.'],
  nextSteps: ['Add more.'],
  decisions: [{ text: 'A', why: 'B' }, { text: 'C' }],
  files: [{ path: '/workspace/a.ts', change: 'added' as const, note: 'N' }],
  checks: [{ name: 'npm test', result: 'done' as const }],
};

describe('handoverFileName', () => {
  it('has the local time and the title', () => {
    expect(name('Checkout redesign')).toBe('2026-12-25-1758-checkout-redesign.ai-handover');
    expect(name('Checkout redesign', 2)).toBe('2026-12-25-1758-checkout-redesign-2.ai-handover');
  });

  it.each([
    ['???', 'handover'],
    ['日本', '日本'],
    ['../a:b', 'a-b'],
    ['CON', 'con'],
    ['Größe & Maß', 'größe-maß'],
  ])('makes a safe name from %s', (title, slug) => {
    expect(name(title)).toBe(`2026-12-25-1758-${slug}.ai-handover`);
  });

  it('is not too long', () => {
    expect(name('x'.repeat(100))).toBe(`2026-12-25-1758-${'x'.repeat(60)}.ai-handover`);
    expect(name('a'.repeat(59) + ' b')).toBe(`2026-12-25-1758-${'a'.repeat(59)}.ai-handover`);
  });
});

describe('handover file', () => {
  const file = createHandover(record, input, 'Claude Code');

  it('has all data and no path of the host', () => {
    expect(file).toEqual({
      formatVersion: 1,
      title: 'Checkout redesign',
      url: 'https://a.b/1',
      agent: 'Claude Code',
      result: 'done',
      openedAt: '2026-12-25T16:20:00.000Z',
      closedAt: '2026-12-25T16:58:00.000Z',
      ...input,
      tasks: [
        { id: 'T1', title: 'One', status: 'done', note: 'N' },
        { id: 'T2', title: 'Two', status: 'failed', url: 'https://a.b/2' },
      ],
    });
    expect(JSON.stringify(file)).not.toContain('secret');
  });

  it('is read again, and unknown fields are ignored', () => {
    expect(parseHandoverFile(JSON.stringify(file))).toEqual({ ok: true, value: file });
    expect(parseHandoverFile(JSON.stringify({ ...file, extra: 1 }))).toEqual({
      ok: true,
      value: file,
    });
  });

  it('can be a small file that was written by hand', () => {
    const small = {
      formatVersion: 1,
      title: 'T',
      result: 'done',
      openedAt: file.openedAt,
      closedAt: file.closedAt,
      summary: 'S',
      tasks: [{ id: '1', title: 'One', status: 'done' }],
    };
    expect(parseHandoverFile(JSON.stringify(small))).toMatchObject({
      ok: true,
      value: { summary: 'S', openPoints: [], files: [] },
    });
  });

  it('says when the file is newer', () => {
    expect(parseHandoverFile(JSON.stringify({ formatVersion: 2 }))).toEqual({
      ok: false,
      reason: 'newer',
    });
  });

  it.each([
    ['no JSON', '{'],
    ['empty', ''],
    ['a list', '[]'],
    ['no version', '{}'],
    ['no summary', JSON.stringify({ ...file, summary: undefined })],
    ['a wrong list', JSON.stringify({ ...file, files: {} })],
    ['a wrong time', JSON.stringify({ ...file, closedAt: 'x' })],
    ['a wrong result', JSON.stringify({ ...file, result: 'x' })],
    ['a script URL', JSON.stringify({ ...file, url: 'javascript:alert(1)' })],
    ['a wrong agent', JSON.stringify({ ...file, agent: 1 })],
  ])('says when the file is broken: %s', (_name, text) => {
    expect(parseHandoverFile(text)).toEqual({ ok: false, reason: 'broken' });
  });
});
