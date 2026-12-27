// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

// Pure: a cheap check if a text looks like an OpenAPI file. It does not parse the text.

const YAML_KEY = /^(["']?)(?:openapi|swagger)\1[ \t]*:[ \t]+["']?\d/m;
const JSON_KEY = /"(?:openapi|swagger)"\s*:\s*"\d/;
const BYTE_ORDER_MARK = 0xfeff;

export function looksLikeOpenApi(text: string): boolean {
  const clean = text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
  return YAML_KEY.test(clean) || JSON_KEY.test(clean);
}
