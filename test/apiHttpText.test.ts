// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { headText, parseHttpText } from '../src/api/httpText';

const TEXT = 'POST https://a.b/x\nContent-Type: application/json\n\n{"a": 1}';

describe('parseHttpText', () => {
  it('reads the text', () => {
    expect(parseHttpText(TEXT)).toEqual({
      request: {
        method: 'POST',
        address: 'https://a.b/x',
        headers: [{ name: 'Content-Type', value: 'application/json', line: 2 }],
        body: '{"a": 1}',
      },
      problems: [],
    });
  });

  it('reads CRLF, and an "empty" line with spaces, like the clean text', () => {
    expect(parseHttpText(TEXT.replaceAll('\n', '\r\n'))).toEqual(parseHttpText(TEXT));
    expect(parseHttpText(TEXT.replaceAll('\n', '\r'))).toEqual(parseHttpText(TEXT));
    expect(parseHttpText(TEXT.replace('\n\n', '\n \t\n'))).toEqual(parseHttpText(TEXT));
  });

  it.each([
    ['https://a.b', 'GET', 'https://a.b'],
    ['GET https://a.b HTTP/1.1', 'GET', 'https://a.b'],
    ['https://a.b HTTP/2', 'GET', 'https://a.b'],
    ['/x', 'GET', '/x'],
    ['  delete   /x  ', 'DELETE', '/x'],
    ['M-SEARCH /x', 'M-SEARCH', '/x'],
    ['${my base}/x', 'GET', '${my base}/x'],
    ["PUT ${b:env:'a b'}/x y HTTP/1.1", 'PUT', "${b:env:'a b'}/x y"],
  ])('takes GET without a method, and ignores HTTP/1.1 at the end: %s', (text, method, address) => {
    const { request, problems } = parseHttpText(text);
    expect(problems).toEqual([]);
    expect(request).toMatchObject({ method, address });
  });

  it.each([
    ['', 'noAddress', 1],
    ['GET', 'noAddress', 1],
    ['GET HTTP/1.1', 'noAddress', 1],
    ['G@T https://a.b', 'badMethod', 1],
    ['GET https://a.b\nX', 'badHeader', 2],
    ['GET https://a.b\nA: 1\n: x', 'badHeader', 3],
    ['GET https://a.b\nA B: x', 'badHeader', 2],
    ['GET https://a.b\n${x}: y', 'badHeader', 2],
  ])('reports problems with lines: %j', (text, id, line) => {
    expect(parseHttpText(text).problems).toEqual([{ id, line }]);
  });

  it('keeps the body as it is, and ":" in a header value', () => {
    const { request } = parseHttpText('POST /x\nA:  b:c \nB:\n\n\n x: y\n\n');
    expect(request.headers).toEqual([
      { name: 'A', value: 'b:c', line: 2 },
      { name: 'B', value: '', line: 3 },
    ]);
    expect(request.body).toBe('\n x: y\n\n');
  });
});

describe('headText', () => {
  it('has CRLF and ends with the last header', () => {
    expect(
      headText({
        httpVersion: '1.1',
        status: 200,
        statusText: 'OK',
        headers: [
          ['Set-Cookie', 'a=1'],
          ['Set-Cookie', 'b=2'],
        ],
      }),
    ).toBe('HTTP/1.1 200 OK\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2');
  });
});
