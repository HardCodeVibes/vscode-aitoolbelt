// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { environmentOf, parseDotenv } from '../src/api/dotenv';

describe('parseDotenv', () => {
  it.each<[string, Record<string, string>]>([
    ['A=1', { A: '1' }],
    ['export A=1', { A: '1' }],
    ['  A  =  1 2  ', { A: '1 2' }],
    ['A: 1', { A: '1' }],
    ['# x\nA=1 # x\n#B=2', { A: '1' }],
    ['A="1 # x" # y', { A: '1 # x' }],
    ['A=\' a \'\nB=" b "\nC=` c `', { A: ' a ', B: ' b ', C: ' c ' }],
    [
      'A="1\\n2"\nB=\'1\\n2\'\nC=1\\n2\nD=`1\\n2`',
      { A: '1\n2', B: '1\\n2', C: '1\\n2', D: '1\\n2' },
    ],
    ['A="1\n# 2\nB=3"\nC=4', { A: '1\n# 2\nB=3', C: '4' }],
    ["A='1\n2'\nB=`1\n2`", { A: '1\n2', B: '1\n2' }],
    ['\u{feff}A=1\r\nB="1\r\n2"\r\n', { A: '1', B: '1\n2' }],
    ['A=\nB=""\nC=1', { A: '', B: '', C: '1' }],
    ['A=1\nA=2', { A: '2' }],
    ['A=${B}', { A: '${B}' }],
    ['A=x=y==', { A: 'x=y==' }],
    ['A="x\nB=1', { A: '"x', B: '1' }],
    ['A="x" y\nB=1', { A: '"x" y', B: '1' }],
    ["A='C:\\dir\\'\nB=1", { A: 'C:\\dir\\', B: '1' }],
    ['A="{\\"b\\": 1}"', { A: '{\\"b\\": 1}' }],
    ['A\nB C=1\n=2\nexport\nexport=3\na.b-c=4', { export: '3', 'a.b-c': '4' }],
    ['', {}],
  ])('%j', (text, expected) => {
    expect(Object.fromEntries(parseDotenv(text))).toEqual(expected);
  });

  it('__proto__ is a normal name', () => {
    expect([...parseDotenv('__proto__=1')]).toEqual([['__proto__', '1']]);
  });

  it.each([
    ['lines', 'NAME_OF_A_VARIABLE=some value # comment\n'],
    ['open quotes', 'A="x\n'],
    ['escaped quotes', "\\'"],
    ['spaces', ' '],
    ['one long name', 'A'],
  ])('reads 1 MB fast: %s', (_name, part) => {
    const text = "A='" + part.repeat(Math.ceil((1024 * 1024) / part.length));
    // The best of several runs: a busy machine makes single runs slow.
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      parseDotenv(text);
      return performance.now() - start;
    });
    // Far over the normal time (under 100 ms), because CI machines are slow. A scanner that reads the
    // rest of the file again for each line needs much longer.
    expect(Math.min(...times)).toBeLessThan(1000);
  });
});

describe('environmentOf', () => {
  it.each([
    ['.env', ''],
    ['.env.staging', 'staging'],
    ['.env.production.local', 'production.local'],
    ['.env.example', undefined],
    ['.env.sample', undefined],
    ['.env.template', undefined],
    ['.env.dist', undefined],
    ['.env.', undefined],
    ['.envrc', undefined],
    ['x.env', undefined],
  ])('%s', (name, environment) => {
    expect(environmentOf(name)).toBe(environment);
  });
});
