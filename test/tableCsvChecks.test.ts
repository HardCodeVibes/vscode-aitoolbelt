// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import {
  canEncode,
  findSettingProblem,
  findWriteProblem,
  hasMixedLineEnds,
  type WriteQuery,
} from '../src/tables/csv/checks';
import { parseCsv } from '../src/tables/csv/parse';

const utf8 = (text: string) => new TextEncoder().encode(text);

const good: WriteQuery = {
  isWritable: true,
  bytes: utf8('a,b\n1,2\n'),
  decodedText: 'a,b\n1,2\n',
  encodedAgain: utf8('a,b\n1,2\n'),
  table: parseCsv('a,b\n1,2\n', ','),
  isDelimiterClear: true,
  trimsWhitespace: false,
  trimsFinalNewlines: false,
  formatterChanges: false,
};

/** A file with these bytes, as VS Code decodes and encodes it. */
function file(bytes: number[], encodedAgain = bytes): Partial<WriteQuery> {
  return { bytes: new Uint8Array(bytes), encodedAgain: new Uint8Array(encodedAgain) };
}

describe('findWriteProblem', () => {
  // Names as titles: Vitest would write all bytes of the 10 MB file into a title, and run out of memory.
  it.each<[string, Partial<WriteQuery>, ReturnType<typeof findWriteProblem>]>([
    ['no rights', { isWritable: false }, { reason: 'place' }],
    ['more than 10 MB', { bytes: new Uint8Array(10 * 1024 * 1024 + 1) }, { reason: 'size' }],
    ['no rows', { table: parseCsv('', ',') }, { reason: 'empty' }],
    ['other bytes', { encodedAgain: new Uint8Array([1]) }, { reason: 'encoding' }],
    ['mixed line ends', { decodedText: 'a,b\r\n1,2\n' }, { reason: 'lineEnds' }],
    ['an unclear delimiter', { isDelimiterClear: false }, { reason: 'delimiter' }],
    ['trimmed spaces', { trimsWhitespace: true }, { reason: 'trimWhitespace' }],
    [
      'trimmed rows',
      { trimsFinalNewlines: true, table: parseCsv('a\n1\n\n', ',') },
      { reason: 'trimFinalNewlines' },
    ],
    ['no rows to trim', { trimsFinalNewlines: true }, undefined],
    ['a formatter', { formatterChanges: true }, { reason: 'formatter' }],
    ['an uneven row', { table: parseCsv('a,b\n1\n', ',') }, { reason: 'uneven', row: 1 }],
    ['an open quote', { table: parseCsv('a,b\n"1,2\n', ',') }, { reason: 'quotes', row: 1 }],
    ['a good file', {}, undefined],
  ])('checks %s', (_, change, problem) => {
    expect(findWriteProblem({ ...good, ...change })).toEqual(problem);
  });

  it('gives the first problem in the order of the reasons', () => {
    const table = parseCsv('a,b\n"1"x\n\n', ',');
    let query: WriteQuery = { ...good, table };
    const reasons: (string | undefined)[] = [];
    const worse: Partial<WriteQuery>[] = [
      {},
      { formatterChanges: true },
      { trimsFinalNewlines: true },
      { trimsWhitespace: true },
      { isDelimiterClear: false },
      { decodedText: 'a\rb' },
      { encodedAgain: new Uint8Array() },
      { table: parseCsv('', ',') },
      { bytes: new Uint8Array(10 * 1024 * 1024 + 1) },
      { isWritable: false },
    ];
    for (const change of worse) {
      query = { ...query, ...change };
      reasons.push(findWriteProblem(query)?.reason);
    }
    expect(reasons).toEqual([
      'quotes',
      'formatter',
      'trimFinalNewlines',
      'trimWhitespace',
      'delimiter',
      'lineEnds',
      'encoding',
      'empty',
      'size',
      'place',
    ]);
  });

  it('allows a file of exactly 10 MB', () => {
    const bytes = new Uint8Array(10 * 1024 * 1024);
    expect(findWriteProblem({ ...good, bytes, encodedAgain: bytes })).toBeUndefined();
  });

  it.each<[string, Partial<WriteQuery>]>([
    ['UTF-8 with BOM', file([0xef, 0xbb, 0xbf, 0x61])],
    ['UTF-16 LE', file([0xff, 0xfe, 0x61, 0x00])],
    ['Windows-1252', file([0xe4, 0x2c, 0x62])],
  ])('allows %s when the bytes come back', (_, change) => {
    expect(findWriteProblem({ ...good, ...change })).toBeUndefined();
  });

  it('refuses broken UTF-8', () => {
    const bytes = new Uint8Array([0x61, 0x2c, 0xff]);
    const decodedText = new TextDecoder().decode(bytes);
    const encodedAgain = utf8(decodedText);
    expect([...encodedAgain]).toEqual([0x61, 0x2c, 0xef, 0xbf, 0xbd]);
    expect(findWriteProblem({ ...good, bytes, decodedText, encodedAgain })).toEqual({
      reason: 'encoding',
    });
  });

  it('refuses a lost byte at the end', () => {
    expect(findWriteProblem({ ...good, ...file([0x61, 0x62], [0x61]) })).toEqual({
      reason: 'encoding',
    });
  });
});

describe('findSettingProblem', () => {
  const both = { trimsWhitespace: true, trimsFinalNewlines: true };

  it.each([
    ['a\n1\n\n', true],
    ['a\r\n1\r\n\r\n', true],
    ['\n', true], // its only row is empty
    ['\r\n', true],
    ['a\n', false],
    ['a\r\n', false],
    ['a\n\nb', false],
    ['a\n""\n', false],
    ['', false],
  ])('final line ends of %j: %s', (text, isProblem) => {
    const problem = isProblem ? { reason: 'trimFinalNewlines' } : undefined;
    expect(findSettingProblem(text, { ...both, trimsWhitespace: false })).toEqual(problem);
    expect(
      findSettingProblem(text, { trimsWhitespace: false, trimsFinalNewlines: false }),
    ).toBeUndefined();
  });

  it('gives trimWhitespace first', () => {
    expect(findSettingProblem('a\n\n', both)).toEqual({ reason: 'trimWhitespace' });
  });
});

describe('hasMixedLineEnds', () => {
  it.each([
    ['', false],
    ['a', false],
    ['a\nb\n', false],
    ['a\r\nb\r\n', false],
    ['\n\n', false],
    ['a\r\nb\n', true],
    ['a\nb\r\n', true],
    ['a\r\n"x\ny"\r\n', true],
    ['a\rb\r', true],
    ['a\n\r', true],
    ['a\r\r\n', true],
  ])('%j gives %s', (text, mixed) => {
    expect(hasMixedLineEnds(text)).toBe(mixed);
  });
});

describe('canEncode', () => {
  /** Like Windows-1252 for this test: a character above U+00FF becomes "?". */
  const encode = (text: string) =>
    Promise.resolve(
      Uint8Array.from(text, (character) => {
        const code = character.charCodeAt(0);
        return code > 0xff ? '?'.charCodeAt(0) : code;
      }),
    );
  const decode = (bytes: Uint8Array) => Promise.resolve(String.fromCharCode(...bytes));

  it.each([
    ['ä', true],
    ['', true],
    ['?', true],
    ['日', false],
    ['a日b', false],
  ])('%j gives %s', async (text, can) => {
    await expect(canEncode(text, encode, decode)).resolves.toBe(can);
  });
});
