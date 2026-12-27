// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { entryMessage, isBodyReplaced, startOfBody } from '../src/api/entryView';
import { problemText, sendErrorText } from '../src/api/texts';
import { type ApiResponse, MAX_SHOWN_BYTES, type SendErrorId } from '../src/api/types';

const l10n = {
  t: (text: string, ...args: string[]) =>
    text.replace(/\{(\d+)\}/g, (_all, index: string) => args[Number(index)] ?? ''),
};
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const responseOf = (body: Uint8Array): ApiResponse => ({
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [['Content-Type', 'text/plain; charset=utf-8']],
  body,
  durationMs: 3,
  url: 'https://a.test/',
  redirects: 0,
});
const ENTRY = { id: 'i', at: 1, method: 'GET', url: 'https://a.test/', text: 'GET /', values: {} };

describe('entryMessage', () => {
  it('has line, request, head and body', () => {
    expect(entryMessage(l10n, { ...ENTRY, response: responseOf(bytes('hi')) })).toEqual({
      type: 'entry',
      line: { id: 'i', at: 1, method: 'GET', url: ENTRY.url, status: 200, durationMs: 3, size: 2 },
      request: 'GET /',
      head: 'HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8',
      body: { kind: 'text', pretty: 'hi', raw: 'hi', cut: false, size: 2 },
      bodyEnding: '.txt',
    });
  });

  it('says what to do for an error', () => {
    const error = { id: 'certificate' as const, message: 'a.test:443: self-signed' };
    const message = entryMessage(l10n, { ...ENTRY, error });
    expect(message).toMatchObject({ head: '', line: { error, size: 0 } });
    expect(message.body).toBeUndefined();
    expect(message.error).toMatch(/certificate store of the system[^]*a\.test:443: self-signed$/);
  });
});

describe('startOfBody', () => {
  const hidden = [{ placeholder: '${k:secret}', value: 'SECRETVALUE' }];

  it('hides the values and shows no part of one at the cut', () => {
    // Every place of the cut falls into a value or beside it.
    for (let shift = 0; shift < 13; shift++) {
      const body = bytes('-'.repeat(shift) + 'SECRETVALUE,'.repeat(150_000));
      const start = startOfBody(responseOf(body), hidden);
      expect(start).toMatchObject({ cut: true, size: body.length });
      expect(start?.raw).toMatch(/^-*(?:\$\{k:secret\},)*[${k:secrt},]*$/);
      expect(start?.raw).not.toMatch(/[A-Z]/);
      expect(start?.raw.length).toBeGreaterThan(500_000);
      expect(start?.raw.length).toBeLessThanOrEqual(MAX_SHOWN_BYTES);
    }
  });

  it('gives a short body completely', () => {
    expect(startOfBody(responseOf(bytes('a SECRETVALUE ü')), hidden)).toMatchObject({
      raw: 'a ${k:secret} ü',
      cut: false,
    });
  });

  it('knows a body that was replaced', () => {
    expect(isBodyReplaced(responseOf(bytes('***')))).toBe(true);
    expect(isBodyReplaced(responseOf(bytes('****')))).toBe(false);
  });
});

describe('texts', () => {
  it('has one for each id', () => {
    const errors: SendErrorId[] = [
      'cancelled',
      'timeout',
      'tooBig',
      'tooManyRedirects',
      'network',
      'certificate',
      'broken',
      'forbiddenHost',
    ];
    const problems = [
      'noAddress',
      'badMethod',
      'badHeader',
      'badAddress',
      'lineBreak',
      'template',
      'dotSegment',
      'backslash',
      'secondContentType',
    ] as const;
    const texts = [
      ...errors.map((id) => sendErrorText(l10n, id)),
      ...problems.map((id) => problemText(l10n, { line: 1, id, text: '${a}' })),
    ];
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts.every((text) => text !== '')).toBe(true);
  });
});
