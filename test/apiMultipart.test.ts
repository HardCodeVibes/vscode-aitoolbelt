// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  encodeForm,
  hasFormLines,
  mediaTypeOf,
  newBoundary,
  readFormLines,
  type SentPart,
} from '../src/api/multipart';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('hasFormLines', () => {
  it.each([
    ['multipart/form-data', true],
    ['Multipart/Form-Data; charset=utf-8', true],
    ['multipart/form-data; boundary=x', false],
    ['multipart/form-data; Boundary="x"', false],
    ['multipart/form-data; charset=utf-8 ; boundary = x', false],
    ['multipart/form-datax', false],
    ['multipart/mixed', false],
    ['', false],
  ])('%s has form lines: %s', (type, expected) => {
    expect(hasFormLines(type)).toBe(expected);
  });
});

describe('readFormLines', () => {
  it('reads lines', () => {
    expect(readFormLines('a=b=c&d \n\nmeta={"x":1};type=application/json\nf=${p:upload}')).toEqual({
      lines: [
        { line: 0, name: 'a', value: 'b=c&d ' },
        { line: 2, name: 'meta', value: '{"x":1}', type: 'application/json' },
        { line: 3, name: 'f', value: '${p:upload}' },
      ],
      problems: [],
    });
  });

  it('ignores lines with only spaces and tabs', () => {
    expect(readFormLines('  \na=1\n\t \t\n')).toEqual({
      lines: [{ line: 1, name: 'a', value: '1' }],
      problems: [],
    });
  });

  it('names wrong lines', () => {
    expect(readFormLines('abc\n=x\n${n}=x').problems).toEqual([
      { line: 0, id: 'formLine' },
      { line: 1, id: 'formName' },
      { line: 2, id: 'formName' },
    ]);
  });

  it('refuses a line whose "=" is only inside of a placeholder', () => {
    expect(readFormLines("${a:script:'x=y'}")).toEqual({
      lines: [],
      problems: [{ line: 0, id: 'formName' }],
    });
  });

  it('removes the escape from a name, but not from a value', () => {
    expect(readFormLines('$${a}=$${b}').lines).toEqual([{ line: 0, name: '${a}', value: '$${b}' }]);
  });

  it('reads a type only at the end of a line', () => {
    expect(
      readFormLines('a= x ;type=image/svg+xml  \r\nb=;type=a/b;x\nc=;type=text\nd=1 ').lines,
    ).toEqual([
      { line: 0, name: 'a', value: ' x ', type: 'image/svg+xml' },
      { line: 1, name: 'b', value: ';type=a/b;x' },
      { line: 2, name: 'c', value: ';type=text' },
      { line: 3, name: 'd', value: '1 ' },
    ]);
  });

  it('reads a long body fast', () => {
    const value = ';type=a'.repeat(150_000);
    expect(readFormLines(`a=${value}`).lines).toEqual([{ line: 0, name: 'a', value }]);
  });
});

describe('newBoundary', () => {
  it('is random and starts with the name of the extension', () => {
    const boundary = newBoundary([]);
    expect(boundary).toMatch(/^----AIToolBelt[0-9a-f]{32}$/);
    expect(newBoundary([])).not.toBe(boundary);
  });

  it.each<[string, SentPart]>([
    ['bytes', { name: 'a', bytes: bytesOf('x ----AIToolBelt1 y') }],
    ['name', { name: '----AIToolBelt1', bytes: bytesOf('') }],
    ['file name', { name: 'a', fileName: '----AIToolBelt1', bytes: bytesOf('') }],
  ])('takes another text when the %s of a part has it', (_, part) => {
    const texts = ['1', '2'];
    expect(newBoundary([part], () => texts.shift() ?? '')).toBe('----AIToolBelt2');
  });

  it('searches only in the bytes of the part', () => {
    const bytes = bytesOf('----AIToolBelt1').subarray(1);
    expect(newBoundary([{ name: 'a', bytes }], () => '1')).toBe('----AIToolBelt1');
  });
});

describe('encodeForm', () => {
  it('writes the parts', () => {
    const body = encodeForm(
      [
        { name: 'a "b"\r\n', bytes: bytesOf('1') },
        { name: 'f', fileName: '"x"\n.txt', type: 'text/plain', bytes: bytesOf('hi') },
      ],
      'B',
    );
    expect(new TextDecoder().decode(body)).toBe(
      '--B\r\n' +
        'Content-Disposition: form-data; name="a %22b%22%0D%0A"\r\n' +
        '\r\n' +
        '1\r\n' +
        '--B\r\n' +
        'Content-Disposition: form-data; name="f"; filename="%22x%22%0A.txt"\r\n' +
        'Content-Type: text/plain\r\n' +
        '\r\n' +
        'hi\r\n' +
        '--B--\r\n',
    );
  });

  it('is read by another parser', async () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const body = encodeForm(
      [
        { name: 'tïtle', bytes: bytesOf('a\nb') },
        { name: 'f', fileName: 'ü "1".png', type: 'image/png', bytes: all },
      ],
      // Not a short one: the parser of Node also finds it without "--" in the bytes.
      '----AIToolBelt1',
    );
    const response = new Response(Buffer.from(body), {
      headers: { 'content-type': 'multipart/form-data; boundary=----AIToolBelt1' },
    });
    // Deprecated only for bodies that are not trusted. This one is our own.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const form = await response.formData();
    expect(form.get('tïtle')).toBe('a\nb');
    const file = form.get('f') as File;
    expect(file.name).toBe('ü "1".png');
    expect(file.type).toBe('image/png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(all);
  });
});

describe('mediaTypeOf', () => {
  it.each([
    ['a.PNG', 'image/png'],
    ['a.pdf', 'application/pdf'],
    ['a.json', 'application/json'],
    ['b.tar.JPeG', 'image/jpeg'],
    ['a', 'application/octet-stream'],
    ['png', 'application/octet-stream'],
    ['a.xyz', 'application/octet-stream'],
    ['a.constructor', 'application/octet-stream'],
  ])('%s is %s', (name, type) => {
    expect(mediaTypeOf(name)).toBe(type);
  });
});
