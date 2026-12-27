// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';

import { looksLikeOpenApi } from '../src/api/detect';

describe('looksLikeOpenApi', () => {
  it.each([
    ['openapi: 3.1.0\ninfo:', true],
    ["'openapi': '3.0.3'", true],
    ['{ "swagger": "2.0" }', true],
    ['{\n  "info": {},\n  "openapi": "3.2.0"\n}', true],
    ['{ "name": "openapi" }', false],
    ['# openapi: 3.0\nname: x', false],
    ['  openapi: 3.0.0', false],
    ['', false],
  ])('looksLikeOpenApi %j', (text, expected) => {
    expect(looksLikeOpenApi(text)).toBe(expected);
  });

  it.each([
    ['info:\r\n  title: x\r\nopenapi: "3.1.0"\r\n', true],
    [String.fromCharCode(0xfeff) + 'swagger: 2.0', true],
    ['openapi-generator: 3', false],
    ['openapi: true', false],
  ])('more texts %j', (text, expected) => {
    expect(looksLikeOpenApi(text)).toBe(expected);
  });
});
