// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';

import {
  httpLanguage,
  placeholderTag,
  sentAsBase64Lines,
  sentAsMultipartLines,
  type HttpLanguage,
} from '../../src/webview/shared/httpLanguage';

const names = tagHighlighter([
  { tag: tags.keyword, class: 'keyword' },
  { tag: tags.propertyName, class: 'property' },
  { tag: tags.string, class: 'string' },
  { tag: tags.number, class: 'number' },
  { tag: tags.atom, class: 'atom' },
  { tag: tags.typeName, class: 'tag' },
  { tag: tags.comment, class: 'comment' },
  { tag: placeholderTag, class: 'placeholder' },
]);

/** For example "keyword:POST". */
function tokens(text: string, language: HttpLanguage = 'http-request'): string[] {
  const found: string[] = [];
  highlightTree(httpLanguage(language).parser.parse(text), names, (from, to, name) => {
    found.push(name + ':' + text.slice(from, to));
  });
  return found;
}

const REQUEST = [
  'POST https://api.shop.example/v2/carts/@{cartId}/items',
  'Authorization: Bearer @{token:secret}',
  'Content-Type: application/json',
  'Accept: application/json',
  '',
  '{',
  '  "productId": "@{productId}",',
  '  "quantity": 2',
  '}',
]
  .join('\n')
  .replaceAll('@', '$');

const withBody = (type: string, body: string): string =>
  'POST https://a.test/\nContent-Type: ' + type + '\n\n' + body;

describe('httpLanguage, request', () => {
  it('reads the request of the mockup', () => {
    expect(tokens(REQUEST)).toEqual([
      'keyword:POST',
      'placeholder:$' + '{cartId}',
      'property:Authorization',
      'placeholder:$' + '{token:secret}',
      'property:Content-Type',
      'property:Accept',
      'property:"productId"',
      'string:"',
      'placeholder:$' + '{productId}',
      'string:"',
      'property:"quantity"',
      'number:2',
    ]);
  });

  it('knows an escaped placeholder, and one with a "}" in its argument', () => {
    expect(tokens('GET https://a.test/$$' + '{x}')).toEqual(['keyword:GET']);
    expect(tokens(withBody('application/json', '"$$' + '{x}"'))).toContain('string:"$$' + '{x}"');
    expect(tokens('GET /$' + "{a:file:'x}y'}/b")).toContain('placeholder:$' + "{a:file:'x}y'}");
  });

  it('takes a first line without a method, and an empty line with spaces', () => {
    expect(tokens('https://a.test/\nA: 1')).toEqual(['property:A']);
    expect(tokens('GET /\nContent-Type: application/json\n  \n{"a": true}')).toEqual([
      'keyword:GET',
      'property:Content-Type',
      'property:"a"',
      'atom:true',
    ]);
  });

  it('colors a body by its type only', () => {
    expect(tokens(withBody('text/plain', '{"a": 1}'))).toEqual([
      'keyword:POST',
      'property:Content-Type',
    ]);
    expect(
      tokens(withBody('application/problem+json; charset=utf-8', '[-1.5e3, "a\\"b"]')),
    ).toEqual(['keyword:POST', 'property:Content-Type', 'number:-1.5e3', 'string:"a\\"b"']);
    expect(
      tokens(withBody('application/xml', '<!-- a\nb --><p:a id="$' + '{id}">1</p:a>')),
    ).toEqual([
      'keyword:POST',
      'property:Content-Type',
      'comment:<!-- a',
      'comment:b -->',
      'tag:<p:a',
      'property:id',
      'string:"',
      'placeholder:$' + '{id}',
      'string:"',
      'tag:>',
      'tag:</p:a>',
    ]);
  });

  it('ends a string that is not closed at the end of the line', () => {
    expect(tokens(withBody('application/json', '"a\n1'))).toContain('number:1');
  });
});

describe('httpLanguage, response', () => {
  it('reads status, headers and body', () => {
    const text =
      'HTTP/1.1 201 Created\nContent-Type: application/json\n\n{"id": 3, "a": "$' + '{x}"}';
    expect(tokens(text, 'http-response')).toEqual([
      'keyword:HTTP/1.1',
      'number:201',
      'string:Created',
      'property:Content-Type',
      'property:"id"',
      'number:3',
      'property:"a"',
      'string:"$' + '{x}"',
    ]);
  });
});

describe('sentAsBase64Lines', () => {
  const line = (value: string): number[] =>
    sentAsBase64Lines(['GET /', 'Accept: a:b', value, '', 'Authorization: Basic a:b']);

  it.each([
    ['Authorization: Basic $' + '{user}:$' + '{password:secret}'],
    ['authorization:basic a:b'],
    ['Authorization: Basic $' + '{apiKey:secret}:'],
  ])('%s', (value) => {
    expect(line(value)).toEqual([3]);
  });

  it.each([
    ['Authorization: Basic dXNlcjpwYXNz'],
    ['Authorization: Basic $' + '{login:secret}'],
    ['Authorization: Bearer a:b'],
  ])('not for %s', (value) => {
    expect(line(value)).toEqual([]);
  });
});

describe('sentAsMultipartLines', () => {
  const lines = (header: string): number[] =>
    sentAsMultipartLines(['POST /', 'Accept: a/b', header, '', 'a=1']);

  it.each([
    ['Content-Type: multipart/form-data'],
    ['content-type:Multipart/Form-Data; charset=utf-8  '],
  ])('%s', (header) => {
    expect(lines(header)).toEqual([3]);
  });

  it.each([
    ['Content-Type: multipart/form-data; boundary=abc'],
    ['Content-Type: multipart/mixed'],
    ['Content-Type: application/json'],
    ['X-Content-Type: multipart/form-data'],
  ])('not for %s', (header) => {
    expect(lines(header)).toEqual([]);
  });

  it('looks only at the headers', () => {
    const header = 'Content-Type: multipart/form-data';
    expect(sentAsMultipartLines([header, '', header])).toEqual([]);
    expect(sentAsMultipartLines(['POST /', '  ', header])).toEqual([]);
  });
});
