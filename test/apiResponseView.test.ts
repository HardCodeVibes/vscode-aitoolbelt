// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { codingsOf, responseText, saveBytes, saveName } from '../src/api/responseView';
import { type ApiResponse, MAX_SHOWN_BYTES } from '../src/api/types';

type Headers = [string, string][];

const bytesOf = (text: string) => new TextEncoder().encode(text);
const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const typed = (type: string): Headers => [['Content-Type', type]];
const view = (type: string, text: string) => responseText(typed(type), bytesOf(text));

const thanks: ApiResponse = {
  httpVersion: '1.1',
  status: 200,
  statusText: 'OK',
  headers: [
    ['Date', 'Sun, 23 Sep 1979 05:09:00 GMT'],
    ['Content-Type', 'text/plain; charset=UTF-8'],
    ['Content-Length', '6'],
  ],
  body: bytesOf('Danke!'),
  durationMs: 1,
  url: 'https://a.b/',
  redirects: 0,
};

describe('responseText', () => {
  it('reads the charset', () => {
    const latin = Uint8Array.from([0x4b, 0xe4, 0x73, 0x65]);
    for (const type of ['text/plain; charset=iso-8859-1', 'text/plain;Charset="ISO-8859-1"']) {
      expect(responseText(typed(type), latin)).toMatchObject({ kind: 'text', raw: 'Käse' });
    }
  });

  // Node.js 24 before 24.14 reads the bytes 0x80 to 0x9f of this charset as control characters.
  it('reads the special characters of windows-1252, also under the name Latin-1', () => {
    const body = Uint8Array.of(0xe4, 0x80, 0x93, 0x81);
    for (const type of [
      'text/plain; charset=windows-1252',
      'text/plain; charset=iso-8859-1',
      'text/plain',
    ]) {
      expect(responseText(typed(type), body).raw).toBe('ä€“\x81');
    }
  });

  it('reads UTF-8 without a charset, else Latin-1, and an unknown charset like none', () => {
    const latin = Uint8Array.from([0x4b, 0xe4, 0x73, 0x65]);
    expect(view('text/plain', 'Käse').raw).toBe('Käse');
    expect(responseText(typed('text/plain'), latin).raw).toBe('Käse');
    expect(view('text/plain; charset=nonsense', 'Käse').raw).toBe('Käse');
  });

  it('reads UTF-16 with a charset or a byte order mark, although it has NUL bytes', () => {
    const wide = Uint8Array.from([0x48, 0, 0x69, 0]);
    expect(responseText(typed('text/plain; charset=utf-16le'), wide)).toMatchObject({
      kind: 'text',
      raw: 'Hi',
    });
    const marked = Uint8Array.from([0xff, 0xfe, ...wide]);
    expect(responseText(typed('text/plain'), marked)).toMatchObject({ kind: 'text', raw: 'Hi' });
  });

  it.each([
    ['application/json', 'json'],
    ['application/problem+json; charset=utf-8', 'json'],
    ['application/xml', 'xml'],
    ['image/svg+xml', 'xml'],
    ['text/html', 'html'],
    ['application/xhtml+xml', 'html'],
    ['text/css', 'text'],
    ['application/yaml', 'text'],
    ['image/png', 'binary'],
    ['IMAGE/PNG', 'binary'],
  ])('knows the kind of %s', (type, kind) => {
    expect(view(type, '1').kind).toBe(kind);
  });

  it('a body with a NUL byte or an image type is binary', () => {
    const binary = { kind: 'binary', raw: '', pretty: '', cut: false };
    expect(view('text/plain', 'a\0b')).toEqual({ ...binary, size: 3 });
    expect(view('image/png', 'abcd')).toEqual({ ...binary, size: 4 });
    expect(responseText([], Uint8Array.from([0x89, 0x50]))).toEqual({ ...binary, size: 2 });
    expect(responseText([], bytesOf('text')).kind).toBe('text');
  });

  it('a body that is still packed is binary', () => {
    const headers: Headers = [...typed('text/plain'), ['Content-Encoding', 'zstd']];
    expect(responseText(headers, bytesOf('abc')).kind).toBe('binary');
  });

  it('says when there is no body', () => {
    expect(view('application/json', '')).toEqual({
      kind: 'empty',
      raw: '',
      pretty: '',
      cut: false,
      size: 0,
    });
  });

  it('formats JSON, but keeps big numbers and broken JSON as they are', () => {
    const text = '{"id":12345678901234567890,"p":1.10,"a":[1, {"b":"x,\\"{y"}],"e":{ },"f":[ ]}';
    expect(view('application/json', text)).toMatchObject({
      raw: text,
      pretty: [
        '{',
        '  "id": 12345678901234567890,',
        '  "p": 1.10,',
        '  "a": [',
        '    1,',
        '    {',
        '      "b": "x,\\"{y"',
        '    }',
        '  ],',
        '  "e": {},',
        '  "f": []',
        '}',
      ].join('\n'),
    });
    for (const broken of ['{"a":', '{"a" 1}', '[1,]', 'no JSON', '"open']) {
      expect(view('application/json', broken)).toMatchObject({ raw: broken, pretty: broken });
    }
  });

  it('cuts the shown text at 1 MB, and not in the middle of a character', () => {
    const exact = 'a'.repeat(MAX_SHOWN_BYTES);
    expect(view('text/plain', exact)).toMatchObject({ raw: exact, cut: false });

    const start = 'a'.repeat(MAX_SHOWN_BYTES - 1);
    const result = view('text/plain', start + '😀 end');
    expect(result.raw === start).toBe(true);
    expect(result).toMatchObject({ kind: 'text', cut: true, size: MAX_SHOWN_BYTES + 7 });
  });

  it('formats the start of long JSON', () => {
    const { pretty, cut } = view('application/json', '[' + '1,'.repeat(MAX_SHOWN_BYTES) + '1]');
    expect(cut).toBe(true);
    expect(pretty.startsWith('[\n  1,\n  1,')).toBe(true);
    expect(pretty.length).toBeLessThanOrEqual(MAX_SHOWN_BYTES);
  });

  it('never joins two tokens of a long text that is no JSON', () => {
    const rest = ', 1'.repeat(MAX_SHOWN_BYTES / 2) + ']';
    for (const start of [
      '[1 2',
      '[true false',
      '["a" "b"',
      '[{} {}',
      '[[1] 2',
      '["a"1',
      '{"a":1}\n{"b":2}',
    ]) {
      const { raw, pretty, cut } = view('application/json', start + rest);
      expect(raw.startsWith(start)).toBe(true);
      expect(pretty === raw).toBe(true);
      expect(cut).toBe(true);
    }
    const lines = '{"a": 1}\n'.repeat(MAX_SHOWN_BYTES / 8);
    expect(view('application/json', lines).pretty.startsWith('{"a": 1}\n{"a": 1}\n')).toBe(true);
  });

  it('limits the spaces of very deep JSON', () => {
    const { pretty, cut } = view('application/json', '['.repeat(MAX_SHOWN_BYTES + 1));
    expect(cut).toBe(true);
    expect(pretty.length).toBeLessThanOrEqual(MAX_SHOWN_BYTES);
    expect(view('application/json', '['.repeat(5000) + ']'.repeat(5000)).cut).toBe(true);
  });
});

describe('codingsOf', () => {
  it('reads all layers in their order, and gives up when one is unknown', () => {
    expect(codingsOf([])).toEqual([]);
    expect(
      codingsOf([
        ['Content-Encoding', 'identity, X-GZIP,'],
        ['content-encoding', 'br'],
      ]),
    ).toEqual(['gzip', 'br']);
    expect(codingsOf([['Content-Encoding', 'gzip, zstd']])).toBeUndefined();
  });
});

describe('saveBytes', () => {
  it('saves the text of the spec', () => {
    const head =
      'HTTP/1.1 200 OK\r\nDate: Sun, 23 Sep 1979 05:09:00 GMT\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Length: 6';
    expect(textOf(saveBytes(thanks, 'all'))).toBe(head + '\r\n\r\nDanke!');
    expect(textOf(saveBytes(thanks, 'headers'))).toBe(head);
    expect(textOf(saveBytes(thanks, 'body'))).toBe('Danke!');
  });

  it('leaves out Content-Encoding and Transfer-Encoding, and writes the real Content-Length', () => {
    const save = (headers: Headers) => textOf(saveBytes({ ...thanks, headers }, 'headers'));
    expect(
      save([
        ['content-encoding', 'gzip'],
        ['content-length', '26'],
        ['X-A', 'ä'],
      ]),
    ).toBe('HTTP/1.1 200 OK\r\ncontent-length: 6\r\nX-A: ä');
    expect(
      save([
        ['Transfer-Encoding', 'chunked'],
        ['X-A', '1'],
      ]),
    ).toBe('HTTP/1.1 200 OK\r\nX-A: 1\r\nContent-Length: 6');
  });

  it('keeps Content-Encoding when the body is still packed', () => {
    const headers: Headers = [['Content-Encoding', 'zstd']];
    expect(textOf(saveBytes({ ...thanks, headers }, 'headers'))).toBe(
      'HTTP/1.1 200 OK\r\nContent-Encoding: zstd\r\nContent-Length: 6',
    );
  });

  it('adds no Content-Length to a 204', () => {
    const empty = { ...thanks, status: 204, statusText: '', headers: [], body: new Uint8Array() };
    expect(textOf(saveBytes(empty, 'all'))).toBe('HTTP/1.1 204 \r\n\r\n');
  });

  it('gives the original bytes, also when they are not UTF-8', () => {
    const body = Uint8Array.from([0x4b, 0xe4, 0, 0xff]);
    expect([...saveBytes({ ...thanks, body }, 'body')]).toEqual([...body]);
    expect([...saveBytes({ ...thanks, body }, 'all')].slice(-4)).toEqual([...body]);
  });
});

describe('saveName', () => {
  it.each([
    ['https://a.b/v1/items?x=1#y', 'all', 'application/json', 'items.http'],
    ['https://a.b/v1/items', 'headers', 'application/json', 'items.http-header'],
    ['https://a.b/v1/items/', 'body', 'application/json; charset=utf-8', 'items.json'],
    ['https://a.b/items', 'body', 'application/problem+json', 'items.json'],
    ['https://a.b/logo.png', 'body', 'image/png', 'logo.png'],
    ['https://a.b/logo.png', 'all', 'image/png', 'logo.http'],
    ['https://a.b/logo.png', 'body', 'text/html', 'logo.html'],
    ['https://a.b/photo.jpeg', 'body', 'image/jpeg', 'photo.jpeg'],
    ['https://a.b/README.md', 'body', 'text/plain', 'README.md'],
    ['https://a.b/v1.0', 'body', 'application/json', 'v1.0.json'],
    ['https://a.b/', 'body', 'text/html', 'response.html'],
    ['https://a.b/x', 'body', 'application/x-unknown', 'x.bin'],
    ['https://a.b/x', 'body', undefined, 'x.bin'],
    ['https://a.b/x.dat', 'body', 'application/octet-stream', 'x.dat'],
    ['https://a.b/K%C3%A4se', 'body', 'text/plain', 'Käse.txt'],
    ['https://a.b/%E4', 'body', 'text/plain', '%E4.txt'],
    ['https://a.b/..%2F..%5Ca%3Ab%00', 'body', 'text/plain', '_.._a_b_.txt'],
    ['https://a.b/CON', 'body', 'text/plain', '_CON.txt'],
    ['https://a.b/com1.json', 'body', 'application/json', '_com1.json'],
    ['https://a.b/COM%C2%B9', 'body', 'text/plain', '_COM¹.txt'],
    ['https://a.b/com%C2%B2.a', 'all', undefined, '_com².a.http'],
    ['https://a.b/LPT%C2%B3', 'body', 'text/plain', '_LPT³.txt'],
    ['https://a.b/CON%20.txt', 'body', 'text/plain', '_CON .txt'],
    ['https://a.b/conin$', 'body', 'text/plain', '_conin$.txt'],
    ['https://a.b/CONOUT$', 'headers', undefined, '_CONOUT$.http-header'],
    ['https://a.b/console', 'body', 'text/plain', 'console.txt'],
    ['https://a.b/com10', 'body', 'text/plain', 'com10.txt'],
    ['https://a.b/a%20.%20', 'body', 'text/plain', 'a.txt'],
    ['no address', 'body', 'text/plain', 'response.txt'],
  ] as const)('names files: %s, %s, %s', (url, choice, type, name) => {
    expect(saveName(url, choice, type)).toBe(name);
  });

  it('limits the length', () => {
    const name = saveName('https://a.b/' + 'x'.repeat(5000), 'body', 'text/plain');
    expect(name).toBe('x'.repeat(100) + '.txt');
    // 4 bytes for each character: the whole name has at most 200 bytes.
    const wide = saveName('https://a.b/' + '😀'.repeat(90), 'body', 'text/plain');
    expect(wide).toBe('😀'.repeat(48) + '.txt');
  });
});
